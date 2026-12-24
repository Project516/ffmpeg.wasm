/*
 * H.264, HEVC, VP9 and AV1 through the browser's WebCodecs, for the JSPI core.
 * The JavaScript side is webcodecs.js.
 *
 * WebCodecs is asynchronous, so waiting for it suspends the wasm stack with
 * JSPI. No other thread of the cooperative pthread shim runs meanwhile. The
 * browser's codec threads do, which is why these wait only when a queue is
 * full or draining.
 *
 * This file is free software; you can redistribute it and/or modify it under
 * the terms of the GNU Lesser General Public License as published by the Free
 * Software Foundation; either version 2.1 of the License, or (at your option)
 * any later version.
 */

#include <math.h>
#include <sched.h>
#include <stdio.h>
#include <emscripten/em_js.h>
#include <wasm_simd128.h>

#include "config_components.h"

#include "libavutil/imgutils.h"
#include "libavutil/intreadwrite.h"
#include "libavutil/mem.h"
#include "libavutil/opt.h"
#include "libavutil/pixdesc.h"

#include "libavcodec/avcodec.h"
#include "libavcodec/bsf.h"
#include "libavcodec/codec_internal.h"
#include "libavcodec/decode.h"
#include "libavcodec/encode.h"

/* Frames a codec may hold before the caller waits for it. */
#define QUEUE_LIMIT 8

/* In the order of the FORMATS table in webcodecs.js. */
static const enum AVPixelFormat pix_fmts[] = {
    AV_PIX_FMT_YUV420P, AV_PIX_FMT_YUV422P, AV_PIX_FMT_YUV444P,
    AV_PIX_FMT_YUV420P10, AV_PIX_FMT_NV12, AV_PIX_FMT_RGBA,
    AV_PIX_FMT_RGB0, AV_PIX_FMT_BGRA, AV_PIX_FMT_BGR0,
};

typedef struct WebCodecsContext {
    const AVClass *class;       /* first, for the encoder's options */
    int realtime;
    int handle;                 /* 0 when no browser codec is open */
    int draining;
    /* encoder */
    AVFrame *frame;
    AVBSFContext *tags;         /* writes the colour tags into the stream */
    int gop_size;
    int64_t since_keyframe;
    /* decoder */
    AVPacket *pkt;
    int seen_keyframe;
    int64_t chunks;
    int64_t sent, received;     /* packets in and frames out since a flush */
    int to_yuv420p;             /* the stream is 8-bit 4:2:0 */
    uint8_t *rgb;               /* a decoded RGB frame on its way to that */
    unsigned rgb_size;
} WebCodecsContext;

EM_ASYNC_JS(int, wc_open_encoder, (const char *codec, int width, int height,
                                   double bitrate, double framerate,
                                   int global_header, int primaries,
                                   int transfer, int matrix, int full_range,
                                   int realtime), {
    return await Module["webcodecs"].openEncoder(
        UTF8ToString(codec), width, height, bitrate, framerate, global_header,
        primaries, transfer, matrix, full_range, realtime);
});

EM_ASYNC_JS(int, wc_open_decoder, (const char *codec, int width, int height), {
    return await Module["webcodecs"].openDecoder(UTF8ToString(codec), width, height);
});

EM_ASYNC_JS(int, wc_wait_js, (int handle), {
    return await Module["webcodecs"].wait(handle);
});

EM_JS(void, wc_last_error, (char *buf, int size), {
    stringToUTF8(Module["webcodecs"].lastError(), buf, size);
});

EM_JS(void, wc_error, (int handle, char *buf, int size), {
    stringToUTF8(Module["webcodecs"].get(handle).error, buf, size);
});

EM_JS(void, wc_close, (int handle), {
    Module["webcodecs"].close(handle);
});

EM_JS(void, wc_flush, (int handle), {
    Module["webcodecs"].flush(handle);
});

EM_JS(int, wc_flushed, (int handle), {
    return Module["webcodecs"].get(handle).flushed;
});

/* Frames handed to the browser that have not come back yet. */
EM_JS(int, wc_pending, (int handle), {
    return Module["webcodecs"].pending(handle);
});

EM_JS(int, wc_extradata_size, (int handle), {
    return Module["webcodecs"].get(handle).extradata?.length ?? 0;
});

EM_JS(void, wc_extradata_read, (int handle, uint8_t *dst), {
    HEAPU8.set(Module["webcodecs"].get(handle).extradata, dst);
});

EM_JS(int, wc_encode, (int handle, const uint8_t *y, int ys, const uint8_t *u,
                       int us, const uint8_t *v, int vs, int width, int height,
                       int nv12, double timestamp, double duration, double pts,
                       double ticks, int key), {
    const planes = [[y, ys], [u, us]];
    if (!nv12)
        planes.push([v, vs]);
    return Module["webcodecs"].encode(handle, planes, width, height, nv12,
                                      timestamp, duration, pts, ticks, key);
});

/* The size of the next packet, or -1 if there is none. */
EM_JS(int, wc_packet_size, (int handle), {
    const packet = Module["webcodecs"].get(handle).packets[0];
    return packet ? packet.data.length : -1;
});

EM_JS(int, wc_reorder, (int handle), {
    return Module["webcodecs"].get(handle).reorder;
});

EM_JS(void, wc_packet_read, (int handle, uint8_t *dst, double *pts, double *dts,
                             double *duration, int *key), {
    const packet = Module["webcodecs"].get(handle).packets.shift();
    HEAPU8.set(packet.data, dst);
    HEAPF64[pts >> 3] = packet.pts;
    HEAPF64[dts >> 3] = packet.dts;
    HEAPF64[duration >> 3] = packet.duration;
    HEAP32[key >> 2] = packet.key;
});

EM_JS(int, wc_decode, (int handle, const uint8_t *data, int size, int key,
                       double timestamp, double pts, double dts, double duration), {
    return Module["webcodecs"].decode(handle, data, size, key, timestamp, pts,
                                      dts, duration);
});

/* Describes the next decoded frame, if one is ready. */
EM_JS(int, wc_frame_info, (int handle, int *format, int *width, int *height,
                           int *full_range, int *key, double *pts, double *dts,
                           double *duration), {
    const codecs = Module["webcodecs"];
    const slot = codecs.get(handle).frames[0];
    if (!slot)
        return 0;
    HEAP32[format >> 2] = codecs.formatId(slot.format);
    HEAP32[width >> 2] = slot.width;
    HEAP32[height >> 2] = slot.height;
    HEAP32[full_range >> 2] = slot.fullRange;
    HEAP32[key >> 2] = slot.key;
    HEAPF64[pts >> 3] = slot.pts;
    HEAPF64[dts >> 3] = slot.dts;
    HEAPF64[duration >> 3] = slot.duration;
    return 1;
});

EM_JS(void, wc_frame_read, (int handle, uint8_t *d0, int s0, uint8_t *d1, int s1,
                            uint8_t *d2, int s2), {
    Module["webcodecs"].readFrame(handle, [[d0, s0], [d1, s1], [d2, s2]]);
});

EM_JS(void, wc_reset, (int handle), {
    Module["webcodecs"].reset(handle);
});

static int report_error(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;
    char message[256];

    wc_error(s->handle, message, sizeof(message));
    av_log(avctx, AV_LOG_ERROR, "WebCodecs: %s\n", message);
    if (av_codec_is_decoder(avctx->codec))
        av_log(avctx, AV_LOG_ERROR, "Remove the -c:v option before this input "
               "to use the built-in decoder, which can skip damaged parts.\n");
    return AVERROR_EXTERNAL;
}

static int wait_for_codec(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;
    int ret = wc_wait_js(s->handle);

    if (ret == -2)
        return AVERROR_EXIT;
    if (ret < 0)
        return report_error(avctx);
    /* fftools' main thread checks the command's timeout. */
    sched_yield();
    return 0;
}

/* The smallest level of each codec that fits a size and a sample rate. */
typedef struct Level {
    int h264, hevc, vp9, av1;
    int64_t samples, rate;
    int h264_kbps;
} Level;

static const Level levels[] = {
    { 30, 90, 30, 4,    414720,   10368000,  12500 },
    { 31, 93, 31, 5,    921600,   27648000,  17500 },
    { 32, 120, 40, 8,  1310720,   55296000,  25000 },
    { 40, 120, 40, 8,  2097152,   62914560,  25000 },
    { 42, 123, 41, 9,  2228224,  133693440,  62500 },
    { 50, 150, 50, 12, 5652480,  150994944, 168750 },
    { 51, 150, 50, 12, 8912896,  251658240, 300000 },
    { 52, 153, 51, 13, 8912896,  530841600, 300000 },
    { 60, 180, 60, 16, 35651584, 1069547520, 300000 },
};

static const Level *find_level(int width, int height, double fps, int64_t bitrate)
{
    int64_t samples = (int64_t)FFALIGN(width, 16) * FFALIGN(height, 16);
    int i;

    for (i = 0; i < FF_ARRAY_ELEMS(levels) - 1; i++)
        if (samples <= levels[i].samples && samples * fps <= levels[i].rate &&
            bitrate <= levels[i].h264_kbps * 1000LL)
            break;
    return &levels[i];
}

/*
 * Browsers drop or guess colour tags, most often when only some are set. So
 * they are written into the stream here, and into the extradata.
 */
static av_cold int init_tags(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;
    int av1 = avctx->codec_id == AV_CODEC_ID_AV1;
    int full_range = avctx->color_range == AVCOL_RANGE_JPEG;
    const AVBitStreamFilter *filter;
    AVCodecParameters *par;
    void *opts;
    int ret;

    filter = av_bsf_get_by_name(avctx->codec_id == AV_CODEC_ID_H264 ? "h264_metadata" :
                                avctx->codec_id == AV_CODEC_ID_HEVC ? "hevc_metadata" :
                                av1 ? "av1_metadata" : "vp9_metadata");
    if (!filter)
        return AVERROR_BSF_NOT_FOUND;
    ret = av_bsf_alloc(filter, &s->tags);
    if (ret < 0)
        return ret;
    ret = avcodec_parameters_from_context(s->tags->par_in, avctx);
    if (ret < 0)
        return ret;
    s->tags->time_base_in = avctx->time_base;
    opts = s->tags->priv_data;

    if (avctx->codec_id == AV_CODEC_ID_VP9) {
        int space = 0;
        switch (avctx->colorspace) {
        case AVCOL_SPC_BT470BG:    space = 1; break;
        case AVCOL_SPC_BT709:      space = 2; break;
        case AVCOL_SPC_SMPTE170M:  space = 3; break;
        case AVCOL_SPC_SMPTE240M:  space = 4; break;
        case AVCOL_SPC_BT2020_NCL: space = 5; break;
        }
        if ((ret = av_opt_set_int(opts, "color_space", space, 0)) < 0 ||
            (ret = av_opt_set_int(opts, "color_range", full_range, 0)) < 0)
            return ret;
    } else if ((ret = av_opt_set_int(opts, av1 ? "color_primaries" : "colour_primaries",
                                     avctx->color_primaries, 0)) < 0 ||
               (ret = av_opt_set_int(opts, "transfer_characteristics",
                                     avctx->color_trc, 0)) < 0 ||
               (ret = av_opt_set_int(opts, "matrix_coefficients",
                                     avctx->colorspace, 0)) < 0 ||
               (ret = av_opt_set_int(opts, av1 ? "color_range" : "video_full_range_flag",
                                     full_range, 0)) < 0) {
        return ret;
    }

    ret = av_bsf_init(s->tags);
    if (ret < 0)
        return ret;
    par = s->tags->par_out;
    if (par->extradata_size) {
        av_freep(&avctx->extradata);
        avctx->extradata_size = 0;
        avctx->extradata = av_mallocz(par->extradata_size + AV_INPUT_BUFFER_PADDING_SIZE);
        if (!avctx->extradata)
            return AVERROR(ENOMEM);
        memcpy(avctx->extradata, par->extradata, par->extradata_size);
        avctx->extradata_size = par->extradata_size;
    }
    return 0;
}

static av_cold int encode_init(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;
    AVRational rate = avctx->framerate.num > 0 && avctx->framerate.den > 0
                    ? avctx->framerate : av_inv_q(avctx->time_base);
    double fps = av_q2d(rate);
    int64_t bitrate = avctx->bit_rate;
    const Level *level;
    const char *fallback;
    char codec[32];
    int size;

    if (bitrate <= 0)
        bitrate = avctx->width * (double)avctx->height * fps *
                  (avctx->codec_id == AV_CODEC_ID_H264 ? 0.1 : 0.07);
    level = find_level(avctx->width, avctx->height, fps, bitrate);

    switch (avctx->codec_id) {
    case AV_CODEC_ID_H264:
        /* High profile */
        snprintf(codec, sizeof(codec), "avc1.6400%02X", level->h264);
        fallback = "libx264";
        break;
    case AV_CODEC_ID_HEVC:
        snprintf(codec, sizeof(codec), "hev1.1.6.L%d.B0", level->hevc);
        fallback = "libx265";
        break;
    case AV_CODEC_ID_VP9:
        snprintf(codec, sizeof(codec), "vp09.00.%02d.08", level->vp9);
        fallback = "libvpx-vp9";
        break;
    default:
        snprintf(codec, sizeof(codec), "av01.0.%02dM.08", level->av1);
        fallback = NULL;
        break;
    }

    s->gop_size = avctx->gop_size < 0 ? 250 : avctx->gop_size;
    s->frame = av_frame_alloc();
    if (!s->frame)
        return AVERROR(ENOMEM);

    s->handle = wc_open_encoder(codec, avctx->width, avctx->height, bitrate, fps,
                                !!(avctx->flags & AV_CODEC_FLAG_GLOBAL_HEADER),
                                avctx->color_primaries, avctx->color_trc,
                                avctx->colorspace,
                                avctx->color_range == AVCOL_RANGE_JPEG,
                                s->realtime);
    if (s->handle < 0) {
        char message[256];
        wc_last_error(message, sizeof(message));
        s->handle = 0;
        if (fallback)
            av_log(avctx, AV_LOG_ERROR,
                   "WebCodecs cannot encode: %s. Use -c:v %s instead.\n",
                   message, fallback);
        else
            av_log(avctx, AV_LOG_ERROR,
                   "WebCodecs cannot encode: %s. The core has no other AV1 "
                   "encoder; libvpx-vp9 is the closest.\n", message);
        return AVERROR(ENOSYS);
    }
    av_log(avctx, AV_LOG_VERBOSE, "%s at %"PRId64" b/s\n", codec, bitrate);
    avctx->bit_rate = bitrate;

    avctx->has_b_frames = wc_reorder(s->handle);

    size = wc_extradata_size(s->handle);
    if (size) {
        avctx->extradata = av_mallocz(size + AV_INPUT_BUFFER_PADDING_SIZE);
        if (!avctx->extradata)
            return AVERROR(ENOMEM);
        wc_extradata_read(s->handle, avctx->extradata);
        avctx->extradata_size = size;
    }
    return init_tags(avctx);
}

static int send_frame(AVCodecContext *avctx, const AVFrame *frame)
{
    WebCodecsContext *s = avctx->priv_data;
    double us = av_q2d(avctx->time_base) * 1e6;
    int64_t ticks = frame->duration;
    int key = frame->pict_type == AV_PICTURE_TYPE_I ||
              !s->since_keyframe || s->since_keyframe >= s->gop_size;

    if (ticks <= 0 && avctx->framerate.num > 0)
        ticks = av_rescale_q(1, av_inv_q(avctx->framerate), avctx->time_base);
    if (key)
        s->since_keyframe = 0;
    s->since_keyframe++;

    if (wc_encode(s->handle, frame->data[0], frame->linesize[0],
                  frame->data[1], frame->linesize[1],
                  frame->data[2], frame->linesize[2],
                  avctx->width, avctx->height, avctx->pix_fmt == AV_PIX_FMT_NV12,
                  frame->pts * us, ticks * us, frame->pts, ticks, key) < 0)
        return report_error(avctx);
    return 0;
}

static int receive_packet(AVCodecContext *avctx, AVPacket *pkt)
{
    WebCodecsContext *s = avctx->priv_data;
    int size, ret;

    for (;;) {
        size = wc_packet_size(s->handle);
        if (size >= 0) {
            double pts, dts, duration;
            int key;

            ret = ff_get_encode_buffer(avctx, pkt, size, 0);
            if (ret < 0)
                return ret;
            wc_packet_read(s->handle, pkt->data, &pts, &dts, &duration, &key);
            pkt->pts = pts;
            pkt->dts = dts;
            pkt->duration = duration;
            if (key)
                pkt->flags |= AV_PKT_FLAG_KEY;
            ret = av_bsf_send_packet(s->tags, pkt);
            if (ret < 0)
                return ret;
            return av_bsf_receive_packet(s->tags, pkt);
        }

        if (s->draining) {
            if (wc_flushed(s->handle))
                return AVERROR_EOF;
        } else if (wc_pending(s->handle) < QUEUE_LIMIT) {
            ret = ff_encode_get_frame(avctx, s->frame);
            if (ret == AVERROR_EOF) {
                s->draining = 1;
                wc_flush(s->handle);
                continue;
            }
            if (ret < 0)
                return ret;
            ret = send_frame(avctx, s->frame);
            av_frame_unref(s->frame);
            if (ret < 0)
                return ret;
            continue;
        }

        ret = wait_for_codec(avctx);
        if (ret < 0)
            return ret;
    }
}

static av_cold int encode_close(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;

    if (s->handle)
        wc_close(s->handle);
    av_bsf_free(&s->tags);
    av_frame_free(&s->frame);
    return 0;
}

/* The first NAL unit of a type in H.264 Annex B data, after its header. */
static const uint8_t *find_nal(const uint8_t *data, int size, int type)
{
    for (int i = 0; i + 8 < size; i++)
        if (!data[i] && !data[i + 1] && data[i + 2] == 1 &&
            (data[i + 3] & 0x1f) == type)
            return data + i + 4;
    return NULL;
}

/* The WebCodecs codec string of the stream being decoded. */
static void codec_string(AVCodecContext *avctx, char *codec, size_t len)
{
    const uint8_t *extra = avctx->extradata;
    int size = avctx->extradata_size;
    const AVPixFmtDescriptor *desc = av_pix_fmt_desc_get(avctx->pix_fmt);
    int depth = desc ? desc->comp[0].depth : 8;
    int profile = avctx->profile, level = avctx->level;
    const Level *fit = find_level(avctx->width, avctx->height, 30, 0);

    switch (avctx->codec_id) {
    case AV_CODEC_ID_H264: {
        const uint8_t *sps = NULL;
        if (size > 3 && extra[0] == 1)
            sps = extra + 1;
        else if (size)
            sps = find_nal(extra, size, 7);
        if (sps)
            snprintf(codec, len, "avc1.%02X%02X%02X", sps[0], sps[1], sps[2]);
        else
            snprintf(codec, len, "avc1.%02X%02X%02X",
                     profile > 0 ? profile & 0xff : 100,
                     profile > 0 && profile & AV_PROFILE_H264_CONSTRAINED ? 0x40 : 0,
                     level > 0 ? level : 51);
        break;
    }
    case AV_CODEC_ID_HEVC:
        if (size >= 23 && extra[0] == 1) {
            static const char *spaces[] = { "", "A", "B", "C" };
            uint32_t flags = AV_RB32(extra + 2), reversed = 0;
            for (int i = 0; i < 32; i++)
                reversed |= ((flags >> i) & 1) << (31 - i);
            snprintf(codec, len, "hev1.%s%d.%X.%c%d.B0", spaces[extra[1] >> 6],
                     extra[1] & 0x1f, reversed, extra[1] & 0x20 ? 'H' : 'L',
                     extra[12]);
        } else {
            int main10 = profile == AV_PROFILE_HEVC_MAIN_10 || depth > 8;
            snprintf(codec, len, "hev1.%d.%d.L%d.B0", main10 ? 2 : 1,
                     main10 ? 4 : 6, level > 0 ? level : 153);
        }
        break;
    case AV_CODEC_ID_VP9:
        snprintf(codec, len, "vp09.%02d.%02d.%02d",
                 profile >= 0 ? profile : depth > 8 ? 2 : 0,
                 level > 0 ? level : fit->vp9, depth);
        break;
    default: {
        int high = 0;
        profile = profile >= 0 ? profile : 0;
        level = level >= 0 ? level : fit->av1;
        if (size >= 4 && extra[0] == 0x81) {
            profile = extra[1] >> 5;
            level = extra[1] & 0x1f;
            high = extra[2] >> 7;
            depth = extra[2] & 0x40 ? extra[2] & 0x20 ? 12 : 10 : 8;
        }
        snprintf(codec, len, "av01.%d.%02d%c.%02d", profile, level,
                 high ? 'H' : 'M', depth);
        break;
    }
    }
}

static av_cold int decode_init(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;
    char codec[64];

    s->pkt = av_packet_alloc();
    if (!s->pkt)
        return AVERROR(ENOMEM);

    s->to_yuv420p = avctx->pix_fmt == AV_PIX_FMT_NONE ||
                    avctx->pix_fmt == AV_PIX_FMT_YUV420P ||
                    avctx->pix_fmt == AV_PIX_FMT_YUVJ420P;
    codec_string(avctx, codec, sizeof(codec));
    s->handle = wc_open_decoder(codec, avctx->width, avctx->height);
    if (s->handle < 0) {
        char message[256];
        wc_last_error(message, sizeof(message));
        s->handle = 0;
        av_log(avctx, AV_LOG_ERROR,
               "WebCodecs cannot decode: %s. Remove the -c:v option before "
               "this input to use the built-in decoder.\n", message);
        return AVERROR(ENOSYS);
    }
    av_log(avctx, AV_LOG_VERBOSE, "decoding %s\n", codec);
    if (avctx->pix_fmt == AV_PIX_FMT_NONE)
        avctx->pix_fmt = AV_PIX_FMT_YUV420P;
    return 0;
}

/*
 * The sixteen-pixel blocks of one luma row. k holds the weight of each byte of
 * a pixel. Returns the number of pixels written.
 */
static int luma_row(uint8_t *dst, const uint8_t *src, int width,
                    const int k[3], int offset)
{
    const v128_t byte = wasm_i32x4_splat(255);
    const v128_t k0 = wasm_i32x4_splat(k[0]), k1 = wasm_i32x4_splat(k[1]);
    const v128_t k2 = wasm_i32x4_splat(k[2]), add = wasm_i32x4_splat(offset);
    int x;

    for (x = 0; x + 16 <= width; x += 16) {
        v128_t out[4];
        for (int i = 0; i < 4; i++) {
            v128_t p = wasm_v128_load(src + 4 * x + 16 * i);
            v128_t c0 = wasm_v128_and(p, byte);
            v128_t c1 = wasm_v128_and(wasm_u32x4_shr(p, 8), byte);
            v128_t c2 = wasm_v128_and(wasm_u32x4_shr(p, 16), byte);
            v128_t sum = wasm_i32x4_add(wasm_i32x4_mul(c0, k0),
                                        wasm_i32x4_mul(c1, k1));
            sum = wasm_i32x4_add(sum, wasm_i32x4_mul(c2, k2));
            out[i] = wasm_i32x4_shr(wasm_i32x4_add(sum, add), 16);
        }
        wasm_v128_store(dst + x, wasm_u8x16_narrow_i16x8(
            wasm_i16x8_narrow_i32x4(out[0], out[1]),
            wasm_i16x8_narrow_i32x4(out[2], out[3])));
    }
    return x;
}

/* The sums of one byte of each 2x2 block, for eight pixels of two rows. */
static v128_t block_sums(const v128_t top[2], const v128_t bottom[2], int shift)
{
    const v128_t byte = wasm_i32x4_splat(255);
    v128_t sum[2];

    for (int i = 0; i < 2; i++)
        sum[i] = wasm_i32x4_add(
            wasm_v128_and(wasm_u32x4_shr(top[i], shift), byte),
            wasm_v128_and(wasm_u32x4_shr(bottom[i], shift), byte));
    return wasm_i32x4_add(wasm_i32x4_shuffle(sum[0], sum[1], 0, 2, 4, 6),
                          wasm_i32x4_shuffle(sum[0], sum[1], 1, 3, 5, 7));
}

static v128_t weigh(const v128_t c[3], const int k[3])
{
    v128_t sum = wasm_i32x4_splat((128 << 16) + 32768);

    for (int i = 0; i < 3; i++)
        sum = wasm_i32x4_add(sum, wasm_i32x4_mul(c[i], wasm_i32x4_splat(k[i])));
    return wasm_i32x4_shr(sum, 16);
}

/* The same for chroma, eight samples at a time. Returns the samples written. */
static int chroma_row(uint8_t *u, uint8_t *v, const uint8_t *top,
                      const uint8_t *bottom, int width,
                      const int ku[3], const int kv[3])
{
    int x;

    for (x = 0; 2 * x + 16 <= width; x += 8) {
        v128_t outu[2], outv[2];
        for (int half = 0; half < 2; half++) {
            const int at = 8 * x + 32 * half;
            const v128_t t[2] = { wasm_v128_load(top + at),
                                  wasm_v128_load(top + at + 16) };
            const v128_t b[2] = { wasm_v128_load(bottom + at),
                                  wasm_v128_load(bottom + at + 16) };
            const v128_t c[3] = { block_sums(t, b, 0), block_sums(t, b, 8),
                                  block_sums(t, b, 16) };
            outu[half] = weigh(c, ku);
            outv[half] = weigh(c, kv);
        }
        v128_t nu = wasm_i16x8_narrow_i32x4(outu[0], outu[1]);
        v128_t nv = wasm_i16x8_narrow_i32x4(outv[0], outv[1]);
        wasm_v128_store64_lane(u + x, wasm_u8x16_narrow_i16x8(nu, nu), 0);
        wasm_v128_store64_lane(v + x, wasm_u8x16_narrow_i16x8(nv, nv), 0);
    }
    return x;
}

/*
 * Firefox decodes to RGB, converted with the stream's matrix. This converts it
 * back, so that the decoder gives the same pixel format as the built-in one.
 */
static void rgb_to_yuv420p(const AVCodecContext *avctx, AVFrame *frame,
                           const uint8_t *rgb, int bgr)
{
    int width = frame->width, height = frame->height;
    int full = frame->color_range == AVCOL_RANGE_JPEG;
    double kr = 0.299, kb = 0.114, kg;
    double ys = (full ? 255 : 219) / 255.0, cs = (full ? 255 : 224) / 255.0;
    int r = bgr ? 2 : 0, b = bgr ? 0 : 2;
    int yr, yg, yb, ur, ug, ub, vr, vg, vb;

    if (avctx->colorspace == AVCOL_SPC_BT709) {
        kr = 0.2126;
        kb = 0.0722;
    } else if (avctx->colorspace == AVCOL_SPC_BT2020_NCL) {
        kr = 0.2627;
        kb = 0.0593;
    }
    kg = 1 - kr - kb;

#define FIX(x) ((int)lrint((x) * 65536))
    yr = FIX(kr * ys);
    yg = FIX(kg * ys);
    yb = FIX(kb * ys);
    /* Chroma is computed from the sum of four pixels. */
    ur = FIX(-kr / (2 * (1 - kb)) * cs / 4);
    ug = FIX(-kg / (2 * (1 - kb)) * cs / 4);
    ub = FIX(cs / 8);
    vr = FIX(cs / 8);
    vg = FIX(-kg / (2 * (1 - kr)) * cs / 4);
    vb = FIX(-kb / (2 * (1 - kr)) * cs / 4);
#undef FIX

    /* The weights in the order of a pixel's bytes. */
    const int ky[3] = { bgr ? yb : yr, yg, bgr ? yr : yb };
    const int ku[3] = { bgr ? ub : ur, ug, bgr ? ur : ub };
    const int kv[3] = { bgr ? vb : vr, vg, bgr ? vr : vb };

    for (int y = 0; y < height; y++) {
        const uint8_t *src = rgb + (size_t)y * width * 4;
        uint8_t *dst = frame->data[0] + y * frame->linesize[0];
        int offset = ((full ? 0 : 16) << 16) + 32768;

        for (int x = luma_row(dst, src, width, ky, offset); x < width; x++)
            dst[x] = (yr * src[4 * x + r] + yg * src[4 * x + 1] +
                      yb * src[4 * x + b] + offset) >> 16;
    }
    for (int y = 0; y < (height + 1) / 2; y++) {
        const uint8_t *top = rgb + (size_t)(2 * y) * width * 4;
        const uint8_t *bottom = 2 * y + 1 < height ? top + width * 4 : top;
        uint8_t *u = frame->data[1] + y * frame->linesize[1];
        uint8_t *v = frame->data[2] + y * frame->linesize[2];

        for (int x = chroma_row(u, v, top, bottom, width, ku, kv);
             x < (width + 1) / 2; x++) {
            int left = 8 * x;
            int right = 2 * x + 1 < width ? left + 4 : left;
#define SUM(c) (top[left + (c)] + top[right + (c)] + \
                bottom[left + (c)] + bottom[right + (c)])
            int red = SUM(r), green = SUM(1), blue = SUM(b);
#undef SUM
            u[x] = av_clip_uint8((ur * red + ug * green + ub * blue +
                                  (128 << 16) + 32768) >> 16);
            v[x] = av_clip_uint8((vr * red + vg * green + vb * blue +
                                  (128 << 16) + 32768) >> 16);
        }
    }
}

static int output_frame(AVCodecContext *avctx, AVFrame *frame)
{
    WebCodecsContext *s = avctx->priv_data;
    int format, width, height, full_range, key, rgb, ret;
    double pts, dts, duration;

    if (!wc_frame_info(s->handle, &format, &width, &height, &full_range, &key,
                       &pts, &dts, &duration))
        return AVERROR(EAGAIN);

    rgb = av_pix_fmt_desc_get(pix_fmts[format])->flags & AV_PIX_FMT_FLAG_RGB;
    if (rgb && !s->to_yuv420p) {
        av_log(avctx, AV_LOG_ERROR,
               "This browser decodes video other than 8-bit 4:2:0 to 8-bit RGB, "
               "which loses its depth and colours. Remove the -c:v option before "
               "this input to use the built-in decoder.\n");
        return AVERROR_EXTERNAL;
    }

    if (width != avctx->width || height != avctx->height) {
        ret = ff_set_dimensions(avctx, width, height);
        if (ret < 0)
            return ret;
    }
    avctx->pix_fmt = rgb ? AV_PIX_FMT_YUV420P : pix_fmts[format];
    ret = ff_get_buffer(avctx, frame, 0);
    if (ret < 0)
        return ret;

    /* FF_CODEC_CAP_SETS_FRAME_PROPS leaves these to the decoder. */
    frame->sample_aspect_ratio = avctx->sample_aspect_ratio;
    frame->color_primaries = avctx->color_primaries;
    frame->color_trc = avctx->color_trc;
    frame->colorspace = avctx->colorspace;
    frame->color_range = full_range ? AVCOL_RANGE_JPEG : avctx->color_range;
    frame->chroma_location = avctx->chroma_sample_location;
    if (rgb) {
        av_fast_malloc(&s->rgb, &s->rgb_size, (size_t)width * height * 4);
        if (!s->rgb)
            return AVERROR(ENOMEM);
        wc_frame_read(s->handle, s->rgb, width * 4, NULL, 0, NULL, 0);
        /* RGB frames are full range whatever the stream is. */
        frame->color_range = avctx->color_range;
        rgb_to_yuv420p(avctx, frame, s->rgb,
                       pix_fmts[format] == AV_PIX_FMT_BGRA ||
                       pix_fmts[format] == AV_PIX_FMT_BGR0);
    } else {
        wc_frame_read(s->handle, frame->data[0], frame->linesize[0],
                      frame->data[1], frame->linesize[1],
                      frame->data[2], frame->linesize[2]);
    }
    frame->pts = pts;
    frame->pkt_dts = dts;
    frame->duration = duration;
    if (key)
        frame->flags |= AV_FRAME_FLAG_KEY;
    s->received++;
    return 0;
}

static int send_packet(AVCodecContext *avctx, const AVPacket *pkt)
{
    WebCodecsContext *s = avctx->priv_data;
    int key = !!(pkt->flags & AV_PKT_FLAG_KEY);
    double timestamp = s->chunks++ * 1000.0;

    /* A browser decoder has to start on a keyframe. */
    if (!s->seen_keyframe && !key)
        return 0;
    /*
     * In H.264 with open GOPs a keyframe need not be an IDR picture, and the
     * filter to Annex B adds the parameter sets to those only.
     */
    if (!s->seen_keyframe && avctx->codec_id == AV_CODEC_ID_H264 &&
        !find_nal(pkt->data, pkt->size, 5) && !find_nal(pkt->data, pkt->size, 7)) {
        av_log(avctx, AV_LOG_ERROR,
               "WebCodecs cannot start at this keyframe, which is not an IDR "
               "picture. Remove the -c:v option before this input to use the "
               "built-in decoder.\n");
        return AVERROR_EXTERNAL;
    }
    s->seen_keyframe = 1;
    s->sent++;

    if (pkt->pts != AV_NOPTS_VALUE && avctx->pkt_timebase.num)
        timestamp = av_rescale_q(pkt->pts, avctx->pkt_timebase, AV_TIME_BASE_Q);

    if (wc_decode(s->handle, pkt->data, pkt->size, key, timestamp, pkt->pts,
                  pkt->dts, pkt->duration) < 0)
        return report_error(avctx);
    return 0;
}

static int receive_frame(AVCodecContext *avctx, AVFrame *frame)
{
    WebCodecsContext *s = avctx->priv_data;
    int ret;

    for (;;) {
        ret = output_frame(avctx, frame);
        if (ret != AVERROR(EAGAIN))
            return ret;

        if (s->draining) {
            /* A frame can still be copying after the flush ends. */
            if (wc_flushed(s->handle) && !wc_pending(s->handle)) {
                if (!s->sent || s->received)
                    return AVERROR_EOF;
                av_log(avctx, AV_LOG_ERROR,
                       "The browser decoder gave no pictures. Remove the -c:v "
                       "option before this input to use the built-in decoder.\n");
                return AVERROR_EXTERNAL;
            }
        } else if (wc_pending(s->handle) < QUEUE_LIMIT) {
            ret = ff_decode_get_packet(avctx, s->pkt);
            if (ret == AVERROR_EOF) {
                s->draining = 1;
                wc_flush(s->handle);
                continue;
            }
            if (ret < 0)
                return ret;
            ret = send_packet(avctx, s->pkt);
            av_packet_unref(s->pkt);
            if (ret < 0)
                return ret;
            continue;
        }

        ret = wait_for_codec(avctx);
        if (ret < 0)
            return ret;
    }
}

static av_cold void decode_flush(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;

    wc_reset(s->handle);
    s->draining = 0;
    s->seen_keyframe = 0;
    s->sent = s->received = 0;
}

static av_cold int decode_close(AVCodecContext *avctx)
{
    WebCodecsContext *s = avctx->priv_data;

    if (s->handle)
        wc_close(s->handle);
    av_packet_free(&s->pkt);
    av_freep(&s->rgb);
    return 0;
}

static const FFCodecDefault encoder_defaults[] = {
    { "b", "0" },
    { "g", "-1" },
    { NULL },
};

#define OFFSET(x) offsetof(WebCodecsContext, x)
#define VE (AV_OPT_FLAG_VIDEO_PARAM | AV_OPT_FLAG_ENCODING_PARAM)
static const AVOption encoder_options[] = {
    { "latency", "what the browser's encoder favors", OFFSET(realtime),
      AV_OPT_TYPE_INT, { .i64 = 0 }, 0, 1, VE, .unit = "latency" },
    { "quality", "compression", 0, AV_OPT_TYPE_CONST, { .i64 = 0 }, 0, 0, VE,
      .unit = "latency" },
    { "realtime", "a short delay", 0, AV_OPT_TYPE_CONST, { .i64 = 1 }, 0, 0, VE,
      .unit = "latency" },
    { NULL },
};

static const AVClass encoder_class = {
    .class_name = "webcodecs encoder",
    .item_name  = av_default_item_name,
    .option     = encoder_options,
    .version    = LIBAVUTIL_VERSION_INT,
};

#define ENCODER(short_name, long_name, id_)                                   \
    const FFCodec ff_ ## short_name ## _webcodecs_encoder = {                 \
        .p.name         = #short_name "_webcodecs",                           \
        CODEC_LONG_NAME(long_name " (WebCodecs)"),                            \
        .p.type         = AVMEDIA_TYPE_VIDEO,                                 \
        .p.id           = id_,                                                \
        .p.capabilities = AV_CODEC_CAP_DELAY | AV_CODEC_CAP_DR1,              \
        .p.wrapper_name = "webcodecs",                                        \
        CODEC_PIXFMTS(AV_PIX_FMT_YUV420P, AV_PIX_FMT_NV12),                   \
        .p.priv_class   = &encoder_class,                                     \
        .priv_data_size = sizeof(WebCodecsContext),                           \
        .defaults       = encoder_defaults,                                   \
        .init           = encode_init,                                        \
        FF_CODEC_RECEIVE_PACKET_CB(receive_packet),                           \
        .close          = encode_close,                                       \
        .caps_internal  = FF_CODEC_CAP_INIT_CLEANUP,                          \
    };

/* AVOID_PROBING keeps libavformat from opening a browser codec to probe. */
#define DECODER(short_name, long_name, id_, bsfs_)                            \
    const FFCodec ff_ ## short_name ## _webcodecs_decoder = {                 \
        .p.name         = #short_name "_webcodecs",                           \
        CODEC_LONG_NAME(long_name " (WebCodecs)"),                            \
        .p.type         = AVMEDIA_TYPE_VIDEO,                                 \
        .p.id           = id_,                                                \
        .p.capabilities = AV_CODEC_CAP_DELAY | AV_CODEC_CAP_DR1 |             \
                          AV_CODEC_CAP_AVOID_PROBING,                         \
        .p.wrapper_name = "webcodecs",                                        \
        .priv_data_size = sizeof(WebCodecsContext),                           \
        .init           = decode_init,                                        \
        FF_CODEC_RECEIVE_FRAME_CB(receive_frame),                             \
        .flush          = decode_flush,                                       \
        .close          = decode_close,                                       \
        .bsfs           = bsfs_,                                              \
        .caps_internal  = FF_CODEC_CAP_INIT_CLEANUP |                         \
                          FF_CODEC_CAP_SETS_FRAME_PROPS,                      \
    };

#if CONFIG_H264_WEBCODECS_ENCODER
ENCODER(h264, "H.264", AV_CODEC_ID_H264)
#endif
#if CONFIG_HEVC_WEBCODECS_ENCODER
ENCODER(hevc, "HEVC", AV_CODEC_ID_HEVC)
#endif
#if CONFIG_VP9_WEBCODECS_ENCODER
ENCODER(vp9, "VP9", AV_CODEC_ID_VP9)
#endif
#if CONFIG_AV1_WEBCODECS_ENCODER
ENCODER(av1, "AV1", AV_CODEC_ID_AV1)
#endif
#if CONFIG_H264_WEBCODECS_DECODER
DECODER(h264, "H.264", AV_CODEC_ID_H264, "h264_mp4toannexb")
#endif
#if CONFIG_HEVC_WEBCODECS_DECODER
DECODER(hevc, "HEVC", AV_CODEC_ID_HEVC, "hevc_mp4toannexb")
#endif
#if CONFIG_VP9_WEBCODECS_DECODER
DECODER(vp9, "VP9", AV_CODEC_ID_VP9, NULL)
#endif
#if CONFIG_AV1_WEBCODECS_DECODER
DECODER(av1, "AV1", AV_CODEC_ID_AV1, NULL)
#endif

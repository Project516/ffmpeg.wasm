/*
 * WebAssembly SIMD motion compensation for HEVC, 8 and 10-bit.
 *
 * A block is predicted in strips of eight pixels, then four, then two. Each
 * strip is filtered to 14-bit samples, eight to a vector, which one of five
 * outputs stores: as they are, rounded to pixels, weighted, or combined with
 * the prediction from the other reference, with or without weights.
 */

#include <wasm_simd128.h>

#include "libavutil/attributes.h"
#include "libavcodec/hevc/dsp.h"
#include "libavcodec/wasm/hevc/simd128.h"

#define EXTRA 7 /* rows the 8-tap filter reads besides the block's own */

enum Output { PUT, UNI, UNI_W, BI, BI_W };

typedef struct Weights {
    v128_t w;      /* weight of the filtered samples, and of src2 for BI_W */
    v128_t round;  /* added before the shift */
    v128_t offset; /* added after it */
    int shift;
} Weights;

static av_always_inline v128_t load_pixels(const uint8_t *src, int bit_depth)
{
    return bit_depth == 8 ? wasm_u16x8_load8x8(src) : wasm_v128_load(src);
}

/* Sums of pixels times taps fit in 16 bits only for 8-bit pixels. */
static av_always_inline v128_t filter_8bit(const uint8_t *src, ptrdiff_t step,
                                           const v128_t *taps, int nb_taps)
{
    v128_t sum = wasm_i16x8_mul(wasm_u16x8_load8x8(src), taps[0]);
    for (int i = 1; i < nb_taps; i++)
        sum = wasm_i16x8_add(sum, wasm_i16x8_mul(wasm_u16x8_load8x8(src + i * step), taps[i]));
    return sum;
}

/* `pairs` holds taps 2i and 2i + 1 in turn. */
static av_always_inline v128_t filter_16bit(const v128_t *in, const v128_t *pairs,
                                            int nb_taps, int shift)
{
    v128_t lo = wasm_i32x4_dot_i16x8(wasm_i16x8_shuffle(in[0], in[1], 0, 8, 1, 9, 2, 10, 3, 11), pairs[0]);
    v128_t hi = wasm_i32x4_dot_i16x8(wasm_i16x8_shuffle(in[0], in[1], 4, 12, 5, 13, 6, 14, 7, 15), pairs[0]);
    for (int i = 2; i < nb_taps; i += 2) {
        lo = wasm_i32x4_add(lo, wasm_i32x4_dot_i16x8(
            wasm_i16x8_shuffle(in[i], in[i + 1], 0, 8, 1, 9, 2, 10, 3, 11), pairs[i / 2]));
        hi = wasm_i32x4_add(hi, wasm_i32x4_dot_i16x8(
            wasm_i16x8_shuffle(in[i], in[i + 1], 4, 12, 5, 13, 6, 14, 7, 15), pairs[i / 2]));
    }
    return wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(lo, shift), wasm_i32x4_shr(hi, shift));
}

static av_always_inline v128_t filter_pixels(const uint8_t *src, ptrdiff_t step,
                                             const v128_t *taps, const v128_t *pairs,
                                             int nb_taps, int bit_depth)
{
    v128_t in[8];

    if (bit_depth == 8)
        return filter_8bit(src, step, taps, nb_taps);
    for (int i = 0; i < nb_taps; i++)
        in[i] = wasm_v128_load(src + i * step);
    return filter_16bit(in, pairs, nb_taps, bit_depth - 8);
}

static av_always_inline void load_taps(v128_t *taps, v128_t *pairs, const int8_t *filter, int nb_taps)
{
    for (int i = 0; i < nb_taps; i++)
        taps[i] = wasm_i16x8_splat(filter[i]);
    for (int i = 0; i < nb_taps; i += 2)
        pairs[i / 2] = wasm_i32x4_splat((uint16_t)filter[i] | (uint32_t)filter[i + 1] << 16);
}

static av_always_inline void store(uint8_t *dst, v128_t v, int bytes)
{
    if (bytes == 16)
        wasm_v128_store(dst, v);
    else if (bytes == 8)
        wasm_v128_store64_lane(dst, v, 0);
    else if (bytes == 4)
        wasm_v128_store32_lane(dst, v, 0);
    else
        wasm_v128_store16_lane(dst, v, 0);
}

static av_always_inline void output(uint8_t *dst, v128_t v, const int16_t *src2, int width,
                                    const Weights *w, enum Output out, int bit_depth)
{
    if (out == PUT) {
        store(dst, v, 2 * width);
        return;
    }

    if (out == UNI || out == BI) {
        /* Saturating is safe: a sum outside 16 bits is outside the pixel range. */
        if (out == BI)
            v = wasm_i16x8_add_sat(v, wasm_v128_load(src2));
        v = wasm_i16x8_shr(wasm_i16x8_add_sat(v, w->round), w->shift);
    } else {
        v128_t lo, hi;
        if (out == BI_W) {
            const v128_t other = wasm_v128_load(src2);
            lo = wasm_i32x4_dot_i16x8(wasm_i16x8_shuffle(v, other, 0, 8, 1, 9, 2, 10, 3, 11), w->w);
            hi = wasm_i32x4_dot_i16x8(wasm_i16x8_shuffle(v, other, 4, 12, 5, 13, 6, 14, 7, 15), w->w);
        } else {
            lo = wasm_i32x4_extmul_low_i16x8(v, w->w);
            hi = wasm_i32x4_extmul_high_i16x8(v, w->w);
        }
        lo = wasm_i32x4_shr(wasm_i32x4_add(lo, w->round), w->shift);
        hi = wasm_i32x4_shr(wasm_i32x4_add(hi, w->round), w->shift);
        if (out == UNI_W) {
            lo = wasm_i32x4_add(lo, w->offset);
            hi = wasm_i32x4_add(hi, w->offset);
        }
        v = wasm_i16x8_narrow_i32x4(lo, hi);
    }

    if (bit_depth == 8) {
        store(dst, wasm_u8x16_narrow_i16x8(v, v), width);
    } else {
        v = wasm_i16x8_min(wasm_i16x8_max(v, wasm_i16x8_const_splat(0)),
                           wasm_i16x8_splat((1 << bit_depth) - 1));
        store(dst, v, 2 * width);
    }
}

static av_always_inline void predict_strip(uint8_t *dst, ptrdiff_t dststride,
                                           const uint8_t *src, ptrdiff_t srcstride,
                                           const int16_t *src2, int height, int width,
                                           const int8_t *hf, const int8_t *vf,
                                           const Weights *w, enum Output out,
                                           int nb_taps, int bit_depth)
{
    const int pixel  = bit_depth == 8 ? 1 : 2;
    const int before = nb_taps / 2 - 1;
    v128_t htaps[8], hpairs[4], vtaps[8], vpairs[4];

    if (hf) {
        load_taps(htaps, hpairs, hf, nb_taps);
        src -= before * pixel;
    }
    if (vf) {
        load_taps(vtaps, vpairs, vf, nb_taps);
        src -= before * srcstride;
    }

    if (hf && vf) {
        v128_t rows[MAX_PB_SIZE + EXTRA];

        for (int y = 0; y < height + nb_taps - 1; y++) {
            rows[y] = filter_pixels(src, pixel, htaps, hpairs, nb_taps, bit_depth);
            src    += srcstride;
        }
        for (int y = 0; y < height; y++) {
            output(dst, filter_16bit(rows + y, vpairs, nb_taps, 6), src2, width, w, out, bit_depth);
            dst  += dststride;
            src2 += MAX_PB_SIZE;
        }
        return;
    }

    for (int y = 0; y < height; y++) {
        v128_t v;

        if (hf)
            v = filter_pixels(src, pixel, htaps, hpairs, nb_taps, bit_depth);
        else if (vf)
            v = filter_pixels(src, srcstride, vtaps, vpairs, nb_taps, bit_depth);
        else
            v = wasm_i16x8_shl(load_pixels(src, bit_depth), 14 - bit_depth);
        output(dst, v, src2, width, w, out, bit_depth);
        src  += srcstride;
        dst  += dststride;
        src2 += MAX_PB_SIZE;
    }
}

static av_always_inline void predict(uint8_t *dst, ptrdiff_t dststride,
                                     const uint8_t *src, ptrdiff_t srcstride,
                                     const int16_t *src2, int height, int width,
                                     const int8_t *hf, const int8_t *vf,
                                     const Weights *w, enum Output out,
                                     int nb_taps, int bit_depth)
{
    const int pixel     = bit_depth == 8 ? 1 : 2;
    const int dst_pixel = out == PUT ? 2 : pixel;
    int x = 0;

#define STRIP(n)                                                                             \
    predict_strip(dst + x * dst_pixel, dststride, src + x * pixel, srcstride, src2 + x,      \
                  height, n, hf, vf, w, out, nb_taps, bit_depth)
    for (; x + 8 <= width; x += 8)
        STRIP(8);
    if (width & 4) {
        STRIP(4);
        x += 4;
    }
    if (width & 2)
        STRIP(2);
#undef STRIP
}

static av_always_inline Weights rounding(int shift)
{
    return (Weights) { .round = wasm_i16x8_splat(1 << (shift - 1)), .shift = shift };
}

/* Only the BI outputs read `src2`, but the others step the pointer too. */
#define FUNCS(name, dir, nb_taps, hf, vf, bit_depth)                                             \
static void put_##name##_##dir##_##bit_depth(int16_t *dst, const uint8_t *src,        \
    ptrdiff_t srcstride, int height, intptr_t mx, intptr_t my, int width)                        \
{                                                                                                \
    predict((uint8_t *)dst, MAX_PB_SIZE * sizeof(*dst), src, srcstride, dst, height, width,      \
            hf, vf, NULL, PUT, nb_taps, bit_depth);                                              \
}                                                                                                \
static void put_##name##_uni_##dir##_##bit_depth(uint8_t *dst, ptrdiff_t dststride,   \
    const uint8_t *src, ptrdiff_t srcstride, int height, intptr_t mx, intptr_t my, int width)    \
{                                                                                                \
    const Weights w = rounding(14 - bit_depth);                                                  \
    predict(dst, dststride, src, srcstride, (const int16_t *)src, height, width,                 \
            hf, vf, &w, UNI, nb_taps, bit_depth);                                                \
}                                                                                                \
static void put_##name##_uni_w_##dir##_##bit_depth(uint8_t *dst, ptrdiff_t dststride, \
    const uint8_t *src, ptrdiff_t srcstride, int height, int denom, int wx, int ox,              \
    intptr_t mx, intptr_t my, int width)                                                         \
{                                                                                                \
    const int shift = denom + 14 - bit_depth;                                                    \
    const Weights w = {                                                                          \
        .w      = wasm_i16x8_splat(wx),                                                          \
        .round  = wasm_i32x4_splat(1 << (shift - 1)),                                            \
        .offset = wasm_i32x4_splat(ox * (1 << (bit_depth - 8))),                                 \
        .shift  = shift,                                                                         \
    };                                                                                           \
    predict(dst, dststride, src, srcstride, (const int16_t *)src, height, width,                 \
            hf, vf, &w, UNI_W, nb_taps, bit_depth);                                              \
}                                                                                                \
static void put_##name##_bi_##dir##_##bit_depth(uint8_t *dst, ptrdiff_t dststride,    \
    const uint8_t *src, ptrdiff_t srcstride, const int16_t *src2, int height,                    \
    intptr_t mx, intptr_t my, int width)                                                         \
{                                                                                                \
    const Weights w = rounding(15 - bit_depth);                                                  \
    predict(dst, dststride, src, srcstride, src2, height, width,                                 \
            hf, vf, &w, BI, nb_taps, bit_depth);                                                 \
}                                                                                                \
static void put_##name##_bi_w_##dir##_##bit_depth(uint8_t *dst, ptrdiff_t dststride,  \
    const uint8_t *src, ptrdiff_t srcstride, const int16_t *src2, int height, int denom,         \
    int wx0, int wx1, int ox, intptr_t mx, intptr_t my, int width)                               \
{                                                                                                \
    const int log2wd = denom + 14 - bit_depth;                                                   \
    const Weights w = {                                                                          \
        .w     = wasm_i32x4_splat((uint16_t)wx1 | (uint32_t)wx0 << 16),                          \
        .round = wasm_i32x4_splat((ox * (1 << (bit_depth - 8)) + 1) * (1 << log2wd)),            \
        .shift = log2wd + 1,                                                                     \
    };                                                                                           \
    predict(dst, dststride, src, srcstride, src2, height, width,                                 \
            hf, vf, &w, BI_W, nb_taps, bit_depth);                                               \
}

#define FUNCS_DEPTH(bit_depth)                                                                       \
FUNCS(pel,  pixels, 8, NULL,                    NULL,                    bit_depth)                  \
FUNCS(qpel, h,      8, ff_hevc_qpel_filters[mx], NULL,                   bit_depth)                  \
FUNCS(qpel, v,      8, NULL,                    ff_hevc_qpel_filters[my], bit_depth)                 \
FUNCS(qpel, hv,     8, ff_hevc_qpel_filters[mx], ff_hevc_qpel_filters[my], bit_depth)                \
FUNCS(epel, h,      4, ff_hevc_epel_filters[mx], NULL,                   bit_depth)                  \
FUNCS(epel, v,      4, NULL,                    ff_hevc_epel_filters[my], bit_depth)                 \
FUNCS(epel, hv,     4, ff_hevc_epel_filters[mx], ff_hevc_epel_filters[my], bit_depth)

FUNCS_DEPTH(8)
FUNCS_DEPTH(10)


#define SET(name, func, dir, v, h, bit_depth)                              \
    c->put_hevc_##name[i][v][h]       = put_##func##_##dir##_##bit_depth;       \
    c->put_hevc_##name##_uni_w[i][v][h] = put_##func##_uni_w_##dir##_##bit_depth; \
    c->put_hevc_##name##_bi[i][v][h]    = put_##func##_bi_##dir##_##bit_depth;    \
    c->put_hevc_##name##_bi_w[i][v][h]  = put_##func##_bi_w_##dir##_##bit_depth;  \
    /* Without a filter this is a copy, which the C code does best. */     \
    if (v || h)                                                            \
        c->put_hevc_##name##_uni[i][v][h] = put_##func##_uni_##dir##_##bit_depth
#define SET_DEPTH(bit_depth)                    \
    for (int i = 0; i < 10; i++) {              \
        SET(qpel, pel,  pixels, 0, 0, bit_depth); \
        SET(qpel, qpel, h,      0, 1, bit_depth); \
        SET(qpel, qpel, v,      1, 0, bit_depth); \
        SET(qpel, qpel, hv,     1, 1, bit_depth); \
        SET(epel, pel,  pixels, 0, 0, bit_depth); \
        SET(epel, epel, h,      0, 1, bit_depth); \
        SET(epel, epel, v,      1, 0, bit_depth); \
        SET(epel, epel, hv,     1, 1, bit_depth); \
    }

av_cold void ff_hevc_pel_init_simd128(HEVCDSPContext *c, int bit_depth)
{
    if (bit_depth == 8) {
        SET_DEPTH(8)
    } else if (bit_depth == 10) {
        SET_DEPTH(10)
    }
}

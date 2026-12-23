/*
 * WebAssembly SIMD in-loop filters for HEVC: deblocking for 8 and 10-bit, and
 * SAO for 10-bit. FFmpeg has its own 8-bit SAO.
 */

#include <wasm_simd128.h>

#include "libavutil/attributes.h"
#include "libavutil/macros.h"
#include "libavcodec/defs.h"
#include "libavcodec/hevc/dsp.h"
#include "libavcodec/wasm/hevc/simd128.h"

/* Four lanes for each of the two segments of an edge. */
static av_always_inline v128_t segments(int a, int b)
{
    return wasm_i16x8_make(a, a, a, a, b, b, b, b);
}

static av_always_inline v128_t clip(v128_t v, v128_t limit)
{
    return wasm_i16x8_max(wasm_i16x8_min(v, limit), wasm_i16x8_neg(limit));
}

static av_always_inline v128_t clip_pixel(v128_t v, int bit_depth)
{
    return wasm_i16x8_max(wasm_i16x8_min(v, wasm_i16x8_splat((1 << bit_depth) - 1)),
                          wasm_i16x8_const_splat(0));
}

static av_always_inline v128_t load_row(const uint8_t *src, int bit_depth)
{
    return bit_depth == 8 ? wasm_u16x8_load8x8(src) : wasm_v128_load(src);
}

static av_always_inline void store_row(uint8_t *dst, v128_t v, int bit_depth)
{
    if (bit_depth == 8)
        wasm_v128_store64_lane(dst, wasm_u8x16_narrow_i16x8(v, v), 0);
    else
        wasm_v128_store(dst, v);
}

static av_always_inline void transpose(v128_t *r)
{
    v128_t a[8], b[8];

    for (int i = 0; i < 4; i++) {
        a[2 * i]     = wasm_i16x8_shuffle(r[i], r[i + 4], 0, 8, 1, 9, 2, 10, 3, 11);
        a[2 * i + 1] = wasm_i16x8_shuffle(r[i], r[i + 4], 4, 12, 5, 13, 6, 14, 7, 15);
    }
    for (int i = 0; i < 4; i++) {
        b[2 * i]     = wasm_i16x8_shuffle(a[i], a[i + 4], 0, 8, 1, 9, 2, 10, 3, 11);
        b[2 * i + 1] = wasm_i16x8_shuffle(a[i], a[i + 4], 4, 12, 5, 13, 6, 14, 7, 15);
    }
    for (int i = 0; i < 4; i++) {
        r[2 * i]     = wasm_i16x8_shuffle(b[i], b[i + 4], 0, 8, 1, 9, 2, 10, 3, 11);
        r[2 * i + 1] = wasm_i16x8_shuffle(b[i], b[i + 4], 4, 12, 5, 13, 6, 14, 7, 15);
    }
}

#define ADD(a, b)        wasm_i16x8_add(a, b)
#define SUB(a, b)        wasm_i16x8_sub(a, b)
#define SHL(a, n)        wasm_i16x8_shl(a, n)
#define SHR(a, n)        wasm_i16x8_shr(a, n)
#define SELECT(a, b, m)  wasm_v128_bitselect(a, b, m)

/* One side of the strong filter: a0 is next to the edge, b0 and b1 across it. */
static av_always_inline void strong(v128_t *out, v128_t a3, v128_t a2, v128_t a1, v128_t a0,
                                    v128_t b0, v128_t b1, v128_t tc2, v128_t mask)
{
    const v128_t two  = wasm_i16x8_const_splat(2);
    const v128_t four = wasm_i16x8_const_splat(4);
    const v128_t sum  = ADD(ADD(a1, a0), b0);
    v128_t v0 = SHR(ADD(ADD(ADD(a2, b1), SHL(sum, 1)), four), 3);
    v128_t v1 = SHR(ADD(ADD(a2, sum), two), 2);
    v128_t v2 = SHR(ADD(ADD(SHL(ADD(a3, a2), 1), ADD(a2, sum)), four), 3);

    out[0] = SELECT(ADD(a0, clip(SUB(v0, a0), tc2)), out[0], mask);
    out[1] = SELECT(ADD(a1, clip(SUB(v1, a1), tc2)), out[1], mask);
    out[2] = SELECT(ADD(a2, clip(SUB(v2, a2), tc2)), out[2], mask);
}

static av_always_inline void luma(uint8_t *pix, ptrdiff_t stride, int beta,
                                  const int32_t *tcs, const uint8_t *no_p, const uint8_t *no_q,
                                  int vertical, int bit_depth)
{
    const int pixel = bit_depth == 8 ? 1 : 2;
    uint8_t *start  = pix - 4 * (vertical ? pixel : stride);
    int tc[2], weak[2] = { 0 }, hard[2] = { 0 }, two_p[2] = { 0 }, two_q[2] = { 0 };
    int16_t dp[8], dq[8], flat[8], step[8];
    v128_t r[8], p[3], q[3], keep_p, keep_q, delta, small, tcv, half;

    for (int i = 0; i < 8; i++)
        r[i] = load_row(start + i * stride, bit_depth);
    if (vertical)
        transpose(r);
#define P(n) r[3 - (n)]
#define Q(n) r[4 + (n)]

    beta <<= bit_depth - 8;
    wasm_v128_store(dp, wasm_i16x8_abs(ADD(SUB(P(2), SHL(P(1), 1)), P(0))));
    wasm_v128_store(dq, wasm_i16x8_abs(ADD(SUB(Q(2), SHL(Q(1), 1)), Q(0))));
    wasm_v128_store(flat, ADD(wasm_i16x8_abs(SUB(P(3), P(0))), wasm_i16x8_abs(SUB(Q(3), Q(0)))));
    wasm_v128_store(step, wasm_i16x8_abs(SUB(P(0), Q(0))));

    /* The first and last line of a segment decide for all four. */
    for (int j = 0; j < 2; j++) {
        const int a = 4 * j, b = a + 3;
        const int d0 = dp[a] + dq[a], d3 = dp[b] + dq[b];

        tc[j] = tcs[j] << (bit_depth - 8);
        if (d0 + d3 >= beta)
            continue;
        hard[j] = flat[a] < beta >> 3 && flat[b] < beta >> 3 &&
                  step[a] < (tc[j] * 5 + 1) >> 1 && step[b] < (tc[j] * 5 + 1) >> 1 &&
                  d0 << 1 < beta >> 2 && d3 << 1 < beta >> 2;
        weak[j]  = !hard[j];
        two_p[j] = dp[a] + dp[b] < (beta + (beta >> 1)) >> 3;
        two_q[j] = dq[a] + dq[b] < (beta + (beta >> 1)) >> 3;
    }
    if (!(hard[0] | hard[1] | weak[0] | weak[1]))
        return;

    for (int i = 0; i < 3; i++) {
        p[i] = P(i);
        q[i] = Q(i);
    }
    tcv    = segments(tc[0], tc[1]);
    keep_p = segments(no_p[0] ? 0 : -1, no_p[1] ? 0 : -1);
    keep_q = segments(no_q[0] ? 0 : -1, no_q[1] ? 0 : -1);

    if (hard[0] | hard[1]) {
        const v128_t mask = segments(-hard[0], -hard[1]);
        const v128_t tc2  = SHL(tcv, 1);
        strong(p, P(3), P(2), P(1), P(0), Q(0), Q(1), tc2, wasm_v128_and(mask, keep_p));
        strong(q, Q(3), Q(2), Q(1), Q(0), P(0), P(1), tc2, wasm_v128_and(mask, keep_q));
    }
    if (weak[0] | weak[1]) {
        const v128_t one = wasm_i16x8_const_splat(1);
        v128_t mask, across = SUB(Q(0), P(0)), v;

        delta = SUB(wasm_i16x8_mul(across, wasm_i16x8_const_splat(9)),
                    wasm_i16x8_mul(SUB(Q(1), P(1)), wasm_i16x8_const_splat(3)));
        delta = SHR(ADD(delta, wasm_i16x8_const_splat(8)), 4);
        small = wasm_i16x8_lt(wasm_i16x8_abs(delta), segments(tc[0] * 10, tc[1] * 10));
        mask  = wasm_v128_and(small, segments(-weak[0], -weak[1]));
        keep_p = wasm_v128_and(keep_p, mask);
        keep_q = wasm_v128_and(keep_q, mask);
        delta  = clip(delta, tcv);
        half   = SHR(tcv, 1);

        p[0] = SELECT(clip_pixel(ADD(P(0), delta), bit_depth), p[0], keep_p);
        q[0] = SELECT(clip_pixel(SUB(Q(0), delta), bit_depth), q[0], keep_q);

        v    = SUB(SHR(ADD(ADD(P(2), P(0)), one), 1), P(1));
        v    = clip(SHR(ADD(v, delta), 1), half);
        p[1] = SELECT(clip_pixel(ADD(P(1), v), bit_depth), p[1],
                      wasm_v128_and(keep_p, segments(-two_p[0], -two_p[1])));
        v    = SUB(SHR(ADD(ADD(Q(2), Q(0)), one), 1), Q(1));
        v    = clip(SHR(SUB(v, delta), 1), half);
        q[1] = SELECT(clip_pixel(ADD(Q(1), v), bit_depth), q[1],
                      wasm_v128_and(keep_q, segments(-two_q[0], -two_q[1])));
    }

    for (int i = 0; i < 3; i++) {
        P(i) = p[i];
        Q(i) = q[i];
    }
#undef P
#undef Q
    if (vertical)
        transpose(r);
    for (int i = vertical ? 0 : 1; i < (vertical ? 8 : 7); i++)
        store_row(start + i * stride, r[i], bit_depth);
}

static av_always_inline void chroma(uint8_t *pix, ptrdiff_t stride, const int32_t *tcs,
                                    const uint8_t *no_p, const uint8_t *no_q,
                                    int vertical, int bit_depth)
{
    const int pixel = bit_depth == 8 ? 1 : 2;
    /* A vertical edge is read eight wide, to share the transpose. */
    uint8_t *start  = pix - (vertical ? 4 * pixel : 2 * stride);
    const int first = vertical ? 2 : 0;
    const v128_t tc = segments(FFMAX(tcs[0], 0) << (bit_depth - 8), FFMAX(tcs[1], 0) << (bit_depth - 8));
    v128_t r[8], delta, p0, q0;

    for (int i = 0; i < (vertical ? 8 : 4); i++)
        r[i] = load_row(start + i * stride, bit_depth);
    if (vertical)
        transpose(r);

    p0    = r[first + 1];
    q0    = r[first + 2];
    delta = ADD(SHL(SUB(q0, p0), 2), SUB(r[first], r[first + 3]));
    delta = clip(SHR(ADD(delta, wasm_i16x8_const_splat(4)), 3), tc);
    r[first + 1] = SELECT(p0, clip_pixel(ADD(p0, delta), bit_depth), segments(-!!no_p[0], -!!no_p[1]));
    r[first + 2] = SELECT(q0, clip_pixel(SUB(q0, delta), bit_depth), segments(-!!no_q[0], -!!no_q[1]));

    if (!vertical) {
        store_row(start + stride,     r[1], bit_depth);
        store_row(start + 2 * stride, r[2], bit_depth);
        return;
    }
    /* Only the two pixels at the edge are written. */
    p0 = wasm_i16x8_shuffle(r[3], r[4], 0, 8, 1, 9, 2, 10, 3, 11);
    q0 = wasm_i16x8_shuffle(r[3], r[4], 4, 12, 5, 13, 6, 14, 7, 15);
    if (bit_depth == 8) {
        p0 = wasm_u8x16_narrow_i16x8(p0, q0);
#define STORE(n) wasm_v128_store16_lane(pix - 1 + n * stride, p0, n)
        STORE(0); STORE(1); STORE(2); STORE(3); STORE(4); STORE(5); STORE(6); STORE(7);
#undef STORE
    } else {
#define STORE(n)                                                     \
        wasm_v128_store32_lane(pix - 2 + n * stride, p0, n);         \
        wasm_v128_store32_lane(pix - 2 + (n + 4) * stride, q0, n)
        STORE(0); STORE(1); STORE(2); STORE(3);
#undef STORE
    }
}

/* FFmpeg names these after the direction of the edge. */
#define DEBLOCK(bit_depth)                                                                        \
static void h_luma_##bit_depth(uint8_t *pix, ptrdiff_t stride, int beta, const int32_t *tc,       \
                               const uint8_t *no_p, const uint8_t *no_q)                          \
{                                                                                                 \
    luma(pix, stride, beta, tc, no_p, no_q, 0, bit_depth);                                        \
}                                                                                                 \
static void v_luma_##bit_depth(uint8_t *pix, ptrdiff_t stride, int beta, const int32_t *tc,       \
                               const uint8_t *no_p, const uint8_t *no_q)                          \
{                                                                                                 \
    luma(pix, stride, beta, tc, no_p, no_q, 1, bit_depth);                                        \
}                                                                                                 \
static void h_chroma_##bit_depth(uint8_t *pix, ptrdiff_t stride, const int32_t *tc,               \
                                 const uint8_t *no_p, const uint8_t *no_q)                        \
{                                                                                                 \
    chroma(pix, stride, tc, no_p, no_q, 0, bit_depth);                                            \
}                                                                                                 \
static void v_chroma_##bit_depth(uint8_t *pix, ptrdiff_t stride, const int32_t *tc,               \
                                 const uint8_t *no_p, const uint8_t *no_q)                        \
{                                                                                                 \
    chroma(pix, stride, tc, no_p, no_q, 1, bit_depth);                                            \
}
DEBLOCK(8)
DEBLOCK(10)

/* Both SAO filters write whole vectors, as FFmpeg's 8-bit ones do. */
static void sao_band_10(uint8_t *dst, const uint8_t *src, ptrdiff_t stride_dst, ptrdiff_t stride_src,
                        const int16_t *sao_offset_val, int sao_left_class, int width, int height)
{
    int8_t table[32] = { 0 };
    v128_t low, high;

    for (int k = 0; k < 4; k++)
        table[(k + sao_left_class) & 31] = (int8_t)sao_offset_val[k + 1];
    low  = wasm_v128_load(table);
    high = wasm_v128_load(table + 16);

    for (int y = 0; y < height; y++) {
        for (int x = 0; x < width; x += 8) {
            v128_t v    = wasm_v128_load(src + 2 * x);
            v128_t band = wasm_u16x8_shr(v, 5);
            v128_t off  = wasm_v128_or(wasm_i8x16_swizzle(low, band),
                                       wasm_i8x16_swizzle(high, wasm_i8x16_sub(band, wasm_i8x16_const_splat(16))));
            off = SHR(SHL(off, 8), 8);
            wasm_v128_store(dst + 2 * x, clip_pixel(ADD(v, off), 10));
        }
        dst += stride_dst;
        src += stride_src;
    }
}

static void sao_edge_10(uint8_t *dst, const uint8_t *src, ptrdiff_t stride_dst,
                        const int16_t *sao_offset_val, int eo, int width, int height)
{
    static const int8_t pos[4][2] = { { 1, 0 }, { 0, 1 }, { 1, 1 }, { -1, 1 } };
    const ptrdiff_t stride_src = 2 * MAX_PB_SIZE + AV_INPUT_BUFFER_PADDING_SIZE;
    const ptrdiff_t next       = 2 * pos[eo][0] + pos[eo][1] * stride_src;
    /* Offsets by how many neighbors are smaller, less how many are larger, plus 2. */
    const v128_t offsets = wasm_i16x8_make(sao_offset_val[1], sao_offset_val[2], sao_offset_val[0],
                                           sao_offset_val[3], sao_offset_val[4], 0, 0, 0);

    for (int y = 0; y < height; y++) {
        for (int x = 0; x < width; x += 8) {
            const v128_t v = wasm_v128_load(src + 2 * x);
            const v128_t a = wasm_v128_load(src + 2 * x - next);
            const v128_t b = wasm_v128_load(src + 2 * x + next);
            v128_t i = ADD(wasm_i16x8_lt(v, a), wasm_i16x8_lt(v, b));

            i = SUB(SUB(i, wasm_i16x8_gt(v, a)), wasm_i16x8_gt(v, b));
            i = ADD(i, wasm_i16x8_const_splat(2));
            i = ADD(wasm_i16x8_mul(i, wasm_i16x8_const_splat(0x202)), wasm_i16x8_const_splat(0x100));
            wasm_v128_store(dst + 2 * x, clip_pixel(ADD(v, wasm_i8x16_swizzle(offsets, i)), 10));
        }
        src += stride_src;
        dst += stride_dst;
    }
}

#define SET(bit_depth)                                                                 \
    c->hevc_h_loop_filter_luma   = c->hevc_h_loop_filter_luma_c   = h_luma_##bit_depth;   \
    c->hevc_v_loop_filter_luma   = c->hevc_v_loop_filter_luma_c   = v_luma_##bit_depth;   \
    c->hevc_h_loop_filter_chroma = c->hevc_h_loop_filter_chroma_c = h_chroma_##bit_depth; \
    c->hevc_v_loop_filter_chroma = c->hevc_v_loop_filter_chroma_c = v_chroma_##bit_depth

av_cold void ff_hevc_loopfilter_init_simd128(HEVCDSPContext *c, int bit_depth)
{
    if (bit_depth == 8) {
        SET(8);
    } else if (bit_depth == 10) {
        SET(10);
        for (int i = 0; i < 5; i++) {
            c->sao_band_filter[i] = sao_band_10;
            c->sao_edge_filter[i] = sao_edge_10;
        }
    }
}

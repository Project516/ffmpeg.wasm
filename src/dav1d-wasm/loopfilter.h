/* WebAssembly SIMD for dav1d's 8-bit loop filter, included by
 * src/loopfilter_tmpl.c. A call filters four lines of pixels, one per int16
 * lane. Only lanes 0 to 3 are ever stored.
 *
 * Follows dav1d's C code, Copyright 2018 VideoLAN and dav1d authors,
 * BSD-2-Clause. */

#include <wasm_simd128.h>

#include "src/cpu.h"

static ALWAYS_INLINE v128_t absdiff(const v128_t a, const v128_t b) {
    return wasm_i16x8_abs(wasm_i16x8_sub(a, b));
}

static ALWAYS_INLINE v128_t max3(const v128_t a, const v128_t b,
                                 const v128_t c)
{
    return wasm_i16x8_max(a, wasm_i16x8_max(b, c));
}

static ALWAYS_INLINE int any_line(const v128_t mask) {
    return wasm_i64x2_extract_lane(mask, 0) != 0;
}

static ALWAYS_INLINE v128_t clip_diff(const v128_t v) {
    return wasm_i16x8_min(wasm_i16x8_max(v, wasm_i16x8_splat(-128)),
                          wasm_i16x8_splat(127));
}

/* v[7 - i] is p_i and v[8 + i] is q_i. Returns 0 if no line changes. */
static ALWAYS_INLINE int
filter_lines(v128_t v[16], const int E, const int I, const int H,
             const int wd)
{
    v128_t o[16];
    const int reach = wd == 4 ? 2 : wd == 6 ? 3 : wd == 8 ? 4 : 7;
    for (int i = 8 - reach; i < 8 + reach; i++)
        o[i] = v[i];
#define P(i) o[7 - (i)]
#define Q(i) o[8 + (i)]
#define SET(x, val, mask) v[x] = wasm_v128_bitselect(val, v[x], mask)
#define ADD(a, b) wasm_i16x8_add(a, b)
#define SUB(a, b) wasm_i16x8_sub(a, b)
#define SHR(a, n) wasm_i16x8_shr(a, n)

    const v128_t step = wasm_i16x8_max(absdiff(P(1), P(0)),
                                       absdiff(Q(1), Q(0)));
    v128_t inner = step;
    if (wd > 4)
        inner = max3(inner, absdiff(P(2), P(1)), absdiff(Q(2), Q(1)));
    if (wd > 6)
        inner = max3(inner, absdiff(P(3), P(2)), absdiff(Q(3), Q(2)));
    const v128_t edge = ADD(wasm_i16x8_shl(absdiff(P(0), Q(0)), 1),
                            SHR(absdiff(P(1), Q(1)), 1));
    const v128_t fm = wasm_v128_and(
        wasm_i16x8_le(inner, wasm_i16x8_splat(I)),
        wasm_i16x8_le(edge, wasm_i16x8_splat(E)));
    if (!any_line(fm))
        return 0;

    /* the narrow filter */
    const v128_t hev = wasm_i16x8_gt(step, wasm_i16x8_splat(H));
    v128_t f = wasm_v128_and(clip_diff(SUB(P(1), Q(1))), hev);
    f = clip_diff(ADD(wasm_i16x8_mul(SUB(Q(0), P(0)), wasm_i16x8_splat(3)),
                      f));
    const v128_t max = wasm_i16x8_splat(127);
    const v128_t f1 = wasm_v128_and(fm,
        SHR(wasm_i16x8_min(ADD(f, wasm_i16x8_splat(4)), max), 3));
    const v128_t f2 = wasm_v128_and(fm,
        SHR(wasm_i16x8_min(ADD(f, wasm_i16x8_splat(3)), max), 3));
    f = wasm_v128_andnot(SHR(ADD(f1, wasm_i16x8_splat(1)), 1), hev);
    v[6] = ADD(P(1), f);
    v[7] = ADD(P(0), f2);
    v[8] = SUB(Q(0), f1);
    v[9] = SUB(Q(1), f);
    if (wd == 4)
        return 1;

    const v128_t one = wasm_i16x8_splat(1);
    v128_t flat = max3(step, absdiff(P(2), P(0)), absdiff(Q(2), Q(0)));
    if (wd >= 8)
        flat = max3(flat, absdiff(P(3), P(0)), absdiff(Q(3), Q(0)));
    flat = wasm_v128_and(fm, wasm_i16x8_le(flat, one));
    if (!any_line(flat))
        return 1;

/* Each output is a running sum: drop two taps, take two in. */
#define STEP(x, out1, out2, in1, in2, sh, mask) \
    sum = ADD(sum, SUB(ADD(in1, in2), ADD(out1, out2))); \
    SET(x, SHR(sum, sh), mask);

    if (wd == 6) {
        /* 3 * p2 + 2 * p1 + 2 * p0 + q0 + 4 */
        v128_t sum = ADD(ADD(P(2), wasm_i16x8_shl(ADD(P(2), ADD(P(1), P(0))), 1)),
                         ADD(Q(0), wasm_i16x8_splat(4)));
        SET(6, SHR(sum, 3), flat);
        STEP(7, P(2), P(2), Q(0), Q(1), 3, flat)
        STEP(8, P(2), P(1), Q(1), Q(2), 3, flat)
        STEP(9, P(1), P(0), Q(2), Q(2), 3, flat)
        return 1;
    }

    /* 3 * p3 + 2 * p2 + p1 + p0 + q0 + 4 */
    v128_t sum = ADD(ADD(wasm_i16x8_mul(P(3), wasm_i16x8_splat(3)),
                         ADD(P(2), P(2))),
                     ADD(ADD(P(1), P(0)), ADD(Q(0), wasm_i16x8_splat(4))));
    SET(5, SHR(sum, 3), flat);
    STEP(6,  P(3), P(2), P(1), Q(1), 3, flat)
    STEP(7,  P(3), P(1), P(0), Q(2), 3, flat)
    STEP(8,  P(3), P(0), Q(0), Q(3), 3, flat)
    STEP(9,  P(2), Q(0), Q(1), Q(3), 3, flat)
    STEP(10, P(1), Q(1), Q(2), Q(3), 3, flat)
    if (wd < 16)
        return 1;

    v128_t out = max3(absdiff(P(4), P(0)), absdiff(P(5), P(0)),
                      absdiff(P(6), P(0)));
    out = max3(out, absdiff(Q(4), Q(0)), absdiff(Q(5), Q(0)));
    out = wasm_i16x8_max(out, absdiff(Q(6), Q(0)));
    const v128_t wide = wasm_v128_and(flat, wasm_i16x8_le(out, one));
    if (!any_line(wide))
        return 1;

    /* 7 * p6 + 2 * p5 + 2 * p4 + p3 + p2 + p1 + p0 + q0 + 8 */
    sum = ADD(ADD(wasm_i16x8_mul(P(6), wasm_i16x8_splat(7)),
                  wasm_i16x8_shl(ADD(P(5), P(4)), 1)),
              ADD(ADD(ADD(P(3), P(2)), ADD(P(1), P(0))),
                  ADD(Q(0), wasm_i16x8_splat(8))));
    SET(2, SHR(sum, 4), wide);
    STEP(3,  P(6), P(6), P(3), Q(1), 4, wide)
    STEP(4,  P(6), P(5), P(2), Q(2), 4, wide)
    STEP(5,  P(6), P(4), P(1), Q(3), 4, wide)
    STEP(6,  P(6), P(3), P(0), Q(4), 4, wide)
    STEP(7,  P(6), P(2), Q(0), Q(5), 4, wide)
    STEP(8,  P(6), P(1), Q(1), Q(6), 4, wide)
    STEP(9,  P(5), P(0), Q(2), Q(6), 4, wide)
    STEP(10, P(4), Q(0), Q(3), Q(6), 4, wide)
    STEP(11, P(3), Q(1), Q(4), Q(6), 4, wide)
    STEP(12, P(2), Q(2), Q(5), Q(6), 4, wide)
    STEP(13, P(1), Q(3), Q(6), Q(6), 4, wide)
    return 1;
#undef STEP
#undef SHR
#undef SUB
#undef ADD
#undef SET
#undef Q
#undef P
}

/* A horizontal edge: the lines are columns, so each tap is one row. */
static ALWAYS_INLINE void
filter_edge_v(uint8_t *const dst, const ptrdiff_t stride,
              const int E, const int I, const int H, const int wd)
{
    const int reach = wd == 4 ? 2 : wd == 6 ? 3 : wd == 8 ? 4 : 7;
    const int changed = wd < 8 ? 2 : wd == 8 ? 3 : 6;
    v128_t v[16];
    for (int i = -reach; i < reach; i++)
        v[8 + i] = wasm_u16x8_extend_low_u8x16(
            wasm_v128_load32_zero(dst + i * stride));
    if (!filter_lines(v, E, I, H, wd))
        return;
    for (int i = -changed; i < changed; i++)
        wasm_v128_store32_lane(dst + i * stride,
            wasm_u8x16_narrow_i16x8(v[8 + i], v[8 + i]), 0);
}

/* Transpose four vectors as a 4x4 matrix of 32-bit lanes. */
static ALWAYS_INLINE void transpose_32(v128_t r[4]) {
    const v128_t a = wasm_i32x4_shuffle(r[0], r[1], 0, 4, 1, 5);
    const v128_t b = wasm_i32x4_shuffle(r[2], r[3], 0, 4, 1, 5);
    const v128_t c = wasm_i32x4_shuffle(r[0], r[1], 2, 6, 3, 7);
    const v128_t d = wasm_i32x4_shuffle(r[2], r[3], 2, 6, 3, 7);
    r[0] = wasm_i64x2_shuffle(a, b, 0, 2);
    r[1] = wasm_i64x2_shuffle(a, b, 1, 3);
    r[2] = wasm_i64x2_shuffle(c, d, 0, 2);
    r[3] = wasm_i64x2_shuffle(c, d, 1, 3);
}

/* Transpose the 4x4 bytes inside one vector. */
static ALWAYS_INLINE v128_t transpose_8(const v128_t v) {
    return wasm_i8x16_shuffle(v, v, 0, 4, 8, 12, 1, 5, 9, 13,
                              2, 6, 10, 14, 3, 7, 11, 15);
}

/* A vertical edge: the lines are rows, so transpose them to filter. Both
 * blocks next to the edge are at least `half` pixels wide, so the whole span
 * is inside the picture. */
static ALWAYS_INLINE void
filter_edge_h(uint8_t *const dst, const ptrdiff_t stride,
              const int E, const int I, const int H, const int wd)
{
    const int half = wd == 4 ? 2 : wd == 16 ? 8 : 4;
    v128_t r[4], col[16], v[16];

    for (int i = 0; i < 4; i++) {
        const uint8_t *const p = dst + i * stride - half;
        r[i] = half == 2 ? wasm_v128_load32_zero(p) :
               half == 4 ? wasm_v128_load64_zero(p) : wasm_v128_load(p);
    }
    transpose_32(r);
    for (int j = 0; j < half / 2; j++) {
        const v128_t t = transpose_8(r[j]);
        col[4 * j + 0] = t;
        col[4 * j + 1] = wasm_i32x4_shuffle(t, t, 1, 1, 1, 1);
        col[4 * j + 2] = wasm_i32x4_shuffle(t, t, 2, 2, 2, 2);
        col[4 * j + 3] = wasm_i32x4_shuffle(t, t, 3, 3, 3, 3);
    }
    for (int i = 0; i < 2 * half; i++)
        v[8 - half + i] = wasm_u16x8_extend_low_u8x16(col[i]);

    if (!filter_lines(v, E, I, H, wd))
        return;

    for (int i = 0; i < 2 * half; i++)
        col[i] = wasm_u8x16_narrow_i16x8(v[8 - half + i], v[8 - half + i]);
    for (int j = 0; j < 4; j++) {
        if (j >= half / 2) {
            r[j] = wasm_i64x2_const(0, 0);
            continue;
        }
        const v128_t *const c = col + 4 * j;
        r[j] = transpose_8(wasm_i64x2_shuffle(
            wasm_i32x4_shuffle(c[0], c[1], 0, 4, 0, 4),
            wasm_i32x4_shuffle(c[2], c[3], 0, 4, 0, 4), 0, 2));
    }
    transpose_32(r);
    for (int i = 0; i < 4; i++) {
        uint8_t *const p = dst + i * stride - half;
        if (half == 2)      wasm_v128_store32_lane(p, r[i], 0);
        else if (half == 4) wasm_v128_store64_lane(p, r[i], 0);
        else                wasm_v128_store(p, r[i]);
    }
}

#define EDGE_FN(dir, wd) \
static NOINLINE void filter_edge_##dir##_##wd(uint8_t *const dst, \
    const ptrdiff_t stride, const int E, const int I, const int H) \
{ \
    filter_edge_##dir(dst, stride, E, I, H, wd); \
}

EDGE_FN(h, 4)
EDGE_FN(h, 6)
EDGE_FN(h, 8)
EDGE_FN(h, 16)
EDGE_FN(v, 4)
EDGE_FN(v, 6)
EDGE_FN(v, 8)
EDGE_FN(v, 16)

/* The same walk over the block edges as the C functions. */
#define SB_FN(name, dir, uv, next, l_next, l_prev) \
static void name(uint8_t *dst, const ptrdiff_t stride, \
                 const uint32_t *const vmask, const uint8_t (*l)[4], \
                 const ptrdiff_t b4_stride, const Av1FilterLUT *const lut, \
                 const int unused) \
{ \
    const unsigned vm = vmask[0] | vmask[1] | (uv ? 0 : vmask[2]); \
    for (unsigned b = 1; vm & ~(b - 1); b <<= 1, dst += next, l += l_next) { \
        if (!(vm & b)) continue; \
        const int L = l[0][0] ? l[0][0] : l[l_prev][0]; \
        if (!L) continue; \
        const int H = L >> 4, E = lut->e[L], I = lut->i[L]; \
        if (!uv && (vmask[2] & b)) \
            filter_edge_##dir##_16(dst, stride, E, I, H); \
        else if (!(vmask[1] & b)) \
            filter_edge_##dir##_4(dst, stride, E, I, H); \
        else if (uv) \
            filter_edge_##dir##_6(dst, stride, E, I, H); \
        else \
            filter_edge_##dir##_8(dst, stride, E, I, H); \
    } \
}

SB_FN(loop_filter_h_sb128y_wasm,  h, 0, 4 * stride, b4_stride, -1)
SB_FN(loop_filter_v_sb128y_wasm,  v, 0, 4, 1, -b4_stride)
SB_FN(loop_filter_h_sb128uv_wasm, h, 1, 4 * stride, b4_stride, -1)
SB_FN(loop_filter_v_sb128uv_wasm, v, 1, 4, 1, -b4_stride)

static COLD void loop_filter_dsp_init_wasm(Dav1dLoopFilterDSPContext *const c) {
    if (!(dav1d_get_cpu_flags() & DAV1D_WASM_CPU_FLAG_SIMD128))
        return;

    c->loop_filter_sb[0][0] = loop_filter_h_sb128y_wasm;
    c->loop_filter_sb[0][1] = loop_filter_v_sb128y_wasm;
    c->loop_filter_sb[1][0] = loop_filter_h_sb128uv_wasm;
    c->loop_filter_sb[1][1] = loop_filter_v_sb128uv_wasm;
}

/* WebAssembly SIMD for dav1d's 8-bit CDEF filter, included by
 * src/cdef_tmpl.c, whose padding() it uses.
 *
 * Follows dav1d's C code, Copyright 2018 VideoLAN and dav1d authors,
 * BSD-2-Clause. */

#include <wasm_simd128.h>

#include "src/cpu.h"

/* A vector holds one row of 8, or two rows of 4. */

static ALWAYS_INLINE v128_t load_tmp(const int16_t *const p, const int w) {
    return w == 8 ? wasm_v128_load(p) :
        wasm_v128_load64_lane(p + 12, wasm_v128_load64_zero(p), 1);
}

static ALWAYS_INLINE v128_t load_dst(const uint8_t *const p,
                                     const ptrdiff_t stride, const int w)
{
    return w == 8 ? wasm_u16x8_load8x8(p) : wasm_u16x8_extend_low_u8x16(
        wasm_v128_load32_lane(p + stride, wasm_v128_load32_zero(p), 1));
}

/* constrain() of p - px. Padding is INT16_MIN, which saturates to a
 * difference of 32768 and so contributes nothing. */
static ALWAYS_INLINE v128_t constrain_wasm(const v128_t p, const v128_t px,
                                           const v128_t threshold,
                                           const int shift)
{
    const v128_t diff = wasm_i16x8_sub_sat(p, px);
    const v128_t adiff = wasm_i16x8_abs(diff);
    const v128_t v = wasm_u16x8_min(adiff,
        wasm_u16x8_sub_sat(threshold, wasm_u16x8_shr(adiff, shift)));
    const v128_t sign = wasm_i16x8_shr(diff, 15);
    return wasm_i16x8_sub(wasm_v128_xor(v, sign), sign);
}

static ALWAYS_INLINE void
cdef_filter_wasm(uint8_t *dst, const ptrdiff_t dst_stride, const int16_t *tmp,
                 const int pri_strength, const int sec_strength,
                 const int dir, const int damping, const int w, int h,
                 const int pri, const int sec)
{
    const int8_t (*const dirs)[2] = &dav1d_cdef_directions[dir];
    const int rows = w == 8 ? 1 : 2;
    const v128_t pri_thr = wasm_i16x8_splat(pri_strength);
    const v128_t sec_thr = wasm_i16x8_splat(sec_strength);
    const int pri_shift = pri ? imax(0, damping - ulog2(pri_strength)) : 0;
    const int sec_shift = sec ? damping - ulog2(sec_strength) : 0;
    const int pri_tap = 4 - (pri_strength & 1);

    do {
        const v128_t px = load_dst(dst, dst_stride, w);
        v128_t sum = wasm_i16x8_splat(0);
        v128_t min = px, max = px;

/* The min/max of the neighbours only limits the result when both strengths
 * are set. Unsigned min and signed max both skip the INT16_MIN padding. */
#define NEIGHBOUR(name, off) \
        const v128_t name = load_tmp(tmp + (off), w); \
        if (pri && sec) { \
            min = wasm_u16x8_min(min, name); \
            max = wasm_i16x8_max(max, name); \
        }

        for (int k = 0; k < 2; k++) {
            if (pri) {
                NEIGHBOUR(p0, dirs[2][k])
                NEIGHBOUR(p1, -dirs[2][k])
                const int tap = k ? (pri_tap & 3) | 2 : pri_tap;
                const v128_t c = wasm_i16x8_add(
                    constrain_wasm(p0, px, pri_thr, pri_shift),
                    constrain_wasm(p1, px, pri_thr, pri_shift));
                sum = wasm_i16x8_add(sum,
                    wasm_i16x8_mul(c, wasm_i16x8_splat(tap)));
            }
            if (sec) {
                NEIGHBOUR(s0, dirs[4][k])
                NEIGHBOUR(s1, -dirs[4][k])
                NEIGHBOUR(s2, dirs[0][k])
                NEIGHBOUR(s3, -dirs[0][k])
                const v128_t c = wasm_i16x8_add(
                    wasm_i16x8_add(
                        constrain_wasm(s0, px, sec_thr, sec_shift),
                        constrain_wasm(s1, px, sec_thr, sec_shift)),
                    wasm_i16x8_add(
                        constrain_wasm(s2, px, sec_thr, sec_shift),
                        constrain_wasm(s3, px, sec_thr, sec_shift)));
                sum = wasm_i16x8_add(sum,
                    wasm_i16x8_mul(c, wasm_i16x8_splat(2 - k)));
            }
        }
#undef NEIGHBOUR

        /* px + ((sum - (sum < 0) + 8) >> 4) */
        sum = wasm_i16x8_add(sum, wasm_i16x8_shr(sum, 15));
        sum = wasm_i16x8_add(sum, wasm_i16x8_splat(8));
        v128_t out = wasm_i16x8_add(px, wasm_i16x8_shr(sum, 4));
        if (pri && sec)
            out = wasm_i16x8_min(wasm_i16x8_max(out, min), max);

        out = wasm_u8x16_narrow_i16x8(out, out);
        if (w == 8) {
            wasm_v128_store64_lane(dst, out, 0);
        } else {
            wasm_v128_store32_lane(dst, out, 0);
            wasm_v128_store32_lane(dst + dst_stride, out, 1);
        }
        dst += rows * dst_stride;
        tmp += rows * 12;
    } while (h -= rows);
}

static ALWAYS_INLINE void
cdef_filter_block_wasm(uint8_t *const dst, const ptrdiff_t stride,
                       const uint8_t (*const left)[2],
                       const uint8_t *const top, const uint8_t *const bottom,
                       const int pri_strength, const int sec_strength,
                       const int dir, const int damping,
                       const enum CdefEdgeFlags edges,
                       const int w, const int h)
{
    int16_t tmp_buf[144];
    int16_t *const tmp = tmp_buf + 2 * 12 + 2;

    padding(tmp, 12, dst, stride, left, top, bottom, w, h, edges);

    if (!sec_strength)
        cdef_filter_wasm(dst, stride, tmp, pri_strength, sec_strength, dir,
                         damping, w, h, 1, 0);
    else if (!pri_strength)
        cdef_filter_wasm(dst, stride, tmp, pri_strength, sec_strength, dir,
                         damping, w, h, 0, 1);
    else
        cdef_filter_wasm(dst, stride, tmp, pri_strength, sec_strength, dir,
                         damping, w, h, 1, 1);
}

#define cdef_fn_wasm(w, h) \
static void cdef_filter_block_##w##x##h##_wasm(uint8_t *const dst, \
    const ptrdiff_t stride, const uint8_t (*const left)[2], \
    const uint8_t *const top, const uint8_t *const bottom, \
    const int pri_strength, const int sec_strength, const int dir, \
    const int damping, const enum CdefEdgeFlags edges) \
{ \
    cdef_filter_block_wasm(dst, stride, left, top, bottom, pri_strength, \
                           sec_strength, dir, damping, edges, w, h); \
}

cdef_fn_wasm(4, 4)
cdef_fn_wasm(4, 8)
cdef_fn_wasm(8, 8)

static COLD void cdef_dsp_init_wasm(Dav1dCdefDSPContext *const c) {
    if (!(dav1d_get_cpu_flags() & DAV1D_WASM_CPU_FLAG_SIMD128))
        return;

    c->fb[0] = cdef_filter_block_8x8_wasm;
    c->fb[1] = cdef_filter_block_4x8_wasm;
    c->fb[2] = cdef_filter_block_4x4_wasm;
}

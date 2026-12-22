/* WebAssembly SIMD for dav1d's 8-bit motion compensation, included by
 * src/mc_tmpl.c. Every result must match the C there bit for bit. Loads and
 * stores never go past the pixels the C code touches.
 *
 * Follows dav1d's C code, Copyright 2018 VideoLAN and dav1d authors,
 * BSD-2-Clause. */

#include <wasm_simd128.h>

#include "src/cpu.h"

/* Interleave the low or high four int16 lanes of two vectors, for
 * i32x4.dot_i16x8_s. */
#define ZIP_LO(a, b) wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11)
#define ZIP_HI(a, b) wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15)

/* n (8, 4 or 2) pixels widened to int16. */
static ALWAYS_INLINE v128_t load_px(const uint8_t *const p, const int n) {
    if (n == 8)
        return wasm_u16x8_load8x8(p);
    return wasm_u16x8_extend_low_u8x16(n == 4 ?
        wasm_v128_load32_zero(p) :
        wasm_v128_load16_lane(p, wasm_i64x2_const(0, 0), 0));
}

/* Write n results: int16 for prep, clipped to pixels for put. */
static ALWAYS_INLINE void store_row(uint8_t *const dst, const v128_t v,
                                    const int n, const int prep)
{
    if (prep) {
        if (n == 8)
            wasm_v128_store(dst, v);
        else
            wasm_v128_store64_lane(dst, v, 0);
    } else {
        const v128_t px = wasm_u8x16_narrow_i16x8(v, v);
        if (n == 8)
            wasm_v128_store64_lane(dst, px, 0);
        else if (n == 4)
            wasm_v128_store32_lane(dst, px, 0);
        else
            wasm_v128_store16_lane(dst, px, 0);
    }
}

/* Filter n pixels whose taps are step bytes apart. The sum fits int16. Only
 * the middle `taps` coefficients are non-zero. */
static ALWAYS_INLINE v128_t filter_px(const uint8_t *const src,
                                      const ptrdiff_t step,
                                      const v128_t *const k,
                                      const int taps, const int n)
{
    const int first = (8 - taps) / 2;
    v128_t sum = wasm_i16x8_mul(load_px(src + (first - 3) * step, n), k[first]);
    for (int i = first + 1; i < 8 - first; i++)
        sum = wasm_i16x8_add(sum,
            wasm_i16x8_mul(load_px(src + (i - 3) * step, n), k[i]));
    return sum;
}

/* One pass from pixels, horizontal (step 1) or vertical (step stride). */
static ALWAYS_INLINE void
pass_px(uint8_t *dst, const ptrdiff_t dst_stride,
        const uint8_t *src, const ptrdiff_t src_stride, const ptrdiff_t step,
        const int w, int h, const v128_t *const k, const int rnd, const int sh,
        const int taps, const int n, const int prep)
{
    const v128_t vrnd = wasm_i16x8_splat(rnd);
    do {
        for (int x = 0; x < w; x += n) {
            const v128_t sum = filter_px(src + x, step, k, taps, n);
            store_row(dst + (x << prep),
                      wasm_i16x8_shr(wasm_i16x8_add(sum, vrnd), sh), n, prep);
        }
        dst += dst_stride;
        src += src_stride;
    } while (--h);
}

/* The second pass of a 2D filter, from the int16 rows of the first. The sum
 * needs int32. */
static ALWAYS_INLINE void
pass_mid(uint8_t *dst, const ptrdiff_t dst_stride,
         const int16_t *mid, const int mid_stride,
         const int w, int h, const v128_t *const k, const int sh,
         const int taps, const int n, const int prep)
{
    const int first = (8 - taps) / 2;
    const v128_t rnd = wasm_i32x4_splat((1 << sh) >> 1);
    v128_t pair[4];
    for (int i = 0; i < taps / 2; i++)
        pair[i] = ZIP_LO(k[first + 2 * i], k[first + 2 * i + 1]);

    do {
        for (int x = 0; x < w; x += n) {
            v128_t lo = rnd, hi = rnd;
            for (int i = 0; i < taps / 2; i++) {
                const int16_t *const p =
                    mid + x + (first + 2 * i - 3) * mid_stride;
                const v128_t a = wasm_v128_load(p);
                const v128_t b = wasm_v128_load(p + mid_stride);
                lo = wasm_i32x4_add(lo,
                    wasm_i32x4_dot_i16x8(ZIP_LO(a, b), pair[i]));
                if (n == 8)
                    hi = wasm_i32x4_add(hi,
                        wasm_i32x4_dot_i16x8(ZIP_HI(a, b), pair[i]));
            }
            lo = wasm_i32x4_shr(lo, sh);
            hi = wasm_i32x4_shr(hi, sh);
            store_row(dst + (x << prep), wasm_i16x8_narrow_i32x4(lo, hi),
                      n, prep);
        }
        mid += mid_stride;
        dst += dst_stride;
    } while (--h);
}

static ALWAYS_INLINE int count_taps(const int8_t *const f) {
    return f[0] | f[7] ? 8 : f[1] | f[6] ? 6 : 4;
}

/* Call pass with a constant lane count and tap count, so its loops unroll. */
#define BY_WIDTH(pass, taps, prep, ...) do { \
    if (w >= 8)      pass(__VA_ARGS__, taps, 8, prep); \
    else if (w == 4) pass(__VA_ARGS__, taps, 4, prep); \
    else             pass(__VA_ARGS__, taps, 2, prep); \
} while (0)

#define SPECIALIZE(pass, taps, prep, ...) do { \
    if (taps == 8)      BY_WIDTH(pass, 8, prep, __VA_ARGS__); \
    else if (taps == 6) BY_WIDTH(pass, 6, prep, __VA_ARGS__); \
    else                BY_WIDTH(pass, 4, prep, __VA_ARGS__); \
} while (0)

/* put and prep, 8-bit. For prep, dst holds int16 and dst_stride is in bytes. */
static ALWAYS_INLINE void
mc_8tap(uint8_t *const dst, const ptrdiff_t dst_stride,
        const uint8_t *const src, const ptrdiff_t src_stride,
        const int w, const int h, const int mx, const int my,
        const int filter_type, const int prep)
{
    GET_FILTERS();
    v128_t kh[8], kv[8];
    if (fh)
        for (int i = 0; i < 8; i++) kh[i] = wasm_i16x8_splat(fh[i]);
    if (fv)
        for (int i = 0; i < 8; i++) kv[i] = wasm_i16x8_splat(fv[i]);

    if (fh && fv) {
        const int htaps = count_taps(fh), vtaps = count_taps(fv);
        const int skip = (8 - vtaps) / 2;
        const int mid_stride = w < 8 ? 8 : w;
        int16_t mid[128 * 135];

        /* Only the rows the vertical taps reach. */
        SPECIALIZE(pass_px, htaps, 1,
                   (uint8_t *) (mid + skip * mid_stride),
                   mid_stride * sizeof(*mid), src + (skip - 3) * src_stride,
                   src_stride, 1, w, h + 7 - 2 * skip, kh, 2, 2);
        SPECIALIZE(pass_mid, vtaps, prep, dst, dst_stride,
                   mid + 3 * mid_stride, mid_stride, w, h, kv,
                   prep ? 6 : 10);
    } else if (fh) {
        const int htaps = count_taps(fh);
        SPECIALIZE(pass_px, htaps, prep, dst, dst_stride, src, src_stride, 1,
                   w, h, kh, prep ? 2 : 34, prep ? 2 : 6);
    } else {
        const int vtaps = count_taps(fv);
        SPECIALIZE(pass_px, vtaps, prep, dst, dst_stride, src, src_stride,
                   src_stride, w, h, kv, prep ? 2 : 32, prep ? 2 : 6);
    }
}

static NOINLINE void
put_8tap_wasm(uint8_t *const dst, const ptrdiff_t dst_stride,
              const uint8_t *const src, const ptrdiff_t src_stride,
              const int w, const int h, const int mx, const int my,
              const int filter_type)
{
    if (mx || my)
        mc_8tap(dst, dst_stride, src, src_stride, w, h, mx, my, filter_type, 0);
    else
        put_c(dst, dst_stride, src, src_stride, w, h);
}

static NOINLINE void
prep_8tap_wasm(int16_t *tmp, const uint8_t *src, const ptrdiff_t src_stride,
               const int w, int h, const int mx, const int my,
               const int filter_type)
{
    if (mx || my) {
        mc_8tap((uint8_t *) tmp, w * sizeof(*tmp), src, src_stride, w, h,
                mx, my, filter_type, 1);
        return;
    }
    const int n = w == 4 ? 4 : 8;
    do {
        for (int x = 0; x < w; x += n)
            store_row((uint8_t *) (tmp + x),
                      wasm_i16x8_shl(load_px(src + x, n), 4), n, 1);
        tmp += w;
        src += src_stride;
    } while (--h);
}

#define FNS_8TAP(name, type_h, type_v) \
static void put_8tap_##name##_wasm(uint8_t *const dst, \
                                   const ptrdiff_t dst_stride, \
                                   const uint8_t *const src, \
                                   const ptrdiff_t src_stride, \
                                   const int w, const int h, \
                                   const int mx, const int my) \
{ \
    put_8tap_wasm(dst, dst_stride, src, src_stride, w, h, mx, my, \
                  DAV1D_FILTER_8TAP_##type_h | \
                  (DAV1D_FILTER_8TAP_##type_v << 2)); \
} \
static void prep_8tap_##name##_wasm(int16_t *const tmp, \
                                    const uint8_t *const src, \
                                    const ptrdiff_t src_stride, \
                                    const int w, const int h, \
                                    const int mx, const int my) \
{ \
    prep_8tap_wasm(tmp, src, src_stride, w, h, mx, my, \
                   DAV1D_FILTER_8TAP_##type_h | \
                   (DAV1D_FILTER_8TAP_##type_v << 2)); \
}

FNS_8TAP(regular,        REGULAR, REGULAR)
FNS_8TAP(regular_sharp,  REGULAR, SHARP)
FNS_8TAP(regular_smooth, REGULAR, SMOOTH)
FNS_8TAP(smooth,         SMOOTH,  SMOOTH)
FNS_8TAP(smooth_regular, SMOOTH,  REGULAR)
FNS_8TAP(smooth_sharp,   SMOOTH,  SHARP)
FNS_8TAP(sharp,          SHARP,   SHARP)
FNS_8TAP(sharp_regular,  SHARP,   REGULAR)
FNS_8TAP(sharp_smooth,   SHARP,   SMOOTH)

/* Compound predictions. Rows of tmp are w wide. */

static ALWAYS_INLINE v128_t load_tmp(const int16_t *const p, const int n) {
    return n == 8 ? wasm_v128_load(p) : wasm_v128_load64_zero(p);
}

/* (a * wa + b * wb + rnd) >> sh, with the weights already interleaved. */
static ALWAYS_INLINE v128_t weigh(const v128_t a, const v128_t b,
                                  const v128_t w_lo, const v128_t w_hi,
                                  const int sh)
{
    const v128_t rnd = wasm_i32x4_splat((1 << sh) >> 1);
    const v128_t lo = wasm_i32x4_dot_i16x8(ZIP_LO(a, b), w_lo);
    const v128_t hi = wasm_i32x4_dot_i16x8(ZIP_HI(a, b), w_hi);
    return wasm_i16x8_narrow_i32x4(
        wasm_i32x4_shr(wasm_i32x4_add(lo, rnd), sh),
        wasm_i32x4_shr(wasm_i32x4_add(hi, rnd), sh));
}

static void avg_wasm(uint8_t *dst, const ptrdiff_t dst_stride,
                     const int16_t *tmp1, const int16_t *tmp2,
                     const int w, int h)
{
    const int n = w == 4 ? 4 : 8;
    const v128_t rnd = wasm_i16x8_splat(16);
    do {
        for (int x = 0; x < w; x += n) {
            const v128_t sum = wasm_i16x8_add(load_tmp(tmp1 + x, n),
                                              load_tmp(tmp2 + x, n));
            store_row(dst + x,
                      wasm_i16x8_shr(wasm_i16x8_add(sum, rnd), 5), n, 0);
        }
        tmp1 += w;
        tmp2 += w;
        dst += dst_stride;
    } while (--h);
}

static void w_avg_wasm(uint8_t *dst, const ptrdiff_t dst_stride,
                       const int16_t *tmp1, const int16_t *tmp2,
                       const int w, int h, const int weight)
{
    const int n = w == 4 ? 4 : 8;
    const v128_t k = ZIP_LO(wasm_i16x8_splat(weight),
                            wasm_i16x8_splat(16 - weight));
    do {
        for (int x = 0; x < w; x += n)
            store_row(dst + x, weigh(load_tmp(tmp1 + x, n),
                                     load_tmp(tmp2 + x, n), k, k, 8), n, 0);
        tmp1 += w;
        tmp2 += w;
        dst += dst_stride;
    } while (--h);
}

static void mask_wasm(uint8_t *dst, const ptrdiff_t dst_stride,
                      const int16_t *tmp1, const int16_t *tmp2,
                      const int w, int h, const uint8_t *mask)
{
    const int n = w == 4 ? 4 : 8;
    do {
        for (int x = 0; x < w; x += n) {
            const v128_t m = load_px(mask + x, n);
            const v128_t inv = wasm_i16x8_sub(wasm_i16x8_splat(64), m);
            store_row(dst + x, weigh(load_tmp(tmp1 + x, n),
                                     load_tmp(tmp2 + x, n),
                                     ZIP_LO(m, inv), ZIP_HI(m, inv), 10),
                      n, 0);
        }
        tmp1 += w;
        tmp2 += w;
        mask += w;
        dst += dst_stride;
    } while (--h);
}

/* Warped motion: every output pixel has its own 8 taps. */

/* The horizontal sums of four vectors. */
static ALWAYS_INLINE v128_t sum4(const v128_t a, const v128_t b,
                                 const v128_t c, const v128_t d)
{
    const v128_t ab = wasm_i32x4_add(wasm_i32x4_shuffle(a, b, 0, 4, 1, 5),
                                     wasm_i32x4_shuffle(a, b, 2, 6, 3, 7));
    const v128_t cd = wasm_i32x4_add(wasm_i32x4_shuffle(c, d, 0, 4, 1, 5),
                                     wasm_i32x4_shuffle(c, d, 2, 6, 3, 7));
    return wasm_i32x4_add(wasm_i64x2_shuffle(ab, cd, 0, 2),
                          wasm_i64x2_shuffle(ab, cd, 1, 3));
}

static ALWAYS_INLINE v128_t warp_taps(const int pos) {
    return wasm_i16x8_load8x8(dav1d_mc_warp_filter[64 + ((pos + 512) >> 10)]);
}

/* The horizontal pass, stored by column so the vertical pass can load eight
 * consecutive rows. */
static ALWAYS_INLINE void
warp_mid(int16_t mid[8][15], const uint8_t *src, const ptrdiff_t src_stride,
         const int16_t *const abcd, const int mx)
{
    static const uint8_t first_row[4] = { 0, 4, 8, 11 };
    const v128_t rnd = wasm_i32x4_splat(4);

    src -= 3 * src_stride + 3;
    for (int x = 0; x < 8; x++) {
        for (int i = 0; i < 4; i++) {
            const int y = first_row[i];
            v128_t d[4];
            for (int j = 0; j < 4; j++)
                d[j] = wasm_i32x4_dot_i16x8(
                    wasm_u16x8_load8x8(src + (y + j) * src_stride + x),
                    warp_taps(mx + (y + j) * abcd[1] + x * abcd[0]));
            const v128_t v = wasm_i32x4_shr(
                wasm_i32x4_add(sum4(d[0], d[1], d[2], d[3]), rnd), 3);
            wasm_v128_store64_lane(&mid[x][y],
                                   wasm_i16x8_narrow_i32x4(v, v), 0);
        }
    }
}

static ALWAYS_INLINE v128_t
warp_row(int16_t mid[8][15], const int16_t *const abcd, const int my,
         const int y, const int sh)
{
    const v128_t rnd = wasm_i32x4_splat((1 << sh) >> 1);
    v128_t half[2];
    for (int i = 0; i < 2; i++) {
        v128_t d[4];
        for (int j = 0; j < 4; j++) {
            const int x = 4 * i + j;
            d[j] = wasm_i32x4_dot_i16x8(wasm_v128_load(&mid[x][y]),
                warp_taps(my + y * abcd[3] + x * abcd[2]));
        }
        half[i] = wasm_i32x4_shr(
            wasm_i32x4_add(sum4(d[0], d[1], d[2], d[3]), rnd), sh);
    }
    return wasm_i16x8_narrow_i32x4(half[0], half[1]);
}

static void warp_affine_8x8_wasm(uint8_t *dst, const ptrdiff_t dst_stride,
                                 const uint8_t *const src,
                                 const ptrdiff_t src_stride,
                                 const int16_t *const abcd,
                                 const int mx, const int my)
{
    int16_t mid[8][15];
    warp_mid(mid, src, src_stride, abcd, mx);
    for (int y = 0; y < 8; y++, dst += dst_stride)
        store_row(dst, warp_row(mid, abcd, my, y, 11), 8, 0);
}

static void warp_affine_8x8t_wasm(int16_t *tmp, const ptrdiff_t tmp_stride,
                                  const uint8_t *const src,
                                  const ptrdiff_t src_stride,
                                  const int16_t *const abcd,
                                  const int mx, const int my)
{
    int16_t mid[8][15];
    warp_mid(mid, src, src_stride, abcd, mx);
    for (int y = 0; y < 8; y++, tmp += tmp_stride)
        wasm_v128_store(tmp, warp_row(mid, abcd, my, y, 7));
}

static COLD void mc_dsp_init_wasm(Dav1dMCDSPContext *const c) {
    if (!(dav1d_get_cpu_flags() & DAV1D_WASM_CPU_FLAG_SIMD128))
        return;

#define init_8tap(type, name) do { \
    c->mc [type] = put_8tap_##name##_wasm; \
    c->mct[type] = prep_8tap_##name##_wasm; \
} while (0)

    init_8tap(FILTER_2D_8TAP_REGULAR,        regular);
    init_8tap(FILTER_2D_8TAP_REGULAR_SMOOTH, regular_smooth);
    init_8tap(FILTER_2D_8TAP_REGULAR_SHARP,  regular_sharp);
    init_8tap(FILTER_2D_8TAP_SHARP_REGULAR,  sharp_regular);
    init_8tap(FILTER_2D_8TAP_SHARP_SMOOTH,   sharp_smooth);
    init_8tap(FILTER_2D_8TAP_SHARP,          sharp);
    init_8tap(FILTER_2D_8TAP_SMOOTH_REGULAR, smooth_regular);
    init_8tap(FILTER_2D_8TAP_SMOOTH,         smooth);
    init_8tap(FILTER_2D_8TAP_SMOOTH_SHARP,   smooth_sharp);

    c->avg      = avg_wasm;
    c->w_avg    = w_avg_wasm;
    c->mask     = mask_wasm;
    c->warp8x8  = warp_affine_8x8_wasm;
    c->warp8x8t = warp_affine_8x8t_wasm;
}

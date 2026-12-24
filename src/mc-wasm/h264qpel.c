/*
 * H.264 8-bit luma motion compensation in WebAssembly SIMD.
 *
 * The six-tap sum (1, -5, 20, 20, -5, 1) of 8-bit pixels lies in
 * [-2550, 10710], so one pass is exact in 16 bits. A quarter position is the
 * rounded average of two planes, which the kernels take as `l2`.
 */
#include "libavutil/cpu.h"
#include "libavcodec/h264qpel.h"
#include "load.h"
#include "mc.h"

/* (c + d) * 20 - (b + e) * 5 + (a + f) */
static av_always_inline v128_t tap6(v128_t a, v128_t b, v128_t c,
                                    v128_t d, v128_t e, v128_t f)
{
    v128_t t = wasm_i16x8_sub(wasm_i16x8_shl(wasm_i16x8_add(c, d), 2),
                              wasm_i16x8_add(b, e));
    return wasm_i16x8_add(wasm_i16x8_mul(t, wasm_i16x8_const_splat(5)),
                          wasm_i16x8_add(a, f));
}

static av_always_inline v128_t round5(v128_t v)
{
    return wasm_i16x8_shr(wasm_i16x8_add(v, wasm_i16x8_const_splat(16)), 5);
}

/* One filtered row of w pixels from the six taps, clipped to 8 bits. */
static av_always_inline v128_t filter_row(v128_t a, v128_t b, v128_t c,
                                          v128_t d, v128_t e, v128_t f, int w)
{
#define EXT(half, v) wasm_u16x8_extend_##half##_u8x16(v)
    v128_t lo = round5(tap6(EXT(low, a), EXT(low, b), EXT(low, c),
                            EXT(low, d), EXT(low, e), EXT(low, f)));
    v128_t hi = lo;
    if (w == 16)
        hi = round5(tap6(EXT(high, a), EXT(high, b), EXT(high, c),
                         EXT(high, d), EXT(high, e), EXT(high, f)));
#undef EXT
    return wasm_u8x16_narrow_i16x8(lo, hi);
}

static av_always_inline void output(uint8_t *dst, v128_t v, const uint8_t *l2,
                                    int w, int avg)
{
    if (l2)
        v = wasm_u8x16_avgr(v, load_n(l2, w));
    emit_n(dst, v, w, avg);
}

static av_always_inline void h_kernel(uint8_t *dst, ptrdiff_t ds,
                                      const uint8_t *src, ptrdiff_t ss,
                                      const uint8_t *l2, ptrdiff_t l2s,
                                      int w, int avg)
{
    for (int y = 0; y < w; y++, dst += ds, src += ss) {
        v128_t v = filter_row(load_n(src - 2, w), load_n(src - 1, w),
                              load_n(src, w),     load_n(src + 1, w),
                              load_n(src + 2, w), load_n(src + 3, w), w);
        output(dst, v, l2, w, avg);
        if (l2)
            l2 += l2s;
    }
}

static av_always_inline void v_kernel(uint8_t *dst, ptrdiff_t ds,
                                      const uint8_t *src, ptrdiff_t ss,
                                      const uint8_t *l2, ptrdiff_t l2s,
                                      int w, int avg)
{
    v128_t a = load_n(src - 2 * ss, w), b = load_n(src - ss, w);
    v128_t c = load_n(src, w), d = load_n(src + ss, w);
    v128_t e = load_n(src + 2 * ss, w);

    src += 3 * ss;
    for (int y = 0; y < w; y++, dst += ds, src += ss) {
        v128_t f = load_n(src, w);
        output(dst, filter_row(a, b, c, d, e, f, w), l2, w, avg);
        if (l2)
            l2 += l2s;
        a = b, b = c, c = d, d = e, e = f;
    }
}

/*
 * (a - 5b + 20c + 512) >> 10 for sums a, b and c of two first pass values, as
 * ((((a - b) >> 2) - b + c) >> 2) + c + 32 >> 6. Only the third step can leave
 * 16 bits, and only where the result clips to 0 or 255 either way, so it
 * saturates.
 */
static av_always_inline v128_t second_pass(const int16_t *t, int stride)
{
#define ROW(i) wasm_v128_load(t + (i) * stride)
    v128_t a = wasm_i16x8_add(ROW(0), ROW(5));
    v128_t b = wasm_i16x8_add(ROW(1), ROW(4));
    v128_t c = wasm_i16x8_add(ROW(2), ROW(3));
#undef ROW
    v128_t x = wasm_i16x8_sub(wasm_i16x8_shr(wasm_i16x8_sub(a, b), 2), b);
    x = wasm_i16x8_shr(wasm_i16x8_add_sat(x, c), 2);
    x = wasm_i16x8_add(wasm_i16x8_add(x, c), wasm_i16x8_const_splat(32));
    return wasm_i16x8_shr(x, 6);
}

/*
 * The centre position. hrow 0 or 1 averages it with the horizontal half pel of
 * that row, which the first pass has already summed.
 */
static av_always_inline void hv_kernel(uint8_t *dst, ptrdiff_t ds,
                                       const uint8_t *src, ptrdiff_t ss,
                                       const uint8_t *l2, ptrdiff_t l2s,
                                       int hrow, int w, int avg)
{
    enum { STRIDE = 16 };
    int16_t tmp[(16 + 5) * STRIDE];

    src -= 2 * ss;
    for (int y = 0; y < w + 5; y++, src += ss) {
        for (int x = 0; x < w; x += 8) {
            const int n = w == 4 ? 4 : 8;
#define PIX(k) wasm_u16x8_extend_low_u8x16(load_n(src + x + (k), n))
            wasm_v128_store(tmp + y * STRIDE + x,
                            tap6(PIX(-2), PIX(-1), PIX(0),
                                 PIX(1), PIX(2), PIX(3)));
#undef PIX
        }
    }

    for (int y = 0; y < w; y++, dst += ds) {
        const int16_t *t = tmp + y * STRIDE;
        v128_t lo = second_pass(t, STRIDE), hi = lo, v;
        if (w == 16)
            hi = second_pass(t + 8, STRIDE);
        v = wasm_u8x16_narrow_i16x8(lo, hi);
        if (hrow >= 0) {
            const int16_t *h = t + (2 + hrow) * STRIDE;
            v128_t hlo = round5(wasm_v128_load(h)), hhi = hlo;
            if (w == 16)
                hhi = round5(wasm_v128_load(h + 8));
            v = wasm_u8x16_avgr(v, wasm_u8x16_narrow_i16x8(hlo, hhi));
        }
        output(dst, v, l2, w, avg);
        if (l2)
            l2 += l2s;
    }
}

#define KERNELS(op, avg, w)                                                    \
static av_noinline void op##_h##w(uint8_t *dst, ptrdiff_t ds,                  \
                                  const uint8_t *src, ptrdiff_t ss,            \
                                  const uint8_t *l2, ptrdiff_t l2s)            \
{                                                                              \
    h_kernel(dst, ds, src, ss, l2, l2s, w, avg);                               \
}                                                                              \
static av_noinline void op##_v##w(uint8_t *dst, ptrdiff_t ds,                  \
                                  const uint8_t *src, ptrdiff_t ss,            \
                                  const uint8_t *l2, ptrdiff_t l2s)            \
{                                                                              \
    v_kernel(dst, ds, src, ss, l2, l2s, w, avg);                               \
}                                                                              \
static av_noinline void op##_hv##w(uint8_t *dst, ptrdiff_t ds,                 \
                                   const uint8_t *src, ptrdiff_t ss,           \
                                   const uint8_t *l2, ptrdiff_t l2s, int hrow) \
{                                                                              \
    hv_kernel(dst, ds, src, ss, l2, l2s, hrow, w, avg);                        \
}                                                                              \
static void op##_copy##w(uint8_t *dst, const uint8_t *src, ptrdiff_t stride)   \
{                                                                              \
    for (int y = 0; y < w; y++, dst += stride, src += stride)                  \
        emit_n(dst, load_n(src, w), w, avg);                                   \
}

/* x and y are the quarter offsets; mcXY names them in that order. */
#define MC(op, w, x, y, ...)                                                   \
static void op##_mc##x##y##_##w(uint8_t *dst, const uint8_t *src,              \
                                ptrdiff_t stride)                              \
{                                                                              \
    __VA_ARGS__;                                                               \
}

#define MC_ALL(op, w)                                                          \
MC(op, w, 1, 0, op##_h##w(dst, stride, src, stride, src, stride))              \
MC(op, w, 2, 0, op##_h##w(dst, stride, src, stride, NULL, 0))                  \
MC(op, w, 3, 0, op##_h##w(dst, stride, src, stride, src + 1, stride))          \
MC(op, w, 0, 1, op##_v##w(dst, stride, src, stride, src, stride))              \
MC(op, w, 0, 2, op##_v##w(dst, stride, src, stride, NULL, 0))                  \
MC(op, w, 0, 3, op##_v##w(dst, stride, src, stride, src + stride, stride))     \
CORNER(op, w, 1, 1, 0, 0) CORNER(op, w, 3, 1, 1, 0)                           \
CORNER(op, w, 1, 3, 0, 1) CORNER(op, w, 3, 3, 1, 1)                           \
MC(op, w, 2, 2, op##_hv##w(dst, stride, src, stride, NULL, 0, -1))             \
MC(op, w, 2, 1, op##_hv##w(dst, stride, src, stride, NULL, 0, 0))              \
MC(op, w, 2, 3, op##_hv##w(dst, stride, src, stride, NULL, 0, 1))              \
SIDE(op, w, 1, 0) SIDE(op, w, 3, 1)

/* The horizontal half pel of one row averaged with the vertical of one column. */
#define CORNER(op, w, x, y, col, row)                                          \
MC(op, w, x, y,                                                                \
   uint8_t half[w * w];                                                        \
   put_h##w(half, w, src + row * stride, stride, NULL, 0);                     \
   op##_v##w(dst, stride, src + col, stride, half, w))

/* mc12 and mc32: the centre averaged with a vertical half pel. */
#define SIDE(op, w, x, col)                                                    \
MC(op, w, x, 2,                                                                \
   uint8_t half[w * w];                                                        \
   put_v##w(half, w, src + col, stride, NULL, 0);                              \
   op##_hv##w(dst, stride, src, stride, half, w, -1))

KERNELS(put, 0, 16) KERNELS(put, 0, 8) KERNELS(put, 0, 4)
KERNELS(avg, 1, 16) KERNELS(avg, 1, 8) KERNELS(avg, 1, 4)
MC_ALL(put, 16) MC_ALL(put, 8) MC_ALL(put, 4)
MC_ALL(avg, 16) MC_ALL(avg, 8) MC_ALL(avg, 4)

#define SET(op, idx, w)                                                        \
    do {                                                                       \
        qpel_mc_func *tab = c->op##_h264_qpel_pixels_tab[idx];                 \
        tab[0]  = op##_copy##w;                                                \
        tab[1]  = op##_mc10_##w; tab[2]  = op##_mc20_##w;                      \
        tab[3]  = op##_mc30_##w; tab[4]  = op##_mc01_##w;                      \
        tab[5]  = op##_mc11_##w; tab[6]  = op##_mc21_##w;                      \
        tab[7]  = op##_mc31_##w; tab[8]  = op##_mc02_##w;                      \
        tab[9]  = op##_mc12_##w; tab[10] = op##_mc22_##w;                      \
        tab[11] = op##_mc32_##w; tab[12] = op##_mc03_##w;                      \
        tab[13] = op##_mc13_##w; tab[14] = op##_mc23_##w;                      \
        tab[15] = op##_mc33_##w;                                               \
    } while (0)

av_cold void ff_h264qpel_init_wasm(H264QpelContext *c, int bit_depth)
{
    if (!(av_get_cpu_flags() & AV_CPU_FLAG_SIMD128) || bit_depth > 8)
        return;

    SET(put, 0, 16);
    SET(put, 1, 8);
    SET(put, 2, 4);
    SET(avg, 0, 16);
    SET(avg, 1, 8);
    SET(avg, 2, 4);
}

// VP9's sub-pixel filters. build/libvpx.sh puts this file in place of
// vpx_dsp/arm/vpx_convolve8_neon.c, so the names keep the _neon suffix.
#include <wasm_simd128.h>

#include "./vpx_config.h"
#include "./vpx_dsp_rtcd.h"
#include "vpx_dsp/vpx_filter.h"

#define INLINE_ALL static inline __attribute__((always_inline))

// w is 4 or 8 pixels, widened to 16 bits.
INLINE_ALL v128_t load(const uint8_t *p, int w) {
  return w == 4 ? wasm_u16x8_extend_low_u8x16(wasm_v128_load32_zero(p))
                : wasm_u16x8_load8x8(p);
}

#define TAP(k) wasm_i16x8_mul(s[k], f[k])

// s holds the eight pixels under each output, first tap first. The two centre
// taps are added last and saturate, so that a sum beyond 16 bits still clips to
// 255.
INLINE_ALL v128_t filter_8tap(const v128_t *s, const v128_t *f) {
  v128_t sum = wasm_i16x8_add(wasm_i16x8_add(TAP(0), TAP(1)),
                              wasm_i16x8_add(TAP(2), TAP(5)));
  sum = wasm_i16x8_add(sum, wasm_i16x8_add(TAP(6), TAP(7)));
  sum = wasm_i16x8_add_sat(sum, TAP(3));
  sum = wasm_i16x8_add_sat(sum, TAP(4));
  return wasm_i16x8_shr(wasm_i16x8_add_sat(sum, wasm_i16x8_const_splat(64)), 7);
}

// 4-tap and bilinear filter values are even. f holds half of each, which keeps
// the whole sum within 16 bits.
INLINE_ALL v128_t filter_4tap(const v128_t *s, const v128_t *f) {
  const v128_t sum = wasm_i16x8_add(wasm_i16x8_add(TAP(2), TAP(3)),
                                    wasm_i16x8_add(TAP(4), TAP(5)));
  return wasm_i16x8_shr(wasm_i16x8_add(sum, wasm_i16x8_const_splat(32)), 6);
}

INLINE_ALL v128_t filter(const v128_t *s, const v128_t *f, int taps) {
  return taps == 8 ? filter_8tap(s, f) : filter_4tap(s, f);
}

INLINE_ALL void store(uint8_t *dst, v128_t v, int w, int avg) {
  v = wasm_u8x16_narrow_i16x8(v, v);
  if (w == 4) {
    if (avg) v = wasm_u8x16_avgr(v, wasm_v128_load32_zero(dst));
    wasm_v128_store32_lane(dst, v, 0);
  } else {
    if (avg) v = wasm_u8x16_avgr(v, wasm_v128_load64_zero(dst));
    wasm_v128_store64_lane(dst, v, 0);
  }
}

// src points at the first of the eight taps' pixels, of which a 4-tap filter
// reads only the middle four.
INLINE_ALL void horiz(const uint8_t *src, ptrdiff_t src_stride, uint8_t *dst,
                      ptrdiff_t dst_stride, const v128_t *f, int w, int h,
                      int n, int taps, int avg) {
  do {
    for (int x = 0; x < w; x += n) {
      v128_t s[8];
      for (int k = 4 - taps / 2; k < 4 + taps / 2; ++k) {
        s[k] = load(src + x + k, n);
      }
      store(dst + x, filter(s, f, taps), n, avg);
    }
    src += src_stride;
    dst += dst_stride;
  } while (--h > 0);
}

// Filters a column of n pixels at a time, so that each row is loaded once.
INLINE_ALL void vert(const uint8_t *src, ptrdiff_t src_stride, uint8_t *dst,
                     ptrdiff_t dst_stride, const v128_t *f, int w, int h, int n,
                     int taps, int avg) {
  const int first = 4 - taps / 2;
  for (int x = 0; x < w; x += n) {
    const uint8_t *row = src + x + first * src_stride;
    uint8_t *out = dst + x;
    v128_t s[8];
    v128_t *const t = s + first;
    for (int k = 0; k < taps - 1; ++k, row += src_stride) t[k] = load(row, n);
    for (int y = 0; y < h; ++y, row += src_stride, out += dst_stride) {
      t[taps - 1] = load(row, n);
      store(out, filter(s, f, taps), n, avg);
      // Written out, because the compiler turns a loop into a call to memmove,
      // which is several times slower.
#define SHIFT(k) \
  if ((k) < taps - 1) t[k] = t[(k) + 1]
      SHIFT(0);
      SHIFT(1);
      SHIFT(2);
      SHIFT(3);
      SHIFT(4);
      SHIFT(5);
      SHIFT(6);
#undef SHIFT
    }
  }
}

// Each call below has constant n, taps and avg, so each gets its own loop.
#define RUN(pass, avg)                                                     \
  do {                                                                     \
    if (vpx_get_filter_taps(kernel) <= 4) {                                \
      for (int k = 2; k < 6; ++k) f[k] = wasm_i16x8_splat(kernel[k] >> 1); \
      if (w == 4) {                                                        \
        pass(src, src_stride, dst, dst_stride, f, w, h, 4, 4, avg);        \
      } else {                                                             \
        pass(src, src_stride, dst, dst_stride, f, w, h, 8, 4, avg);        \
      }                                                                    \
    } else {                                                               \
      for (int k = 0; k < 8; ++k) f[k] = wasm_i16x8_splat(kernel[k]);      \
      if (w == 4) {                                                        \
        pass(src, src_stride, dst, dst_stride, f, w, h, 4, 8, avg);        \
      } else {                                                             \
        pass(src, src_stride, dst, dst_stride, f, w, h, 8, 8, avg);        \
      }                                                                    \
    }                                                                      \
  } while (0)

#define CONVOLVE(name, pass, phase, step, avg)                           \
  void name(const uint8_t *src, ptrdiff_t src_stride, uint8_t *dst,      \
            ptrdiff_t dst_stride, const InterpKernel *filter, int x0_q4, \
            int x_step_q4, int y0_q4, int y_step_q4, int w, int h) {     \
    const int16_t *const kernel = filter[phase];                         \
    v128_t f[8];                                                         \
    (void)x0_q4;                                                         \
    (void)x_step_q4;                                                     \
    (void)y0_q4;                                                         \
    (void)y_step_q4;                                                     \
    src -= 3 * (step);                                                   \
    RUN(pass, avg);                                                      \
  }

CONVOLVE(vpx_convolve8_horiz_neon, horiz, x0_q4, 1, 0)
CONVOLVE(vpx_convolve8_avg_horiz_neon, horiz, x0_q4, 1, 1)
CONVOLVE(vpx_convolve8_vert_neon, vert, y0_q4, src_stride, 0)
CONVOLVE(vpx_convolve8_avg_vert_neon, vert, y0_q4, src_stride, 1)

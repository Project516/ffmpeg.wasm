// VP9's 8x8 forward DCT. build/libvpx.sh puts this file in place of
// vpx_dsp/arm/fdct8x8_neon.c, so the name keeps the _neon suffix.
#include <wasm_simd128.h>

#include "./vpx_config.h"
#include "./vpx_dsp_rtcd.h"
#include "vpx_dsp/txfm_common.h"

#if CONFIG_VP9_HIGHBITDEPTH
#error "This kernel writes 16-bit coefficients."
#endif

#define ADD wasm_i16x8_add
#define SUB wasm_i16x8_sub

// Two vectors interleaved, so that one dot product multiplies a by one constant
// and b by another.
typedef struct {
  v128_t lo, hi;
} Pair;

static inline Pair pair(v128_t a, v128_t b) {
  const Pair p = { wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11),
                   wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15) };
  return p;
}

// (a * ca + b * cb) rounded and shifted down by the DCT's precision.
static inline v128_t rotate(Pair p, int ca, int cb) {
  const v128_t c = wasm_i16x8_make(ca, cb, ca, cb, ca, cb, ca, cb);
  const v128_t half = wasm_i32x4_const_splat(DCT_CONST_ROUNDING);
  const v128_t lo = wasm_i32x4_add(wasm_i32x4_dot_i16x8(p.lo, c), half);
  const v128_t hi = wasm_i32x4_add(wasm_i32x4_dot_i16x8(p.hi, c), half);
  return wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(lo, DCT_CONST_BITS),
                                 wasm_i32x4_shr(hi, DCT_CONST_BITS));
}

// One pass over the eight columns held in the lanes of v.
static inline void fdct8(v128_t *v) {
  const v128_t s0 = ADD(v[0], v[7]), s1 = ADD(v[1], v[6]);
  const v128_t s2 = ADD(v[2], v[5]), s3 = ADD(v[3], v[4]);
  const v128_t s4 = SUB(v[3], v[4]), s5 = SUB(v[2], v[5]);
  const v128_t s6 = SUB(v[1], v[6]), s7 = SUB(v[0], v[7]);

  const Pair a = pair(ADD(s0, s3), ADD(s1, s2));
  const Pair b = pair(SUB(s1, s2), SUB(s0, s3));
  v[0] = rotate(a, cospi_16_64, cospi_16_64);
  v[4] = rotate(a, cospi_16_64, -cospi_16_64);
  v[2] = rotate(b, cospi_24_64, cospi_8_64);
  v[6] = rotate(b, -cospi_8_64, cospi_24_64);

  const Pair m = pair(s6, s5);
  const v128_t t2 = rotate(m, cospi_16_64, -cospi_16_64);
  const v128_t t3 = rotate(m, cospi_16_64, cospi_16_64);

  const Pair c = pair(ADD(s4, t2), ADD(s7, t3));
  const Pair d = pair(SUB(s4, t2), SUB(s7, t3));
  v[1] = rotate(c, cospi_28_64, cospi_4_64);
  v[7] = rotate(c, -cospi_4_64, cospi_28_64);
  v[5] = rotate(d, cospi_12_64, cospi_20_64);
  v[3] = rotate(d, -cospi_20_64, cospi_12_64);
}

static inline void transpose(v128_t *v) {
  v128_t a[8], b[8];
  for (int i = 0; i < 4; ++i) {
    const Pair p = pair(v[2 * i], v[2 * i + 1]);
    a[2 * i] = p.lo;
    a[2 * i + 1] = p.hi;
  }
  for (int i = 0; i < 2; ++i) {
    for (int j = 0; j < 2; ++j) {
      b[4 * i + 2 * j] =
          wasm_i32x4_shuffle(a[4 * i + j], a[4 * i + j + 2], 0, 4, 1, 5);
      b[4 * i + 2 * j + 1] =
          wasm_i32x4_shuffle(a[4 * i + j], a[4 * i + j + 2], 2, 6, 3, 7);
    }
  }
  for (int i = 0; i < 4; ++i) {
    v[2 * i] = wasm_i64x2_shuffle(b[i], b[i + 4], 0, 2);
    v[2 * i + 1] = wasm_i64x2_shuffle(b[i], b[i + 4], 1, 3);
  }
}

void vpx_fdct8x8_neon(const int16_t *input, tran_low_t *output, int stride) {
  v128_t v[8];
  for (int i = 0; i < 8; ++i) {
    v[i] = wasm_i16x8_shl(wasm_v128_load(input + i * stride), 2);
  }
  fdct8(v);
  transpose(v);
  fdct8(v);
  transpose(v);
  for (int i = 0; i < 8; ++i) {
    // Halve, rounding towards zero.
    const v128_t half = SUB(v[i], wasm_i16x8_shr(v[i], 15));
    wasm_v128_store(output + 8 * i, wasm_i16x8_shr(half, 1));
  }
}

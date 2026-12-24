// VP9's quantizers. build/libvpx.sh puts this file in place of
// vpx_dsp/arm/quantize_neon.c, so the names keep the _neon suffix.
#include <wasm_simd128.h>

#include "./vpx_config.h"
#include "./vpx_dsp_rtcd.h"
#include "vp9/common/vp9_scan.h"
#include "vp9/encoder/vp9_block.h"

#if CONFIG_VP9_HIGHBITDEPTH
#error "These kernels take 16-bit coefficients."
#endif

// (a * b) >> shift, for a shift of 15 or 16. WebAssembly has no high-half
// multiply.
static inline v128_t mul_shift(v128_t a, v128_t b, int shift) {
  const v128_t lo = wasm_i32x4_extmul_low_i16x8(a, b);
  const v128_t hi = wasm_i32x4_extmul_high_i16x8(a, b);
  if (shift == 16) return wasm_i16x8_shuffle(lo, hi, 1, 3, 5, 7, 9, 11, 13, 15);
  return wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(lo, shift),
                                 wasm_i32x4_shr(hi, shift));
}

// (a * b) / 2 rounded towards zero, keeping the low 16 bits.
static inline v128_t mul_halve(v128_t a, v128_t b) {
  v128_t lo = wasm_i32x4_extmul_low_i16x8(a, b);
  v128_t hi = wasm_i32x4_extmul_high_i16x8(a, b);
  lo = wasm_i32x4_shr(wasm_i32x4_add(lo, wasm_u32x4_shr(lo, 31)), 1);
  hi = wasm_i32x4_shr(wasm_i32x4_add(hi, wasm_u32x4_shr(hi, 31)), 1);
  return wasm_i16x8_shuffle(lo, hi, 0, 2, 4, 6, 8, 10, 12, 14);
}

// The DC values are in the first lane and the AC values in the others.
static inline v128_t ac(v128_t v) {
  return wasm_i16x8_shuffle(v, v, 1, 1, 1, 1, 1, 1, 1, 1);
}

static inline __attribute__((always_inline)) void quantize(
    const tran_low_t *coeff_ptr, int n_coeffs,
    const struct macroblock_plane *const mb_plane, tran_low_t *qcoeff_ptr,
    tran_low_t *dqcoeff_ptr, const int16_t *dequant_ptr, uint16_t *eob_ptr,
    const int16_t *iscan, const int is_32x32) {
  v128_t zbin = wasm_v128_load(mb_plane->zbin);
  v128_t round = wasm_v128_load(mb_plane->round);
  v128_t quant = wasm_v128_load(mb_plane->quant);
  v128_t quant_shift = wasm_v128_load(mb_plane->quant_shift);
  v128_t dequant = wasm_v128_load(dequant_ptr);
  v128_t eob = wasm_i16x8_const_splat(0);

  if (is_32x32) {
    const v128_t one = wasm_i16x8_const_splat(1);
    zbin = wasm_i16x8_shr(wasm_i16x8_add(zbin, one), 1);
    round = wasm_i16x8_shr(wasm_i16x8_add(round, one), 1);
  }

  for (int i = 0; i < n_coeffs; i += 8) {
    const v128_t coeff = wasm_v128_load(coeff_ptr + i);
    const v128_t abs = wasm_i16x8_abs(coeff);
    const v128_t outside = wasm_i16x8_ge(abs, zbin);
    v128_t q = wasm_i16x8_const_splat(0);
    v128_t dq = q;

    // Most groups of coefficients are all too small to keep.
    if (wasm_v128_any_true(outside)) {
      const v128_t sign = wasm_i16x8_shr(coeff, 15);
      const v128_t rounded = wasm_i16x8_add_sat(abs, round);
      q = wasm_i16x8_add(mul_shift(rounded, quant, 16), rounded);
      q = mul_shift(q, quant_shift, is_32x32 ? 15 : 16);
      q = wasm_i16x8_sub(wasm_v128_xor(q, sign), sign);
      q = wasm_v128_and(q, outside);
      dq = is_32x32 ? mul_halve(q, dequant) : wasm_i16x8_mul(q, dequant);
      eob = wasm_i16x8_max(
          eob, wasm_v128_and(wasm_i16x8_ne(q, wasm_i16x8_const_splat(0)),
                             wasm_v128_load(iscan + i)));
    }
    wasm_v128_store(qcoeff_ptr + i, q);
    wasm_v128_store(dqcoeff_ptr + i, dq);

    if (i == 0) {
      zbin = ac(zbin);
      round = ac(round);
      quant = ac(quant);
      quant_shift = ac(quant_shift);
      dequant = ac(dequant);
    }
  }

  eob = wasm_i16x8_max(eob, wasm_i16x8_shuffle(eob, eob, 4, 5, 6, 7, 0, 0, 0, 0));
  eob = wasm_i16x8_max(eob, wasm_i16x8_shuffle(eob, eob, 2, 3, 0, 0, 0, 0, 0, 0));
  eob = wasm_i16x8_max(eob, wasm_i16x8_shuffle(eob, eob, 1, 0, 0, 0, 0, 0, 0, 0));
  *eob_ptr = wasm_u16x8_extract_lane(eob, 0);
}

void vpx_quantize_b_neon(const tran_low_t *coeff_ptr, intptr_t n_coeffs,
                         const struct macroblock_plane *const mb_plane,
                         tran_low_t *qcoeff_ptr, tran_low_t *dqcoeff_ptr,
                         const int16_t *dequant_ptr, uint16_t *eob_ptr,
                         const struct ScanOrder *const scan_order) {
  quantize(coeff_ptr, n_coeffs, mb_plane, qcoeff_ptr, dqcoeff_ptr, dequant_ptr,
           eob_ptr, scan_order->iscan, 0);
}

void vpx_quantize_b_32x32_neon(const tran_low_t *coeff_ptr,
                               const struct macroblock_plane *mb_plane,
                               tran_low_t *qcoeff_ptr, tran_low_t *dqcoeff_ptr,
                               const int16_t *dequant_ptr, uint16_t *eob_ptr,
                               const struct ScanOrder *const scan_order) {
  quantize(coeff_ptr, 32 * 32, mb_plane, qcoeff_ptr, dqcoeff_ptr, dequant_ptr,
           eob_ptr, scan_order->iscan, 1);
}

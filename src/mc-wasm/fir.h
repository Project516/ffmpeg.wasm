/*
 * The separable filter of VP8 and VP9 motion compensation: 2, 4, 6 or 8 taps
 * along a row or a column, rounded, shifted and clipped to 8 bits.
 *
 * The two middle taps are never negative in either codec, and the others are
 * small enough for their sum to fit 16 bits. So adding the middle ones last,
 * with saturation, only saturates where the result clips to 255 anyway.
 */
#ifndef AVCODEC_WASM_MC_FIR_H
#define AVCODEC_WASM_MC_FIR_H

#include "load.h"

/*
 * One vector of output from the low or high half of the taps' pixels. Two taps
 * are both weights of at most 16, so they multiply bytes directly.
 */
static av_always_inline v128_t fir_sum(const v128_t *px, const v128_t *f,
                                       const int ntaps, const int shift,
                                       const int high)
{
    const int mid = ntaps / 2 - 1;
    v128_t sum = wasm_i16x8_splat(1 << (shift - 1));

#define TERM(k) (ntaps == 2                                                    \
    ? (high ? wasm_u16x8_extmul_high_u8x16(px[k], f[k])                        \
            : wasm_u16x8_extmul_low_u8x16(px[k], f[k]))                        \
    : wasm_i16x8_mul(high ? wasm_u16x8_extend_high_u8x16(px[k])                \
                          : wasm_u16x8_extend_low_u8x16(px[k]), f[k]))
    for (int k = 0; k < ntaps; k++)
        if (k != mid && k != mid + 1)
            sum = wasm_i16x8_add(sum, TERM(k));
    sum = wasm_i16x8_add_sat(sum, TERM(mid));
    sum = wasm_i16x8_add_sat(sum, TERM(mid + 1));
#undef TERM
    return wasm_i16x8_shr(sum, shift);
}

/* src is the first tap's pixel and step the distance to the next one. */
static av_always_inline void fir_kernel(uint8_t *dst, ptrdiff_t ds,
                                        const uint8_t *src, ptrdiff_t ss,
                                        ptrdiff_t step, int w, int h,
                                        const int16_t *taps, const int ntaps,
                                        const int shift, int avg)
{
    v128_t f[8];

    for (int k = 0; k < ntaps; k++)
        f[k] = ntaps == 2 ? wasm_i8x16_splat(taps[k])
                          : wasm_i16x8_splat(taps[k]);

#define ROWS(width)                                                            \
    for (int y = 0; y < h; y++, dst += ds, src += ss) {                        \
        for (int x = 0; x < w; x += width) {                                   \
            v128_t px[8], lo, hi;                                              \
            for (int k = 0; k < ntaps; k++)                                    \
                px[k] = load_n(src + x + k * step, width);                     \
            lo = hi = fir_sum(px, f, ntaps, shift, 0);                         \
            if (width == 16)                                                   \
                hi = fir_sum(px, f, ntaps, shift, 1);                          \
            emit_n(dst + x, wasm_u8x16_narrow_i16x8(lo, hi), width, avg);      \
        }                                                                      \
    }

    if (w >= 16) {
        ROWS(16)
    } else if (w == 8) {
        ROWS(8)
    } else {
        ROWS(4)
    }
#undef ROWS
}

#define FIR(ntaps, shift)                                                      \
static av_noinline void fir##ntaps(uint8_t *dst, ptrdiff_t ds,                 \
                                   const uint8_t *src, ptrdiff_t ss,           \
                                   ptrdiff_t step, int w, int h,               \
                                   const int16_t *taps, int avg)               \
{                                                                              \
    fir_kernel(dst, ds, src - (ntaps / 2 - 1) * step, ss, step, w, h, taps,    \
               ntaps, shift, avg);                                             \
}

/* Whole-pixel motion, averaged with dst if avg. */
static av_always_inline void fpel(uint8_t *dst, ptrdiff_t ds,
                                  const uint8_t *src, ptrdiff_t ss,
                                  int w, int h, int avg)
{
    for (int y = 0; y < h; y++, dst += ds, src += ss) {
        if (w < 16)
            emit_n(dst, load_n(src, w), w, avg);
        else
            for (int x = 0; x < w; x += 16)
                emit_n(dst + x, load_n(src + x, 16), 16, avg);
    }
}

#endif

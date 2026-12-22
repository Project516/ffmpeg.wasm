/* WebAssembly SIMD for the two loops of dav1d's 8-bit Wiener filter, included
 * by src/looprestoration_tmpl.c. Each does whole groups of eight pixels,
 * returns how many it did and leaves the rest to the C loop. They are called
 * from inside the C functions, so they check the CPU flag themselves.
 *
 * Follows dav1d's C code, Copyright 2018 VideoLAN and dav1d authors,
 * BSD-2-Clause. */

#include <wasm_simd128.h>

#include "src/cpu.h"

/* sum += a * k[0] + b * k[1], in two int32 halves. */
static ALWAYS_INLINE void add_pair(v128_t sum[2], const v128_t a,
                                   const v128_t b, const v128_t k)
{
    sum[0] = wasm_i32x4_add(sum[0], wasm_i32x4_dot_i16x8(
        wasm_i16x8_shuffle(a, b, 0, 8, 1, 9, 2, 10, 3, 11), k));
    sum[1] = wasm_i32x4_add(sum[1], wasm_i32x4_dot_i16x8(
        wasm_i16x8_shuffle(a, b, 4, 12, 5, 13, 6, 14, 7, 15), k));
}

static ALWAYS_INLINE v128_t taps(const int a, const int b) {
    return wasm_i16x8_make(a, b, a, b, a, b, a, b);
}

/* AV1's Wiener taps are symmetric (tap i equals tap 6 - i), so both passes
 * add the two inputs that share a tap before multiplying. */

/* The horizontal pass for pixels whose seven taps all lie in the row. */
static ALWAYS_INLINE int
wiener_h_wasm(uint16_t *const dst, const uint8_t *const src,
              const int16_t fh[8], const int n)
{
    const v128_t k01 = taps(fh[0], fh[1]), k23 = taps(fh[2], fh[3] + 128);
    const v128_t max = wasm_i16x8_splat((1 << 13) - 1);
    const v128_t zero = wasm_i16x8_splat(0);
    int x = 0;
    if (!(dav1d_get_cpu_flags() & DAV1D_WASM_CPU_FLAG_SIMD128))
        return x;
    for (; x + 8 <= n; x += 8) {
        v128_t px[7];
        for (int i = 0; i < 7; i++)
            px[i] = wasm_u16x8_load8x8(src + x + i - 3);
        v128_t sum[2];
        sum[0] = sum[1] = wasm_i32x4_splat((1 << 14) + 4);
        add_pair(sum, wasm_i16x8_add(px[0], px[6]),
                 wasm_i16x8_add(px[1], px[5]), k01);
        add_pair(sum, wasm_i16x8_add(px[2], px[4]), px[3], k23);
        v128_t v = wasm_i16x8_narrow_i32x4(wasm_i32x4_shr(sum[0], 3),
                                           wasm_i32x4_shr(sum[1], 3));
        v = wasm_i16x8_min(wasm_i16x8_max(v, zero), max);
        wasm_v128_store(dst + x, v);
    }
    return x;
}

/* The vertical pass over six filtered rows and `last`. */
static ALWAYS_INLINE int
wiener_v_wasm(uint8_t *const dst, uint16_t *const *const rows,
              const uint16_t *const last, const int16_t fv[8], const int n)
{
    const v128_t k01 = taps(fv[0], fv[1]), k23 = taps(fv[2], fv[3]);
    int x = 0;
    if (!(dav1d_get_cpu_flags() & DAV1D_WASM_CPU_FLAG_SIMD128))
        return x;
    for (; x + 8 <= n; x += 8) {
        v128_t sum[2];
        sum[0] = sum[1] = wasm_i32x4_splat((1 << 10) - (1 << 18));
        /* the rows hold at most 13 bits, so a pair fits int16 */
        add_pair(sum,
                 wasm_i16x8_add(wasm_v128_load(rows[0] + x),
                                wasm_v128_load(last + x)),
                 wasm_i16x8_add(wasm_v128_load(rows[1] + x),
                                wasm_v128_load(rows[5] + x)), k01);
        add_pair(sum,
                 wasm_i16x8_add(wasm_v128_load(rows[2] + x),
                                wasm_v128_load(rows[4] + x)),
                 wasm_v128_load(rows[3] + x), k23);
        const v128_t v = wasm_i16x8_narrow_i32x4(
            wasm_i32x4_shr(sum[0], 11), wasm_i32x4_shr(sum[1], 11));
        wasm_v128_store64_lane(dst + x, wasm_u8x16_narrow_i16x8(v, v), 0);
    }
    return x;
}

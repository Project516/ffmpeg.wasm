/*
 * Loads, stores and row helpers shared by the motion compensation kernels.
 * A width of 4, 8 or 16 pixels is a constant at every call, so the branches
 * compile away. Nothing reads or writes past that width.
 */
#ifndef AVCODEC_WASM_MC_LOAD_H
#define AVCODEC_WASM_MC_LOAD_H

#include <stddef.h>
#include <stdint.h>
#include <wasm_simd128.h>

#include "libavutil/attributes.h"

static av_always_inline v128_t load_n(const uint8_t *p, int w)
{
    if (w == 16)
        return wasm_v128_load(p);
    if (w == 8)
        return wasm_v128_load64_zero(p);
    if (w == 4)
        return wasm_v128_load32_zero(p);
    return wasm_v128_load16_lane(p, wasm_i64x2_const(0, 0), 0);
}

static av_always_inline void store_n(uint8_t *p, v128_t v, int w)
{
    if (w == 16)
        wasm_v128_store(p, v);
    else if (w == 8)
        wasm_v128_store64_lane(p, v, 0);
    else if (w == 4)
        wasm_v128_store32_lane(p, v, 0);
    else
        wasm_v128_store16_lane(p, v, 0);
}

/* Store, or average with what is there, rounding up as the C code does. */
static av_always_inline void emit_n(uint8_t *dst, v128_t v, int w, int avg)
{
    if (avg)
        v = wasm_u8x16_avgr(v, load_n(dst, w));
    store_n(dst, v, w);
}

#endif

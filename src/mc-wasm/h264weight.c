/*
 * H.264 8-bit weighted prediction in WebAssembly SIMD. MSA shifts by a vector,
 * which src/msa/msa.h can only do lane by lane once the compiler loses sight of
 * the lanes being equal.
 */
#include "libavutil/cpu.h"
#include "libavcodec/h264dsp.h"
#include "load.h"
#include "mc.h"

/*
 * pixel * weight fits 16 bits. Adding the offset can saturate only upward or
 * downward past what the shift by at most 7 would clip to 255 or 0.
 */
static av_always_inline void weight_pixels(uint8_t *block, ptrdiff_t stride,
                                           int height, int log2_denom,
                                           int weight, int offset, int w)
{
    offset = (unsigned)offset << log2_denom;
    if (log2_denom)
        offset += 1 << (log2_denom - 1);

    const v128_t mul = wasm_i16x8_splat(weight), add = wasm_i16x8_splat(offset);

    for (int y = 0; y < height; y++, block += stride) {
        v128_t p = load_n(block, w), lo, hi;
        lo = wasm_i16x8_mul(wasm_u16x8_extend_low_u8x16(p), mul);
        lo = wasm_i16x8_shr(wasm_i16x8_add_sat(lo, add), log2_denom);
        hi = lo;
        if (w == 16) {
            hi = wasm_i16x8_mul(wasm_u16x8_extend_high_u8x16(p), mul);
            hi = wasm_i16x8_shr(wasm_i16x8_add_sat(hi, add), log2_denom);
        }
        store_n(block, wasm_u8x16_narrow_i16x8(lo, hi), w);
    }
}

/* Two products and the offset need 32 bits for any weights. */
static av_always_inline v128_t blend(v128_t pairs, v128_t weights,
                                     v128_t offset, int shift)
{
    v128_t sum = wasm_i32x4_dot_i16x8(pairs, weights);
    return wasm_i32x4_shr(wasm_i32x4_add(sum, offset), shift);
}

/* Eight pixels from (src, dst) byte pairs. */
static av_always_inline v128_t blend8(v128_t pairs, v128_t weights,
                                      v128_t offset, int shift)
{
    return wasm_i16x8_narrow_i32x4(
        blend(wasm_u16x8_extend_low_u8x16(pairs), weights, offset, shift),
        blend(wasm_u16x8_extend_high_u8x16(pairs), weights, offset, shift));
}

static av_always_inline void biweight_pixels(uint8_t *dst, const uint8_t *src,
                                             ptrdiff_t stride, int height,
                                             int log2_denom, int weightd,
                                             int weights, int offset, int w)
{
    offset = (unsigned)((offset + 1) | 1) << log2_denom;

    const v128_t mul = wasm_i32x4_splat((uint16_t)weights |
                                        ((uint32_t)weightd << 16));
    const v128_t add = wasm_i32x4_splat(offset);
    const int shift = log2_denom + 1;

    for (int y = 0; y < height; y++, dst += stride, src += stride) {
        v128_t s = load_n(src, w), d = load_n(dst, w), lo, hi;
        lo = blend8(wasm_i8x16_shuffle(s, d, 0, 16, 1, 17, 2, 18, 3, 19,
                                       4, 20, 5, 21, 6, 22, 7, 23),
                    mul, add, shift);
        hi = lo;
        if (w == 16)
            hi = blend8(wasm_i8x16_shuffle(s, d, 8, 24, 9, 25, 10, 26, 11, 27,
                                           12, 28, 13, 29, 14, 30, 15, 31),
                        mul, add, shift);
        store_n(dst, wasm_u8x16_narrow_i16x8(lo, hi), w);
    }
}

#define WEIGHT(w)                                                              \
static void weight##w(uint8_t *block, ptrdiff_t stride, int height,            \
                      int log2_denom, int weight, int offset)                  \
{                                                                              \
    weight_pixels(block, stride, height, log2_denom, weight, offset, w);       \
}                                                                              \
static void biweight##w(uint8_t *dst, uint8_t *src, ptrdiff_t stride,          \
                        int height, int log2_denom, int weightd, int weights,  \
                        int offset)                                            \
{                                                                              \
    biweight_pixels(dst, src, stride, height, log2_denom, weightd, weights,    \
                    offset, w);                                                \
}

WEIGHT(16) WEIGHT(8) WEIGHT(4)

av_cold void ff_h264dsp_init_wasm(H264DSPContext *c, int bit_depth)
{
    if (!(av_get_cpu_flags() & AV_CPU_FLAG_SIMD128) || bit_depth > 8)
        return;

    c->weight_pixels_tab[0] = weight16;
    c->weight_pixels_tab[1] = weight8;
    c->weight_pixels_tab[2] = weight4;
    c->biweight_pixels_tab[0] = biweight16;
    c->biweight_pixels_tab[1] = biweight8;
    c->biweight_pixels_tab[2] = biweight4;
}

/*
 * H.264 8-bit chroma motion compensation in WebAssembly SIMD. The weights sum
 * to 64, so a sum fits in 16 unsigned bits.
 */
#include "libavutil/cpu.h"
#include "libavcodec/h264chroma.h"
#include "load.h"
#include "mc.h"

static av_always_inline v128_t mul(const uint8_t *p, v128_t weight, int w)
{
    return wasm_u16x8_extmul_low_u8x16(load_n(p, w), weight);
}

static av_always_inline v128_t scale(v128_t sum)
{
    sum = wasm_u16x8_shr(wasm_i16x8_add(sum, wasm_i16x8_const_splat(32)), 6);
    return wasm_u8x16_narrow_i16x8(sum, sum);
}

static av_always_inline void chroma(uint8_t *dst, const uint8_t *src,
                                    ptrdiff_t stride, int h, int x, int y,
                                    int w, int avg)
{
    const v128_t a = wasm_i8x16_splat((8 - x) * (8 - y));

    /* As the C code, never read a column or row whose weight is zero. */
    if (x && y) {
        const v128_t b = wasm_i8x16_splat(x * (8 - y));
        const v128_t c = wasm_i8x16_splat((8 - x) * y);
        const v128_t d = wasm_i8x16_splat(x * y);
        for (int i = 0; i < h; i++, dst += stride, src += stride) {
            v128_t sum = wasm_i16x8_add(mul(src, a, w), mul(src + 1, b, w));
            sum = wasm_i16x8_add(sum, mul(src + stride, c, w));
            sum = wasm_i16x8_add(sum, mul(src + stride + 1, d, w));
            emit_n(dst, scale(sum), w, avg);
        }
    } else if (x || y) {
        const v128_t e = wasm_i8x16_splat(8 * (x + y));
        const ptrdiff_t step = y ? stride : 1;
        for (int i = 0; i < h; i++, dst += stride, src += stride)
            emit_n(dst, scale(wasm_i16x8_add(mul(src, a, w),
                                             mul(src + step, e, w))), w, avg);
    } else {
        for (int i = 0; i < h; i++, dst += stride, src += stride)
            emit_n(dst, load_n(src, w), w, avg);
    }
}

#define CHROMA(op, avg, w)                                                     \
static void op##_chroma##w(uint8_t *dst, const uint8_t *src, ptrdiff_t stride, \
                           int h, int x, int y)                                \
{                                                                              \
    chroma(dst, src, stride, h, x, y, w, avg);                                 \
}

CHROMA(put, 0, 8) CHROMA(put, 0, 4) CHROMA(put, 0, 2)
CHROMA(avg, 1, 8) CHROMA(avg, 1, 4) CHROMA(avg, 1, 2)

av_cold void ff_h264chroma_init_wasm(H264ChromaContext *c, int bit_depth)
{
    if (!(av_get_cpu_flags() & AV_CPU_FLAG_SIMD128) || bit_depth > 8)
        return;

    c->put_h264_chroma_pixels_tab[0] = put_chroma8;
    c->put_h264_chroma_pixels_tab[1] = put_chroma4;
    c->put_h264_chroma_pixels_tab[2] = put_chroma2;
    c->avg_h264_chroma_pixels_tab[0] = avg_chroma8;
    c->avg_h264_chroma_pixels_tab[1] = avg_chroma4;
    c->avg_h264_chroma_pixels_tab[2] = avg_chroma2;
}

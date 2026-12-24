/* VP8 motion compensation in WebAssembly SIMD. */
#include "libavutil/cpu.h"
#include "libavcodec/vp8dsp.h"
#include "fir.h"
#include "mc.h"

FIR(2, 3)
FIR(4, 7)
FIR(6, 7)

/* subpel_filters of vp8dsp.c with the signs applied. */
static const int16_t sixtap[7][6] = {
    { 0,  -6, 123,  12,  -1, 0 },
    { 2, -11, 108,  36,  -8, 1 },
    { 0,  -9,  93,  50,  -6, 0 },
    { 3, -16,  77,  77, -16, 3 },
    { 0,  -6,  50,  93,  -9, 0 },
    { 1,  -8,  36, 108, -11, 2 },
    { 0,  -1,  12, 123,  -6, 0 },
};

/* A four-tap position skips the outer, zero taps and so never reads them. */
static av_always_inline void epel_pass(uint8_t *dst, ptrdiff_t ds,
                                       const uint8_t *src, ptrdiff_t ss,
                                       ptrdiff_t step, int w, int h,
                                       int pos, int ntaps)
{
    if (ntaps == 4)
        fir4(dst, ds, src, ss, step, w, h, sixtap[pos - 1] + 1, 0);
    else
        fir6(dst, ds, src, ss, step, w, h, sixtap[pos - 1], 0);
}

static av_always_inline void epel(uint8_t *dst, ptrdiff_t ds,
                                  const uint8_t *src, ptrdiff_t ss,
                                  int w, int h, int mx, int my,
                                  int htaps, int vtaps)
{
    if (htaps && vtaps) {
        uint8_t tmp[(16 + 5) * 16];
        const int above = vtaps / 2 - 1;
        epel_pass(tmp, 16, src - above * ss, ss, 1, w, h + vtaps - 1, mx, htaps);
        epel_pass(dst, ds, tmp + above * 16, 16, 16, w, h, my, vtaps);
    } else if (htaps) {
        epel_pass(dst, ds, src, ss, 1, w, h, mx, htaps);
    } else {
        epel_pass(dst, ds, src, ss, ss, w, h, my, vtaps);
    }
}

static av_always_inline void bilin(uint8_t *dst, ptrdiff_t ds,
                                   const uint8_t *src, ptrdiff_t ss,
                                   int w, int h, int mx, int my,
                                   int hor, int ver)
{
    const int16_t hf[2] = { 8 - mx, mx }, vf[2] = { 8 - my, my };

    if (hor && ver) {
        uint8_t tmp[(16 + 1) * 16];
        fir2(tmp, 16, src, ss, 1, w, h + 1, hf, 0);
        fir2(dst, ds, tmp, 16, 16, w, h, vf, 0);
    } else if (hor) {
        fir2(dst, ds, src, ss, 1, w, h, hf, 0);
    } else {
        fir2(dst, ds, src, ss, ss, w, h, vf, 0);
    }
}

#define MC(name, ...)                                                          \
static void name(uint8_t *dst, ptrdiff_t ds, const uint8_t *src,               \
                 ptrdiff_t ss, int h, int mx, int my)                         \
{                                                                              \
    __VA_ARGS__;                                                               \
}

#define SIZE(w)                                                                \
MC(h4_##w,    epel(dst, ds, src, ss, w, h, mx, my, 4, 0))                      \
MC(h6_##w,    epel(dst, ds, src, ss, w, h, mx, my, 6, 0))                      \
MC(v4_##w,    epel(dst, ds, src, ss, w, h, mx, my, 0, 4))                      \
MC(v6_##w,    epel(dst, ds, src, ss, w, h, mx, my, 0, 6))                      \
MC(h4v4_##w,  epel(dst, ds, src, ss, w, h, mx, my, 4, 4))                      \
MC(h6v4_##w,  epel(dst, ds, src, ss, w, h, mx, my, 6, 4))                      \
MC(h4v6_##w,  epel(dst, ds, src, ss, w, h, mx, my, 4, 6))                      \
MC(h6v6_##w,  epel(dst, ds, src, ss, w, h, mx, my, 6, 6))                      \
MC(bilh_##w,  bilin(dst, ds, src, ss, w, h, mx, my, 1, 0))                     \
MC(bilv_##w,  bilin(dst, ds, src, ss, w, h, mx, my, 0, 1))                     \
MC(bilhv_##w, bilin(dst, ds, src, ss, w, h, mx, my, 1, 1))

SIZE(16) SIZE(8) SIZE(4)

/* Tables are indexed by vertical then horizontal: none, 4 taps, 6 taps. */
#define SET(idx, w)                                                            \
    do {                                                                       \
        vp8_mc_func (*e)[3] = c->put_vp8_epel_pixels_tab[idx];                 \
        vp8_mc_func (*b)[3] = c->put_vp8_bilinear_pixels_tab[idx];             \
        e[0][1] = h4_##w;  e[0][2] = h6_##w;                                   \
        e[1][0] = v4_##w;  e[1][1] = h4v4_##w; e[1][2] = h6v4_##w;             \
        e[2][0] = v6_##w;  e[2][1] = h4v6_##w; e[2][2] = h6v6_##w;             \
        b[0][1] = b[0][2] = bilh_##w;                                          \
        b[1][0] = b[2][0] = bilv_##w;                                          \
        b[1][1] = b[1][2] = b[2][1] = b[2][2] = bilhv_##w;                     \
    } while (0)

av_cold void ff_vp8dsp_init_wasm(VP8DSPContext *c)
{
    if (!(av_get_cpu_flags() & AV_CPU_FLAG_SIMD128))
        return;

    SET(0, 16);
    SET(1, 8);
    SET(2, 4);
}

/* VP9 8-bit motion compensation, unscaled, in WebAssembly SIMD. */
#include "libavutil/cpu.h"
#include "libavcodec/vp9dsp.h"
#include "fir.h"
#include "mc.h"

FIR(2, 4)
FIR(8, 7)

/* type is a FilterMode; mx and my are sixteenths of a pixel. */
static av_always_inline void pass(uint8_t *dst, ptrdiff_t ds,
                                  const uint8_t *src, ptrdiff_t ss,
                                  ptrdiff_t step, int w, int h, int pos,
                                  int type, int avg)
{
    if (type == FILTER_BILINEAR) {
        const int16_t taps[2] = { 16 - pos, pos };
        fir2(dst, ds, src, ss, step, w, h, taps, avg);
    } else {
        fir8(dst, ds, src, ss, step, w, h, ff_vp9_subpel_filters[type][pos], avg);
    }
}

static av_always_inline void mc2d(uint8_t *dst, ptrdiff_t ds,
                                  const uint8_t *src, ptrdiff_t ss,
                                  int w, int h, int mx, int my,
                                  int type, int avg)
{
    uint8_t tmp[(64 + 7) * 64];
    const int above = type == FILTER_BILINEAR ? 0 : 3;
    const int extra = type == FILTER_BILINEAR ? 1 : 7;

    pass(tmp, 64, src - above * ss, ss, 1, w, h + extra, mx, type, 0);
    pass(dst, ds, tmp + above * 64, 64, 64, w, h, my, type, avg);
}

#define MC(name, ...)                                                          \
static void name(uint8_t *dst, ptrdiff_t ds, const uint8_t *src,               \
                 ptrdiff_t ss, int h, int mx, int my)                         \
{                                                                              \
    __VA_ARGS__;                                                               \
}

#define SUBPEL(op, avg, w, type, name)                                         \
MC(op##_##name##w##h,  pass(dst, ds, src, ss, 1, w, h, mx, type, avg))         \
MC(op##_##name##w##v,  pass(dst, ds, src, ss, ss, w, h, my, type, avg))        \
MC(op##_##name##w##hv, mc2d(dst, ds, src, ss, w, h, mx, my, type, avg))

#define SIZE(op, avg, w)                                                       \
SUBPEL(op, avg, w, FILTER_8TAP_SMOOTH,  smooth)                                \
SUBPEL(op, avg, w, FILTER_8TAP_REGULAR, regular)                               \
SUBPEL(op, avg, w, FILTER_8TAP_SHARP,   sharp)                                 \
SUBPEL(op, avg, w, FILTER_BILINEAR,     bilin)

#define SIZES(op, avg)                                                         \
    SIZE(op, avg, 64) SIZE(op, avg, 32) SIZE(op, avg, 16)                      \
    SIZE(op, avg, 8)  SIZE(op, avg, 4)

SIZES(put, 0)
SIZES(avg, 1)

/* The C code's whole-pixel put is as fast, so only the average has a kernel. */
#define AVG_FPEL(w) MC(fpel##w, fpel(dst, ds, src, ss, w, h, 1))
AVG_FPEL(64) AVG_FPEL(32) AVG_FPEL(16) AVG_FPEL(8) AVG_FPEL(4)

/* Tables are indexed by size, filter, put or avg, then fractional x and y. */
#define SET1(op, i, avg, w, type, name)                                        \
    c->mc[i][type][avg][1][0] = op##_##name##w##h;                             \
    c->mc[i][type][avg][0][1] = op##_##name##w##v;                             \
    c->mc[i][type][avg][1][1] = op##_##name##w##hv;

#define SET(op, i, avg, w)                                                     \
    SET1(op, i, avg, w, FILTER_8TAP_SMOOTH,  smooth)                           \
    SET1(op, i, avg, w, FILTER_8TAP_REGULAR, regular)                          \
    SET1(op, i, avg, w, FILTER_8TAP_SHARP,   sharp)                            \
    SET1(op, i, avg, w, FILTER_BILINEAR,     bilin)

av_cold void ff_vp9dsp_init_wasm(VP9DSPContext *c, int bpp)
{
    if (!(av_get_cpu_flags() & AV_CPU_FLAG_SIMD128) || bpp != 8)
        return;

    SET(put, 0, 0, 64) SET(put, 1, 0, 32) SET(put, 2, 0, 16)
    SET(put, 3, 0, 8)  SET(put, 4, 0, 4)
    SET(avg, 0, 1, 64) SET(avg, 1, 1, 32) SET(avg, 2, 1, 16)
    SET(avg, 3, 1, 8)  SET(avg, 4, 1, 4)

#define SET_FPEL(i, w)                                                         \
    for (int type = 0; type < N_FILTERS; type++)                               \
        c->mc[i][type][1][0][0] = fpel##w;
    SET_FPEL(0, 64) SET_FPEL(1, 32) SET_FPEL(2, 16)
    SET_FPEL(3, 8)  SET_FPEL(4, 4)
}

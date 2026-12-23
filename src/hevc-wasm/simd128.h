#ifndef AVCODEC_WASM_HEVC_SIMD128_H
#define AVCODEC_WASM_HEVC_SIMD128_H

#include "libavcodec/hevc/dsp.h"

void ff_hevc_pel_init_simd128(HEVCDSPContext *c, int bit_depth);
void ff_hevc_loopfilter_init_simd128(HEVCDSPContext *c, int bit_depth);

#endif

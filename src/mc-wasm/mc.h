#ifndef AVCODEC_WASM_MC_MC_H
#define AVCODEC_WASM_MC_MC_H

#include "libavcodec/h264chroma.h"
#include "libavcodec/h264dsp.h"
#include "libavcodec/h264qpel.h"
#include "libavcodec/vp8dsp.h"
#include "libavcodec/vp9dsp.h"

void ff_h264chroma_init_wasm(H264ChromaContext *c, int bit_depth);
void ff_h264dsp_init_wasm(H264DSPContext *c, int bit_depth);
void ff_h264qpel_init_wasm(H264QpelContext *c, int bit_depth);
void ff_vp8dsp_init_wasm(VP8DSPContext *c);
void ff_vp9dsp_init_wasm(VP9DSPContext *c, int bpp);

#endif

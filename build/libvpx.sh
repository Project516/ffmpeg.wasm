#!/bin/bash

set -euo pipefail

NEON_FLAGS="-mfpu=neon -DSIMDE_ARM_NEON_A64V8_ENABLE_NATIVE_ALIASES"

CONF_FLAGS=(
  --prefix=$INSTALL_DIR                              # install library in a build directory for FFmpeg to include
  --target=generic-gnu                               # target with miminal features
  --disable-install-bins                             # not to install bins
  --disable-examples                                 # not to build examples
  --disable-tools                                    # not to build tools
  --disable-docs                                     # not to build docs
  --disable-unit-tests                               # not to do unit tests
  --disable-dependency-tracking                      # speed up one-time build
  --extra-cflags="$CFLAGS $NEON_FLAGS"               # flags to use pthread and code optimization
  --extra-cxxflags="$CXXFLAGS $NEON_FLAGS"           # flags to use pthread and code optimization
  ${FFMPEG_ST:+ --disable-multithread}
)

emconfigure ./configure "${CONF_FLAGS[@]}"

# Use libvpx's AArch64 NEON kernels, which are C intrinsics that Emscripten
# maps to WebAssembly SIMD. libvpx has no WebAssembly SIMD of its own.
cat >> libs-generic-gnu.mk <<MK
HAVE_NEON=yes
VPX_ARCH_AARCH64=yes
RTCD_OPTIONS += --disable-neon_dotprod --disable-neon_i8mm --disable-sve --disable-sve2
MK
sed -i -E 's/^#define (HAVE_NEON|VPX_ARCH_AARCH64) 0/#define \1 1/' vpx_config.h
grep -q '^#define HAVE_NEON 1' vpx_config.h
# The hottest kernels are written for WebAssembly instead, see src/vpx-wasm.
cp /vpx-wasm/convolve8.c vpx_dsp/arm/vpx_convolve8_neon.c
cp /vpx-wasm/quantize.c vpx_dsp/arm/quantize_neon.c
cp /vpx-wasm/fdct8x8.c vpx_dsp/arm/fdct8x8_neon.c
# This file takes AArch64 to mean 8-byte pointers. WebAssembly's are 4 bytes.
sed -i 's/^#if VPX_ARCH_AARCH64/#if defined(__LP64__)/' vp9/encoder/arm/neon/vp9_diamond_search_sad_neon.c
grep -q '^#if defined(__LP64__)' vp9/encoder/arm/neon/vp9_diamond_search_sad_neon.c
emmake make install -j TGT_ISA=arm64
# Fix ffmpeg configure error: "libvpx enabled but no supported decoders found"
emranlib $INSTALL_DIR/lib/libvpx.a

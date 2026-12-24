#!/bin/bash

set -euo pipefail

CONF_FLAGS=(
  --prefix=$INSTALL_DIR           # lib installation dir
  --host=x86-gnu                  # use x86 linux host
  --enable-static                 # build static library
  --disable-cli                   # disable cli build
  --disable-asm                   # disable assembly
  --extra-cflags="$CFLAGS -I/msa -I/x264-wasm" # add extra cflags
  ${FFMPEG_ST:+ --disable-thread} # disable thread when FFMPEG_ST is defined
)

# slicetype_slice_cost returns void but is called as void *(*)(void *), which traps in wasm
sed -i 's/^static void slicetype_slice_cost(/static void *slicetype_slice_cost(/; /s->do_search, s->w, s->output_inter, s->output_intra );/a\    return NULL;' encoder/slicetype.c

# Point x264 at src/x264-wasm where that beats its MSA or C code.
patch -p1 < /patches/wasm-simd.patch

emconfigure ./configure "${CONF_FLAGS[@]}"

# Use x264's MIPS MSA kernels, which are C intrinsics, through src/msa/msa.h.
# x264 has no WebAssembly SIMD of its own.
sed -i 's/^#define HAVE_MSA 0/#define HAVE_MSA 1/' config.h
grep -q '^#define HAVE_MSA 1' config.h
sed -i 's|^SRCS_X = |&$(wildcard common/mips/*-c.c) |' Makefile
sed -i '/^#if ( __mips_isa_rev >= 6 )/,/^#endif .*__mips_isa_rev/d' common/mips/macros.h
emmake make install-lib-static -j

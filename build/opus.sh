#!/bin/bash

set -euo pipefail

CONF_FLAGS=(
  --prefix=$INSTALL_DIR                               # install library in a build directory for FFmpeg to include
  --host=i686-none                                 # use i686 unknown
  --enable-shared=no                                  # not to build shared library
  --disable-asm                                       # not to use asm
  --disable-rtcd                                      # not to detect cpu capabilities
  --disable-doc                                       # not to build docs
  --disable-extra-programs                            # not to build demo and tests
  --disable-stack-protector
)

emconfigure ./autogen.sh
# Without rtcd, configure uses the SSE to SSE4.1 intrinsics the compiler flags
# already enable. Emscripten maps them to wasm SIMD.
CFLAGS="$CFLAGS -msimd128 -msse4.1" emconfigure ./configure "${CONF_FLAGS[@]}"
emmake make install -j

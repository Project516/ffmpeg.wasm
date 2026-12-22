#!/bin/bash

set -euo pipefail

patch -p1 < /patches/wasm-simd.patch

meson setup build --cross-file=/meson-cross.ini \
  --prefix=$INSTALL_DIR --libdir=lib --default-library=static --buildtype=release \
  -Dc_args="$CFLAGS" -Denable_asm=false -Denable_tools=false \
  -Denable_examples=false -Denable_tests=false -Denable_docs=false
ninja -C build install

#!/bin/bash

set -euo pipefail

CONF_FLAGS=(
  --prefix=$INSTALL_DIR                               # install library in a build directory for FFmpeg to include
  --host=x86_64-gnu                                   # use i686 linux
  --enable-shared=no                                  # not to build shared library
  --without-harfbuzz                                  # disable harfbuzz as incompatible
)

# FreeType only uses pthreads for debug logging. Its -pthread link flag would
# reach the programs HarfBuzz builds, which a single-thread build cannot link.
if [[ "$FFMPEG_ST" == "yes" ]]; then
  sed -i 's#\[have_pthread=yes\]#[have_pthread=no]#' builds/unix/configure.raw
fi
emconfigure ./autogen.sh
emconfigure ./configure "${CONF_FLAGS[@]}"
# build apinames manually to prevent it built by emcc
gcc -o objs/apinames src/tools/apinames.c
emmake make install -j

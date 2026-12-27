#!/bin/bash

set -euo pipefail

# Text shaping is not hot, so it is built for size.
CFLAGS="$CFLAGS -DHB_NO_PRAGMA_GCC_DIAGNOSTIC_ERROR -Oz"

# Meson adds -pthread when it finds threads, which a single-thread build
# cannot link.
if [[ "$FFMPEG_ST" == "yes" ]]; then
  sed -i "s#dependency('threads', required: false)#null_dep#" meson.build
fi

meson setup build --cross-file=/meson-cross.ini \
  --prefix=$INSTALL_DIR --libdir=lib --default-library=static --buildtype=release \
  -Dc_args="$CFLAGS" -Dcpp_args="$CFLAGS" \
  --wrap-mode=nofallback --auto-features=disabled -Dfreetype=enabled \
  -Draster=disabled -Dvector=disabled -Dgpu=disabled -Dsubset=disabled \
  -Dtests=disabled -Dutilities=disabled
ninja -C build install

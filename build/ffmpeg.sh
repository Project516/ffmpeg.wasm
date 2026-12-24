#!/bin/bash

set -euo pipefail

# libavutil/cpu.c's av_cpu_count() (patched by build/patches/n9) checks this
# macro to force one core on the st core, which has no SharedArrayBuffer for
# codec-level threading. Set here, not just for fftools, so it reaches every
# FFmpeg C file the st build compiles.
CFLAGS="${FFMPEG_ST:+-DFFMPEG_WASM_ST=1 }$CFLAGS"
CXXFLAGS="${FFMPEG_ST:+-DFFMPEG_WASM_ST=1 }$CXXFLAGS"

CONF_FLAGS=(
  --target-os=none              # disable target specific configs
  --arch=wasm                   # use the SIMD code for WebAssembly
  --enable-cross-compile        # use cross compile configs
  --disable-stripping           # disable stripping as it won't work
  --disable-programs            # disable ffmpeg, ffprobe and ffplay build
  --disable-doc                 # disable doc build
  --disable-debug               # disable debug mode
  --disable-runtime-cpudetect   # disable cpu detection
  --disable-autodetect          # disable env auto detect
  --disable-network             # no sockets in a browser worker

  # assign toolchains and extra flags
  --nm=emnm
  --ar=emar
  --ranlib=emranlib
  --cc=emcc
  --cxx=em++
  --objcc=emcc
  --dep-cc=emcc
  --extra-cflags="$CFLAGS -I/msa"
  --extra-cxxflags="$CXXFLAGS"
  # Every dependency here is a static-only build. Current upstream .pc files
  # (vorbisenc, etc.) list their transitive deps under Requires.private,
  # which plain `pkg-config --libs` ignores; --static tells pkg-config to
  # include those too, or linking fails with undefined symbols/"not found".
  --pkg-config-flags="--static"
  # x265 is C++, and emcc only links libc++ when told to.
  --extra-ldflags="-sDEFAULT_TO_CXX"

  # FFmpeg n9's default (--stdc=c17) is strict ISO C, which rejects the GNU
  # statement-expression extension emscripten's EM_ASM/EM_JS macros need
  # (see build/patches/n9).
  --stdc=gnu17
)
# Waiting for a browser codec needs JSPI.
if [ -n "${FFMPEG_JSPI:-}" ]; then
  CONF_FLAGS+=(--enable-webcodecs)
fi

emconfigure ./configure "${CONF_FLAGS[@]}" $@ || { cat ffbuild/config.log; exit 1; }
# Both cores link FFmpeg n9's own patched fftools sources (build/patches/n9).
# --disable-programs skips linking the ffmpeg/ffprobe binaries, but
# fftools/Makefile's object rules are unconditional, so the objects are built
# directly and linked by build/ffmpeg-wasm.sh.
FFTOOLS_OBJS=(
  fftools/cmdutils.o
  fftools/opt_common.o
  fftools/ffmpeg.o
  fftools/ffmpeg_dec.o
  fftools/ffmpeg_demux.o
  fftools/ffmpeg_enc.o
  fftools/ffmpeg_filter.o
  fftools/ffmpeg_hw.o
  fftools/ffmpeg_mux.o
  fftools/ffmpeg_mux_init.o
  fftools/ffmpeg_opt.o
  fftools/ffmpeg_sched.o
  fftools/graph/graphprint.o
  fftools/sync_queue.o
  fftools/thread_queue.o
  fftools/textformat/avtextformat.o
  fftools/textformat/tf_compact.o
  fftools/textformat/tf_default.o
  fftools/textformat/tf_flat.o
  fftools/textformat/tf_ini.o
  fftools/textformat/tf_json.o
  fftools/textformat/tf_mermaid.o
  fftools/textformat/tf_xml.o
  fftools/textformat/tw_avio.o
  fftools/textformat/tw_buffer.o
  fftools/textformat/tw_stdout.o
  fftools/resources/resman.o
  fftools/resources/graph.html.o
  fftools/resources/graph.css.o
  fftools/ffprobe.o
)

# Demuxers, muxers and fftools are not hot, so they are built for size.
SIZE_CFLAGS="$(sed -n 's/^CFLAGS=//p' ffbuild/config.mak) -Oz"
emmake make -j libavformat/libavformat.a "${FFTOOLS_OBJS[@]}" CFLAGS="$SIZE_CFLAGS"
emmake make -j

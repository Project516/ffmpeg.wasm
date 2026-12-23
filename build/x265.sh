#!/bin/bash

set -euo pipefail

BASE_FLAGS=(
  -DCMAKE_TOOLCHAIN_FILE=$EM_TOOLCHAIN_FILE
  # Emscripten's toolchain file reports CMAKE_SYSTEM_PROCESSOR=x86. x265's
  # CMakeLists.txt treats any 32-bit x86 target as ia32 and adds
  # `-march=i686`, which emcc's clang rejects for wasm32. Report a processor
  # name x265 has no special case for so it skips that path.
  -DEMSCRIPTEN_SYSTEM_PROCESSOR=wasm32
  -DENABLE_LIBNUMA=OFF
  -DENABLE_SHARED=OFF
  -DENABLE_CLI=OFF
  -DENABLE_ALPHA=ON
)

FLAGS_12BIT=(
  ${BASE_FLAGS[@]}
  -DHIGH_BIT_DEPTH=ON
  -DEXPORT_C_API=OFF
  -DMAIN12=ON
)

FLAGS_10BIT=(
  ${BASE_FLAGS[@]}
  -DHIGH_BIT_DEPTH=ON
  -DEXPORT_C_API=OFF
)

FLAGS_MAIN=(
  ${BASE_FLAGS[@]}
  -DCMAKE_INSTALL_PREFIX=$INSTALL_DIR
  -DEXTRA_LIB="x265_main10.a;x265_main12.a"
  -DEXTRA_LINK_FLAGS=-L.
  -DLINKED_10BIT=ON
  -DLINKED_12BIT=ON
)

cd source

# x265 has no wasm code path. These NEON intrinsics files need no .S objects and
# compile through Emscripten's arm_neon.h. filter-prim.cpp is left out: it adds
# several megabytes to the core for little speed.
sed -i '/= PFX(dct16_neon);/d' common/aarch64/dct-prim.cpp
cat > common/wasm-neon.cpp <<'CPP'
#include "aarch64/dct-prim.h"
#include "aarch64/loopfilter-prim.h"
#include "aarch64/pixel-prim.h"
#include "aarch64/sao-prim.h"

namespace X265_NS {
void setupWasmPrimitives(EncoderPrimitives &p)
{
    setupPixelPrimitives_neon(p);
    setupDCTPrimitives_neon(p);
    setupLoopFilterPrimitives_neon(p);
    setupSaoPrimitives_neon(p);
}
}
CPP
cat >> common/CMakeLists.txt <<'CMAKE'
set(WASM_NEON wasm-neon.cpp aarch64/arm64-utils.cpp aarch64/dct-prim.cpp
    aarch64/loopfilter-prim.cpp aarch64/pixel-prim.cpp aarch64/sao-prim.cpp)
set_source_files_properties(${WASM_NEON} PROPERTIES COMPILE_FLAGS "-msimd128 -mfpu=neon -DHAVE_NEON=1")
target_sources(common PRIVATE ${WASM_NEON})
CMAKE
sed -i 's/^\( *\)setupCPrimitives(primitives);/&\n\1void setupWasmPrimitives(EncoderPrimitives \&);\n\1setupWasmPrimitives(primitives);/' common/primitives.cpp
grep -q 'setupWasmPrimitives(primitives);' common/primitives.cpp

rm -rf build
mkdir -p build
cd build
mkdir -p main 10bit 12bit

cd 12bit
emmake cmake ../.. -DCMAKE_CXX_FLAGS="$CXXFLAGS" ${FLAGS_12BIT[@]}
emmake make -j

cd ../10bit 
emmake cmake ../.. -DCMAKE_CXX_FLAGS="$CXXFLAGS" ${FLAGS_10BIT[@]}
emmake make -j

cd ../main
ln -sf ../10bit/libx265.a libx265_main10.a
ln -sf ../12bit/libx265.a libx265_main12.a
emmake cmake ../.. -DCMAKE_CXX_FLAGS="$CXXFLAGS" ${FLAGS_MAIN[@]}
emmake make -j
mv libx265.a libx265_main.a

# Merge static libraries
emar -M <<EOF
CREATE libx265.a
ADDLIB libx265_main.a
ADDLIB libx265_main10.a
ADDLIB libx265_main12.a
SAVE
END
EOF

# Emscripten's single-thread libc has sem_open but not sem_close or
# sem_unlink. x265 only calls them for cross-process shared memory, which
# ffmpeg.wasm never enables, so stub them into the archive to satisfy the
# linker.
if [ -n "${FFMPEG_ST:-}" ]; then
  cat > sem_stub.c <<STUB
#include <errno.h>
#include <semaphore.h>
int sem_close(sem_t *sem) { (void)sem; return 0; }
int sem_unlink(const char *name) { (void)name; errno = ENOSYS; return -1; }
STUB
  emcc $CFLAGS -c sem_stub.c -o sem_stub.o
  emar rs libx265.a sem_stub.o
fi
emmake make install -j

# x265.pc lists host runtime libs (gcc_s, rt, dl, pthread, numa) in
# Libs.private. They do not exist under emscripten, and FFmpeg's configure
# reads them because it runs pkg-config with --static.
sed -i -E '/^Libs.private:/s/ -l(gcc|gcc_s|rt|dl|pthread|numa)\b//g' $INSTALL_DIR/lib/pkgconfig/x265.pc

# SIMD in the cores

Emscripten's `-msimd128` lets the compiler vectorize plain C, which it rarely
does for codec kernels. The libraries' own SIMD code is mostly assembly for
other CPUs, which cannot be compiled for WebAssembly. Some of it is written as
C intrinsics, and that part can. Each library uses the set that covers most of
its hot functions:

- **x264**: its MIPS MSA kernels, through `src/msa/msa.h`. x264 has no other
  complete intrinsics set. `src/x264-wasm` stands in for the motion
  compensation and SATD ones, which translate badly, and adds two kernels MSA
  lacks. `build/patches/x264` hooks them in behind the MSA CPU flag, so x264's
  `checkasm` compares them.
- **libvpx**: its AArch64 NEON kernels, through Emscripten's `arm_neon.h`. The
  kernels VP9 encoding spends the most time in are written for this project in
  `src/vpx-wasm`, because the translation costs too much there: NEON's lane
  multiplies, saturating narrows and high-half multiplies each become several
  instructions. `build/libvpx.sh` puts those files in place of libvpx's.
- **FFmpeg**: its own WebAssembly code where it exists, and its MIPS MSA
  kernels for the components listed in `build/patches/n9/wasm-msa.patch`. For
  HEVC, which phones record, `src/hevc-wasm` adds motion compensation,
  deblocking and 10-bit SAO. For 8-bit H.264, VP8 and VP9, `src/mc-wasm` has
  motion compensation and H.264 weighting, which translate badly: MSA's byte
  dot products become a shift and mask sequence, and its shifts by a vector
  run lane by lane once the compiler loses sight of the lanes being equal.
- **dav1d**: kernels written for this project in `src/dav1d-wasm`, because
  dav1d's SIMD is all assembly. `build/patches/dav1d` hooks them in.

`src/msa/msa.h` implements the MSA intrinsics those kernels use on
`wasm_simd128.h`. It is an include path, `/msa`, in the library builds.

WebAssembly shifts every lane by one scalar, but MSA shifts by a vector. Unless
the compiler can see that all lanes of the count are equal, such a shift becomes
a scalar shift per lane, which can cost a kernel most of what SIMD gained. Look
for `extract_lane` in the generated code of a slow kernel.

## FFmpeg patches

- `wasm-msa.patch` builds the MSA kernels for `--arch=wasm`. It leaves out the
  ones `src/mc-wasm` replaces, and the deblocking and DC IDCT kernels that
  are slower in WebAssembly than the C code.
- `wasm-mc.patch` hooks up `src/mc-wasm`.
- `wasm-swscale-vertical.patch` is FFmpeg pull request 27069 by Lucas Gelfond,
  unchanged. Remove it when an FFmpeg release includes it.
- `wasm-swscale.patch` adds the horizontal scaler to it, for 8 to 14-bit input,
  and a faster vertical one. It also pads horizontal filters to a multiple of
  four taps, as FFmpeg does for other CPUs, because leftover taps are slow. FFmpeg's `checkasm` only tests 8-bit input. For the rest,
  compare whole conversions with and without `-cpuflags 0`.
- `wasm-transpose.patch` adds the 8x8 transpose that rotates video. `checkasm`
  does not test it.
- `wasm-hevc.patch` hooks up `src/hevc-wasm`.

## Rules

- SIMD must not change output. A kernel goes in only if it matches the C code
  in the library's `checkasm`. The MSA versions of HEVC motion compensation,
  HEVC intra prediction and hpeldsp are out for this reason: they support fewer
  block heights than `checkasm` tests, or give different pixels.
- A translated kernel can be slower than the C code, so time it against C with
  `checkasm --bench`. For that, set `HAVE_CLOCK_GETTIME` in `config.h` and
  `checkasm_config_generated.h`, and stop `tests/checkasm/ext/src/utils.c`
  from using `CLOCK_MONOTONIC_RAW`, which Emscripten does not support.
- FFmpeg's `checkasm` compares the MSA kernels because `wasm-msa.patch` lists the
  flag in its WebAssembly table. An unlisted flag passes without a comparison.
  x264's only tests MSA under `ARCH_MIPS`: build it with `ARCH_MIPS` replaced by
  `HAVE_MSA` in `tools/checkasm.c` and `common/cpu.c`, and with the assembly in
  its `read_time()` removed. `build/x264.sh` claims to build for x86, so also add
  `&& HAVE_MMX` to the `#if ARCH_X86 || ARCH_X86_64` lines of both files, or the
  test takes the x86 branch and compares nothing. In both, look for `MSA` in the
  output.
- `checkasm` does not cover everything. Also compare whole outputs with a core
  from before the change: encoded files for the encoders, `-f framemd5` for the
  decoders.
- dav1d's `checkasm` needs `is_asm_enabled` removed from its condition in
  `tests/meson.build`, `-Dtrim_dsp=false`, and `SIMD128` added to the flag list
  in `tests/checkasm/checkasm.c`. It compares function pointers, so the Wiener
  kernels, which sit inside a C function, report no tests. To check them, put a
  wrapper that turns them on per CPU flag into the function table.
- FFmpeg's `configure` turns a library's encoders off without an error when
  they fail to link. Check that they are in the built core.
- `checkasm` does not exist for libvpx. Build its `test_libvpx` for WebAssembly
  (`--enable-unit-tests`, run in Node) to compare the kernels with C. Its
  `test/init_vpx_test.cc` detects CPU features under `VPX_ARCH_AARCH64`, which
  does not compile here, so disable that block.
- libvpx's dispatch generator assumes the newest Arm extensions unless each is
  disabled, which `build/libvpx.sh` does.

The x264 and dav1d kernels are for 8-bit video. 10-bit still runs the C code.

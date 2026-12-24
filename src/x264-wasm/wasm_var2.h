/*
 * x264 var2 (chroma variance of both planes) on WebAssembly SIMD, for 8-bit
 * builds. Included by common/pixel.c, since x264 has no MSA version.
 */
#include <wasm_simd128.h>

static inline __attribute__((always_inline)) int wasm_var2( pixel *fenc, pixel *fdec, int ssd[2], int h, int shift )
{
    v128_t sum_u = wasm_i64x2_splat( 0 ), sum_v = sum_u, sqr_u = sum_u, sqr_v = sum_u;
    for( int y = 0; y < h; y++, fenc += FENC_STRIDE, fdec += FDEC_STRIDE )
    {
        /* U is in the first half of the row and V in the second. */
        v128_t enc = wasm_v128_load( fenc );
        v128_t dec = wasm_v128_load64_lane( fdec + FDEC_STRIDE/2, wasm_v128_load64_zero( fdec ), 1 );
        v128_t u = wasm_i16x8_sub( wasm_u16x8_extend_low_u8x16( enc ), wasm_u16x8_extend_low_u8x16( dec ) );
        v128_t v = wasm_i16x8_sub( wasm_u16x8_extend_high_u8x16( enc ), wasm_u16x8_extend_high_u8x16( dec ) );
        sum_u = wasm_i16x8_add( sum_u, u );
        sum_v = wasm_i16x8_add( sum_v, v );
        sqr_u = wasm_i32x4_add( sqr_u, wasm_i32x4_dot_i16x8( u, u ) );
        sqr_v = wasm_i32x4_add( sqr_v, wasm_i32x4_dot_i16x8( v, v ) );
    }

    /* Lanes 0 and 1 of each are U, lanes 2 and 3 are V. */
    v128_t one = wasm_i16x8_splat( 1 );
    v128_t s_u = wasm_i32x4_dot_i16x8( sum_u, one ), s_v = wasm_i32x4_dot_i16x8( sum_v, one );
    v128_t sum = wasm_i32x4_add( wasm_i32x4_shuffle( s_u, s_v, 0, 1, 4, 5 ), wasm_i32x4_shuffle( s_u, s_v, 2, 3, 6, 7 ) );
    v128_t sqr = wasm_i32x4_add( wasm_i32x4_shuffle( sqr_u, sqr_v, 0, 1, 4, 5 ), wasm_i32x4_shuffle( sqr_u, sqr_v, 2, 3, 6, 7 ) );
    int u = wasm_i32x4_extract_lane( sum, 0 ) + wasm_i32x4_extract_lane( sum, 1 );
    int v = wasm_i32x4_extract_lane( sum, 2 ) + wasm_i32x4_extract_lane( sum, 3 );
    ssd[0] = wasm_i32x4_extract_lane( sqr, 0 ) + wasm_i32x4_extract_lane( sqr, 1 );
    ssd[1] = wasm_i32x4_extract_lane( sqr, 2 ) + wasm_i32x4_extract_lane( sqr, 3 );
    return ssd[0] - ((int64_t)u * u >> shift) + ssd[1] - ((int64_t)v * v >> shift);
}

static int wasm_var2_8x16( pixel *fenc, pixel *fdec, int ssd[2] )
{
    return wasm_var2( fenc, fdec, ssd, 16, 7 );
}

static int wasm_var2_8x8( pixel *fenc, pixel *fdec, int ssd[2] )
{
    return wasm_var2( fenc, fdec, ssd, 8, 6 );
}

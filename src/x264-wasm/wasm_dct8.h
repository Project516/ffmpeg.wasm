/*
 * x264 8x8 forward DCT on WebAssembly SIMD, for 8-bit builds. Included by
 * common/dct.c, since x264 has no MSA version.
 */
#include <wasm_simd128.h>

#define WASM_ADD wasm_i16x8_add
#define WASM_SUB wasm_i16x8_sub
#define WASM_SRA wasm_i16x8_shr

/* DCT8_1D from dct.c on eight columns at once. */
static inline __attribute__((always_inline)) void wasm_dct8_1d( v128_t v[8] )
{
    v128_t s07 = WASM_ADD( v[0], v[7] ), s16 = WASM_ADD( v[1], v[6] );
    v128_t s25 = WASM_ADD( v[2], v[5] ), s34 = WASM_ADD( v[3], v[4] );
    v128_t a0 = WASM_ADD( s07, s34 ), a1 = WASM_ADD( s16, s25 );
    v128_t a2 = WASM_SUB( s07, s34 ), a3 = WASM_SUB( s16, s25 );
    v128_t d07 = WASM_SUB( v[0], v[7] ), d16 = WASM_SUB( v[1], v[6] );
    v128_t d25 = WASM_SUB( v[2], v[5] ), d34 = WASM_SUB( v[3], v[4] );
    v128_t a4 = WASM_ADD( WASM_ADD( d16, d25 ), WASM_ADD( d07, WASM_SRA( d07, 1 ) ) );
    v128_t a5 = WASM_SUB( WASM_SUB( d07, d34 ), WASM_ADD( d25, WASM_SRA( d25, 1 ) ) );
    v128_t a6 = WASM_SUB( WASM_ADD( d07, d34 ), WASM_ADD( d16, WASM_SRA( d16, 1 ) ) );
    v128_t a7 = WASM_ADD( WASM_SUB( d16, d25 ), WASM_ADD( d34, WASM_SRA( d34, 1 ) ) );
    v[0] = WASM_ADD( a0, a1 );
    v[1] = WASM_ADD( a4, WASM_SRA( a7, 2 ) );
    v[2] = WASM_ADD( a2, WASM_SRA( a3, 1 ) );
    v[3] = WASM_ADD( a5, WASM_SRA( a6, 2 ) );
    v[4] = WASM_SUB( a0, a1 );
    v[5] = WASM_SUB( a6, WASM_SRA( a5, 2 ) );
    v[6] = WASM_SUB( WASM_SRA( a2, 1 ), a3 );
    v[7] = WASM_SUB( WASM_SRA( a4, 2 ), a7 );
}

static inline __attribute__((always_inline)) void wasm_transpose8x8_h( v128_t v[8] )
{
    v128_t a0 = wasm_i16x8_shuffle( v[0], v[1], 0, 8, 1, 9, 2, 10, 3, 11 );
    v128_t a1 = wasm_i16x8_shuffle( v[0], v[1], 4, 12, 5, 13, 6, 14, 7, 15 );
    v128_t a2 = wasm_i16x8_shuffle( v[2], v[3], 0, 8, 1, 9, 2, 10, 3, 11 );
    v128_t a3 = wasm_i16x8_shuffle( v[2], v[3], 4, 12, 5, 13, 6, 14, 7, 15 );
    v128_t a4 = wasm_i16x8_shuffle( v[4], v[5], 0, 8, 1, 9, 2, 10, 3, 11 );
    v128_t a5 = wasm_i16x8_shuffle( v[4], v[5], 4, 12, 5, 13, 6, 14, 7, 15 );
    v128_t a6 = wasm_i16x8_shuffle( v[6], v[7], 0, 8, 1, 9, 2, 10, 3, 11 );
    v128_t a7 = wasm_i16x8_shuffle( v[6], v[7], 4, 12, 5, 13, 6, 14, 7, 15 );
    v128_t b0 = wasm_i32x4_shuffle( a0, a2, 0, 4, 1, 5 ), b1 = wasm_i32x4_shuffle( a0, a2, 2, 6, 3, 7 );
    v128_t b2 = wasm_i32x4_shuffle( a1, a3, 0, 4, 1, 5 ), b3 = wasm_i32x4_shuffle( a1, a3, 2, 6, 3, 7 );
    v128_t b4 = wasm_i32x4_shuffle( a4, a6, 0, 4, 1, 5 ), b5 = wasm_i32x4_shuffle( a4, a6, 2, 6, 3, 7 );
    v128_t b6 = wasm_i32x4_shuffle( a5, a7, 0, 4, 1, 5 ), b7 = wasm_i32x4_shuffle( a5, a7, 2, 6, 3, 7 );
    v[0] = wasm_i64x2_shuffle( b0, b4, 0, 2 );
    v[1] = wasm_i64x2_shuffle( b0, b4, 1, 3 );
    v[2] = wasm_i64x2_shuffle( b1, b5, 0, 2 );
    v[3] = wasm_i64x2_shuffle( b1, b5, 1, 3 );
    v[4] = wasm_i64x2_shuffle( b2, b6, 0, 2 );
    v[5] = wasm_i64x2_shuffle( b2, b6, 1, 3 );
    v[6] = wasm_i64x2_shuffle( b3, b7, 0, 2 );
    v[7] = wasm_i64x2_shuffle( b3, b7, 1, 3 );
}

static void wasm_sub8x8_dct8( dctcoef dct[64], pixel *pix1, pixel *pix2 )
{
    v128_t v[8];
    for( int i = 0; i < 8; i++ )
        v[i] = WASM_SUB( wasm_u16x8_load8x8( pix1 + i * FENC_STRIDE ), wasm_u16x8_load8x8( pix2 + i * FDEC_STRIDE ) );
    wasm_dct8_1d( v );
    wasm_transpose8x8_h( v );
    /* C writes the second pass transposed, so no transpose back is needed. */
    wasm_dct8_1d( v );
    for( int i = 0; i < 8; i++ )
        wasm_v128_store( dct + 8 * i, v[i] );
}

static void wasm_sub16x16_dct8( dctcoef dct[4][64], pixel *pix1, pixel *pix2 )
{
    wasm_sub8x8_dct8( dct[0], &pix1[0],               &pix2[0] );
    wasm_sub8x8_dct8( dct[1], &pix1[8],               &pix2[8] );
    wasm_sub8x8_dct8( dct[2], &pix1[8*FENC_STRIDE+0], &pix2[8*FDEC_STRIDE+0] );
    wasm_sub8x8_dct8( dct[3], &pix1[8*FENC_STRIDE+8], &pix2[8*FDEC_STRIDE+8] );
}

#undef WASM_ADD
#undef WASM_SUB
#undef WASM_SRA

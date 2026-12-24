/*
 * x264 SATD on WebAssembly SIMD, for 8-bit builds. Included by
 * common/mips/pixel-c.c, where it stands in for the two MSA helpers that every
 * SATD size is made of.
 */
#include <wasm_simd128.h>

#define WASM_FN static inline __attribute__((always_inline))

/*
 * Two 4x4 blocks side by side, one row of differences per vector. Returns the
 * SATD of both, spread over the lanes.
 */
WASM_FN v128_t wasm_satd_8x4( v128_t r0, v128_t r1, v128_t r2, v128_t r3 )
{
    v128_t s01 = wasm_i16x8_add( r0, r1 ), d01 = wasm_i16x8_sub( r0, r1 );
    v128_t s23 = wasm_i16x8_add( r2, r3 ), d23 = wasm_i16x8_sub( r2, r3 );
    v128_t m0 = wasm_i16x8_add( s01, s23 ), m2 = wasm_i16x8_sub( s01, s23 );
    v128_t m1 = wasm_i16x8_add( d01, d23 ), m3 = wasm_i16x8_sub( d01, d23 );

    /* Transpose each block. */
    v128_t a = wasm_i16x8_shuffle( m0, m1, 0, 8, 1, 9, 2, 10, 3, 11 );
    v128_t b = wasm_i16x8_shuffle( m0, m1, 4, 12, 5, 13, 6, 14, 7, 15 );
    v128_t c = wasm_i16x8_shuffle( m2, m3, 0, 8, 1, 9, 2, 10, 3, 11 );
    v128_t d = wasm_i16x8_shuffle( m2, m3, 4, 12, 5, 13, 6, 14, 7, 15 );
    v128_t a01 = wasm_i32x4_shuffle( a, c, 0, 4, 1, 5 ), a23 = wasm_i32x4_shuffle( a, c, 2, 6, 3, 7 );
    v128_t b01 = wasm_i32x4_shuffle( b, d, 0, 4, 1, 5 ), b23 = wasm_i32x4_shuffle( b, d, 2, 6, 3, 7 );
    v128_t c0 = wasm_i64x2_shuffle( a01, b01, 0, 2 ), c1 = wasm_i64x2_shuffle( a01, b01, 1, 3 );
    v128_t c2 = wasm_i64x2_shuffle( a23, b23, 0, 2 ), c3 = wasm_i64x2_shuffle( a23, b23, 1, 3 );

    /*
     * The last butterfly and the halving of the sum come for free:
     * (|p + q| + |p - q|) / 2 = max(|p|, |q|).
     */
    v128_t p = wasm_i16x8_abs( wasm_i16x8_add( c0, c1 ) ), q = wasm_i16x8_abs( wasm_i16x8_add( c2, c3 ) );
    v128_t r = wasm_i16x8_abs( wasm_i16x8_sub( c0, c1 ) ), s = wasm_i16x8_abs( wasm_i16x8_sub( c2, c3 ) );
    return wasm_i16x8_add( wasm_i16x8_max( p, q ), wasm_i16x8_max( r, s ) );
}

WASM_FN v128_t wasm_diff8( const uint8_t *a, const uint8_t *b )
{
    return wasm_i16x8_sub( wasm_u16x8_load8x8( a ), wasm_u16x8_load8x8( b ) );
}

/* Rows y and y + 4 of a 4 wide block, as the two halves of one vector. */
WASM_FN v128_t wasm_diff4x2( const uint8_t *a, intptr_t i_a, const uint8_t *b, intptr_t i_b )
{
    v128_t va = wasm_v128_load32_lane( a + 4 * i_a, wasm_v128_load32_zero( a ), 1 );
    v128_t vb = wasm_v128_load32_lane( b + 4 * i_b, wasm_v128_load32_zero( b ), 1 );
    return wasm_i16x8_sub( wasm_u16x8_extend_low_u8x16( va ), wasm_u16x8_extend_low_u8x16( vb ) );
}

/* The lanes stay below 1 << 15 up to a height of 16. */
WASM_FN int32_t wasm_hsum_u16( v128_t v )
{
    v128_t s = wasm_u32x4_extadd_pairwise_u16x8( v );
    s = wasm_i32x4_add( s, wasm_i64x2_shuffle( s, s, 1, 1 ) );
    s = wasm_i32x4_add( s, wasm_i32x4_shuffle( s, s, 1, 1, 1, 1 ) );
    return wasm_i32x4_extract_lane( s, 0 );
}

static __attribute__((unused)) int32_t wasm_satd_8w( const uint8_t *a, intptr_t i_a, const uint8_t *b, intptr_t i_b, int height )
{
    v128_t sum = wasm_i64x2_splat( 0 );
    for( int y = 0; y < height; y += 4, a += 4 * i_a, b += 4 * i_b )
        sum = wasm_i16x8_add( sum, wasm_satd_8x4( wasm_diff8( a, b ),
                                                  wasm_diff8( a + i_a, b + i_b ),
                                                  wasm_diff8( a + 2 * i_a, b + 2 * i_b ),
                                                  wasm_diff8( a + 3 * i_a, b + 3 * i_b ) ) );
    return wasm_hsum_u16( sum );
}

/* Height 4, 8 or 16. A height of 4 leaves the second block zero. */
static __attribute__((unused)) int32_t wasm_satd_4w( const uint8_t *a, intptr_t i_a, const uint8_t *b, intptr_t i_b, int height )
{
    v128_t sum = wasm_i64x2_splat( 0 );
    if( height == 4 )
    {
        v128_t r[4];
        for( int y = 0; y < 4; y++ )
            r[y] = wasm_i16x8_sub( wasm_u16x8_extend_low_u8x16( wasm_v128_load32_zero( a + y * i_a ) ),
                                   wasm_u16x8_extend_low_u8x16( wasm_v128_load32_zero( b + y * i_b ) ) );
        return wasm_hsum_u16( wasm_satd_8x4( r[0], r[1], r[2], r[3] ) );
    }
    for( int y = 0; y < height; y += 8, a += 8 * i_a, b += 8 * i_b )
        sum = wasm_i16x8_add( sum, wasm_satd_8x4( wasm_diff4x2( a, i_a, b, i_b ),
                                                  wasm_diff4x2( a + i_a, i_a, b + i_b, i_b ),
                                                  wasm_diff4x2( a + 2 * i_a, i_a, b + 2 * i_b, i_b ),
                                                  wasm_diff4x2( a + 3 * i_a, i_a, b + 3 * i_b, i_b ) ) );
    return wasm_hsum_u16( sum );
}

#undef WASM_FN

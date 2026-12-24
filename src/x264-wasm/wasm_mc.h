/*
 * x264 motion compensation on WebAssembly SIMD, for 8-bit builds. Included by
 * common/mc.c.
 *
 * These replace MSA kernels that translate badly. Weighted prediction shifted
 * by a vector, which WebAssembly cannot, so it shifted one lane at a time.
 */
#include <wasm_simd128.h>

#define WASM_FN static inline __attribute__((always_inline))

WASM_FN v128_t wasm_load_px( const pixel *p, int n )
{
    return n == 16 ? wasm_v128_load( p ) : n == 8 ? wasm_v128_load64_zero( p ) : wasm_v128_load32_zero( p );
}

WASM_FN void wasm_store_px( pixel *p, v128_t v, int n )
{
    if( n == 16 )
        wasm_v128_store( p, v );
    else if( n == 8 )
        wasm_v128_store64_lane( p, v, 0 );
    else if( n == 4 )
        wasm_v128_store32_lane( p, v, 0 );
    else
        wasm_v128_store16_lane( p, v, 0 );
}

/*
 * Calls a kernel once for each column of a block, so that the column width is a
 * constant in the kernel. Widths are 2, 4, 8, 12, 16 or 20.
 */
#define WASM_COLUMNS( width, kernel, ... )    \
    switch( width )                           \
    {                                         \
        case 20: kernel( 0, 16, __VA_ARGS__ ); kernel( 16, 4, __VA_ARGS__ ); break; \
        case 16: kernel( 0, 16, __VA_ARGS__ ); break; \
        case 12: kernel( 0, 8, __VA_ARGS__ ); kernel( 8, 4, __VA_ARGS__ ); break; \
        case 8:  kernel( 0, 8, __VA_ARGS__ ); break; \
        case 4:  kernel( 0, 4, __VA_ARGS__ ); break; \
        default: kernel( 0, 2, __VA_ARGS__ ); break; \
    }

WASM_FN void wasm_copy_column( int x, int n, pixel *dst, intptr_t i_dst, const pixel *src, intptr_t i_src, int height )
{
    dst += x;
    src += x;
    for( int y = 0; y < height; y++, dst += i_dst, src += i_src )
        wasm_store_px( dst, wasm_load_px( src, n ), n );
}

WASM_FN void wasm_avg_column( int x, int n, pixel *dst, intptr_t i_dst, const pixel *src1, intptr_t i_src1,
                              const pixel *src2, intptr_t i_src2, int height )
{
    dst += x;
    src1 += x;
    src2 += x;
    for( int y = 0; y < height; y++, dst += i_dst, src1 += i_src1, src2 += i_src2 )
        wasm_store_px( dst, wasm_u8x16_avgr( wasm_load_px( src1, n ), wasm_load_px( src2, n ) ), n );
}

/*
 * ((px * scale + round) >> denom) + offset. The product and the rounding fit in
 * 16 bits for every scale and denom x264 uses.
 */
WASM_FN v128_t wasm_weigh( v128_t px, v128_t scale, v128_t round, int denom, v128_t offset )
{
    v128_t v = wasm_i16x8_add( wasm_i16x8_mul( px, scale ), round );
    return wasm_i16x8_add_sat( wasm_i16x8_shr( v, denom ), offset );
}

WASM_FN void wasm_weight_column( int x, int n, pixel *dst, intptr_t i_dst, const pixel *src, intptr_t i_src,
                                 const x264_weight_t *w, int height )
{
    int denom = w->i_denom;
    v128_t scale = wasm_i16x8_splat( w->i_scale );
    v128_t offset = wasm_i16x8_splat( w->i_offset );
    v128_t round = wasm_i16x8_splat( denom ? 1 << (denom - 1) : 0 );
    dst += x;
    src += x;
    for( int y = 0; y < height; y++, dst += i_dst, src += i_src )
    {
        v128_t s = wasm_load_px( src, n );
        v128_t lo = wasm_weigh( wasm_u16x8_extend_low_u8x16( s ), scale, round, denom, offset );
        v128_t hi = n == 16 ? wasm_weigh( wasm_u16x8_extend_high_u8x16( s ), scale, round, denom, offset ) : lo;
        wasm_store_px( dst, wasm_u8x16_narrow_i16x8( lo, hi ), n );
    }
}

/* (px1 * w + px2 * (64 - w) + 32) >> 6, clipped. The sum fits in 16 bits. */
WASM_FN v128_t wasm_biweigh( v128_t px1, v128_t px2, v128_t w1, v128_t w2 )
{
    v128_t v = wasm_i16x8_add( wasm_i16x8_mul( px1, w1 ), wasm_i16x8_mul( px2, w2 ) );
    return wasm_i16x8_shr( wasm_i16x8_add( v, wasm_i16x8_splat( 32 ) ), 6 );
}

WASM_FN void wasm_biweight_column( int x, int n, pixel *dst, intptr_t i_dst, const pixel *src1, intptr_t i_src1,
                                   const pixel *src2, intptr_t i_src2, int weight, int height )
{
    v128_t w1 = wasm_i16x8_splat( weight );
    v128_t w2 = wasm_i16x8_splat( 64 - weight );
    dst += x;
    src1 += x;
    src2 += x;
    for( int y = 0; y < height; y++, dst += i_dst, src1 += i_src1, src2 += i_src2 )
    {
        v128_t a = wasm_load_px( src1, n );
        v128_t b = wasm_load_px( src2, n );
        v128_t lo = wasm_biweigh( wasm_u16x8_extend_low_u8x16( a ), wasm_u16x8_extend_low_u8x16( b ), w1, w2 );
        v128_t hi = n == 16 ? wasm_biweigh( wasm_u16x8_extend_high_u8x16( a ), wasm_u16x8_extend_high_u8x16( b ), w1, w2 ) : lo;
        wasm_store_px( dst, wasm_u8x16_narrow_i16x8( lo, hi ), n );
    }
}

static __attribute__((noinline)) void wasm_avg( pixel *dst, intptr_t i_dst, const pixel *src1, intptr_t i_src1,
                                                const pixel *src2, intptr_t i_src2, int width, int height )
{
    WASM_COLUMNS( width, wasm_avg_column, dst, i_dst, src1, i_src1, src2, i_src2, height )
}

static __attribute__((noinline)) void wasm_weight( pixel *dst, intptr_t i_dst, const pixel *src, intptr_t i_src,
                                                   const x264_weight_t *w, int width, int height )
{
    WASM_COLUMNS( width, wasm_weight_column, dst, i_dst, src, i_src, w, height )
}

#define WASM_WEIGHT( W ) \
static void wasm_weight_w##W( pixel *dst, intptr_t i_dst, pixel *src, intptr_t i_src, \
                              const x264_weight_t *w, int height ) \
{ \
    WASM_COLUMNS( W, wasm_weight_column, dst, i_dst, src, i_src, w, height ) \
}
WASM_WEIGHT( 2 )
WASM_WEIGHT( 4 )
WASM_WEIGHT( 8 )
WASM_WEIGHT( 12 )
WASM_WEIGHT( 16 )
WASM_WEIGHT( 20 )

static weight_fn_t wasm_weight_wtab[6] =
{
    wasm_weight_w2,
    wasm_weight_w4,
    wasm_weight_w8,
    wasm_weight_w12,
    wasm_weight_w16,
    wasm_weight_w20,
};

#define WASM_PIXEL_AVG( W, H ) \
static void wasm_pixel_avg_##W##x##H( pixel *dst, intptr_t i_dst, pixel *src1, intptr_t i_src1, \
                                      pixel *src2, intptr_t i_src2, int weight ) \
{ \
    if( weight == 32 ) \
    { \
        WASM_COLUMNS( W, wasm_avg_column, dst, i_dst, src1, i_src1, src2, i_src2, H ) \
    } \
    else \
    { \
        WASM_COLUMNS( W, wasm_biweight_column, dst, i_dst, src1, i_src1, src2, i_src2, weight, H ) \
    } \
}
WASM_PIXEL_AVG( 16, 16 )
WASM_PIXEL_AVG( 16, 8 )
WASM_PIXEL_AVG( 8, 16 )
WASM_PIXEL_AVG( 8, 8 )
WASM_PIXEL_AVG( 8, 4 )
WASM_PIXEL_AVG( 4, 16 )
WASM_PIXEL_AVG( 4, 8 )
WASM_PIXEL_AVG( 4, 4 )
WASM_PIXEL_AVG( 4, 2 )

static uint8_t *wasm_get_ref( pixel *dst, intptr_t *i_dst_stride,
                              pixel *src[4], intptr_t i_src_stride,
                              int mvx, int mvy,
                              int i_width, int i_height, const x264_weight_t *weight )
{
    int qpel_idx = ((mvy&3)<<2) + (mvx&3);
    intptr_t offset = (mvy>>2)*i_src_stride + (mvx>>2);
    pixel *src1 = src[x264_hpel_ref0[qpel_idx]] + offset + ((mvy&3) == 3) * i_src_stride;

    if( qpel_idx & 5 ) /* qpel interpolation needed */
    {
        pixel *src2 = src[x264_hpel_ref1[qpel_idx]] + offset + ((mvx&3) == 3);
        wasm_avg( dst, *i_dst_stride, src1, i_src_stride, src2, i_src_stride, i_width, i_height );
        if( weight->weightfn )
            wasm_weight( dst, *i_dst_stride, dst, *i_dst_stride, weight, i_width, i_height );
        return dst;
    }
    else if( weight->weightfn )
    {
        wasm_weight( dst, *i_dst_stride, src1, i_src_stride, weight, i_width, i_height );
        return dst;
    }
    else
    {
        *i_dst_stride = i_src_stride;
        return src1;
    }
}

/*
 * get_ref that always writes dst. It does not go through get_ref, because
 * copying what that returns was slower than the MSA kernel.
 */
static void wasm_mc_luma( pixel *dst, intptr_t i_dst_stride,
                          pixel *src[4], intptr_t i_src_stride,
                          int mvx, int mvy,
                          int i_width, int i_height, const x264_weight_t *weight )
{
    int qpel_idx = ((mvy&3)<<2) + (mvx&3);
    intptr_t offset = (mvy>>2)*i_src_stride + (mvx>>2);
    pixel *src1 = src[x264_hpel_ref0[qpel_idx]] + offset + ((mvy&3) == 3) * i_src_stride;

    if( qpel_idx & 5 ) /* qpel interpolation needed */
    {
        pixel *src2 = src[x264_hpel_ref1[qpel_idx]] + offset + ((mvx&3) == 3);
        WASM_COLUMNS( i_width, wasm_avg_column, dst, i_dst_stride, src1, i_src_stride, src2, i_src_stride, i_height )
        if( weight->weightfn )
            wasm_weight( dst, i_dst_stride, dst, i_dst_stride, weight, i_width, i_height );
    }
    else if( weight->weightfn )
        wasm_weight( dst, i_dst_stride, src1, i_src_stride, weight, i_width, i_height );
    else
    {
        WASM_COLUMNS( i_width, wasm_copy_column, dst, i_dst_stride, src1, i_src_stride, i_height )
    }
}

/*
 * Bilinear, horizontal first so that each row is filtered once. n is the number
 * of chroma pixels per plane: the source holds them as UVUV.
 */
WASM_FN void wasm_chroma_column( int n, pixel *dstu, pixel *dstv, intptr_t i_dst,
                                 const pixel *src, intptr_t i_src, int dx, int dy, int height )
{
    v128_t x0 = wasm_i16x8_splat( 8 - dx ), x1 = wasm_i16x8_splat( dx );
    v128_t y0 = wasm_i16x8_splat( 8 - dy ), y1 = wasm_i16x8_splat( dy );
    v128_t round = wasm_i16x8_splat( 32 );
    v128_t prev_lo = wasm_i64x2_splat( 0 ), prev_hi = prev_lo;

    for( int y = -1; y < height; y++ )
    {
        const pixel *row = src + (y + 1) * i_src;
        v128_t a = wasm_load_px( row, n == 8 ? 16 : 8 );
        v128_t b = wasm_load_px( row + 2, n == 8 ? 16 : 8 );
        v128_t lo = wasm_i16x8_add( wasm_i16x8_mul( wasm_u16x8_extend_low_u8x16( a ), x0 ),
                                    wasm_i16x8_mul( wasm_u16x8_extend_low_u8x16( b ), x1 ) );
        v128_t hi = lo;
        if( n == 8 )
            hi = wasm_i16x8_add( wasm_i16x8_mul( wasm_u16x8_extend_high_u8x16( a ), x0 ),
                                 wasm_i16x8_mul( wasm_u16x8_extend_high_u8x16( b ), x1 ) );
        if( y >= 0 )
        {
            v128_t out_lo = wasm_i16x8_add( wasm_i16x8_mul( prev_lo, y0 ), wasm_i16x8_mul( lo, y1 ) );
            v128_t out_hi = out_lo;
            out_lo = wasm_u16x8_shr( wasm_i16x8_add( out_lo, round ), 6 );
            if( n == 8 )
            {
                out_hi = wasm_i16x8_add( wasm_i16x8_mul( prev_hi, y0 ), wasm_i16x8_mul( hi, y1 ) );
                out_hi = wasm_u16x8_shr( wasm_i16x8_add( out_hi, round ), 6 );
            }
            else
                out_hi = out_lo;
            v128_t uv = wasm_u8x16_narrow_i16x8( out_lo, out_hi );
            uv = wasm_i8x16_shuffle( uv, uv, 0, 2, 4, 6, 8, 10, 12, 14, 1, 3, 5, 7, 9, 11, 13, 15 );
            wasm_store_px( dstu, uv, n );
            wasm_store_px( dstv, wasm_i64x2_shuffle( uv, uv, 1, 1 ), n );
            dstu += i_dst;
            dstv += i_dst;
        }
        prev_lo = lo;
        prev_hi = hi;
    }
}

static void wasm_mc_chroma( pixel *dstu, pixel *dstv, intptr_t i_dst_stride,
                            pixel *src, intptr_t i_src_stride,
                            int mvx, int mvy,
                            int i_width, int i_height )
{
    int dx = mvx&7;
    int dy = mvy&7;
    src += (mvy >> 3) * i_src_stride + (mvx >> 3)*2;

    if( i_width == 8 )
        wasm_chroma_column( 8, dstu, dstv, i_dst_stride, src, i_src_stride, dx, dy, i_height );
    else if( i_width == 4 )
        wasm_chroma_column( 4, dstu, dstv, i_dst_stride, src, i_src_stride, dx, dy, i_height );
    else
        wasm_chroma_column( 2, dstu, dstv, i_dst_stride, src, i_src_stride, dx, dy, i_height );
}

static void wasm_mc_init( x264_mc_functions_t *pf )
{
    pf->mc_luma = wasm_mc_luma;
    pf->get_ref = wasm_get_ref;
    pf->mc_chroma = wasm_mc_chroma;

    pf->avg[PIXEL_16x16] = wasm_pixel_avg_16x16;
    pf->avg[PIXEL_16x8]  = wasm_pixel_avg_16x8;
    pf->avg[PIXEL_8x16]  = wasm_pixel_avg_8x16;
    pf->avg[PIXEL_8x8]   = wasm_pixel_avg_8x8;
    pf->avg[PIXEL_8x4]   = wasm_pixel_avg_8x4;
    pf->avg[PIXEL_4x16]  = wasm_pixel_avg_4x16;
    pf->avg[PIXEL_4x8]   = wasm_pixel_avg_4x8;
    pf->avg[PIXEL_4x4]   = wasm_pixel_avg_4x4;
    pf->avg[PIXEL_4x2]   = wasm_pixel_avg_4x2;

    pf->weight    = wasm_weight_wtab;
    pf->offsetadd = wasm_weight_wtab;
    pf->offsetsub = wasm_weight_wtab;
}

/*
 * MIPS MSA intrinsics on top of WebAssembly SIMD.
 *
 * x264, libvpx and FFmpeg have no complete WebAssembly SIMD code, but each
 * ships MSA kernels written as C intrinsics. With this header on the include
 * path in place of the compiler's <msa.h>, those kernels compile for wasm.
 * Only the intrinsics they use are here.
 *
 * Operand order follows the MSA manual: (ws, wt), with wd first where the
 * instruction also reads it. In the interleave and pack families wt supplies
 * the lower elements.
 */
#ifndef FFMPEG_WASM_MSA_H
#define FFMPEG_WASM_MSA_H

#include <stdint.h>
#include <wasm_simd128.h>

/* aligned(1): the kernels load and store unaligned pointers through these. */
#define MSA_VEC(elem, name) \
    typedef elem name __attribute__((vector_size(16), aligned(1), may_alias))
MSA_VEC(int8_t, v16i8);
MSA_VEC(uint8_t, v16u8);
MSA_VEC(int16_t, v8i16);
MSA_VEC(uint16_t, v8u16);
MSA_VEC(int32_t, v4i32);
MSA_VEC(uint32_t, v4u32);
MSA_VEC(int64_t, v2i64);
MSA_VEC(uint64_t, v2u64);
MSA_VEC(float, v4f32);
MSA_VEC(double, v2f64);
#undef MSA_VEC

#define MSA_FN static inline __attribute__((always_inline, unused))
#define MSA_V(x) ((v128_t)(x))

/* Fill, load immediate, element access */
MSA_FN v16i8 __msa_fill_b(int32_t a) { return (v16i8)wasm_i8x16_splat((int8_t)a); }
MSA_FN v8i16 __msa_fill_h(int32_t a) { return (v8i16)wasm_i16x8_splat((int16_t)a); }
MSA_FN v4i32 __msa_fill_w(int32_t a) { return (v4i32)wasm_i32x4_splat(a); }
MSA_FN v2i64 __msa_fill_d(int64_t a) { return (v2i64)wasm_i64x2_splat(a); }
#define __msa_ldi_b __msa_fill_b
#define __msa_ldi_h __msa_fill_h
#define __msa_ldi_w __msa_fill_w
#define __msa_ldi_d __msa_fill_d

#define MSA_ELEM(s, u, st, ut, sr, ur, vs, mask)                                        \
    MSA_FN sr __msa_copy_s_##s(vs a, uint32_t n) { return (st)a[n & mask]; }             \
    MSA_FN ur __msa_copy_u_##s(vs a, uint32_t n) { return (ut)a[n & mask]; }             \
    MSA_FN vs __msa_insert_##s(vs d, uint32_t n, sr v) { d[n & mask] = (st)v; return d; } \
    MSA_FN vs __msa_insve_##s(vs d, uint32_t n, vs a) { d[n & mask] = a[0]; return d; }  \
    MSA_FN vs __msa_splat_##s(vs a, int32_t n) { return a[n & mask] - (vs){0}; }         \
    MSA_FN vs __msa_splati_##s(vs a, uint32_t n) { return __msa_splat_##s(a, (int32_t)n); }
MSA_ELEM(b, b, int8_t, uint8_t, int32_t, uint32_t, v16i8, 15)
MSA_ELEM(h, h, int16_t, uint16_t, int32_t, uint32_t, v8i16, 7)
MSA_ELEM(w, w, int32_t, uint32_t, int32_t, uint32_t, v4i32, 3)
MSA_ELEM(d, d, int64_t, uint64_t, int64_t, uint64_t, v2i64, 1)
#undef MSA_ELEM

/* Bitwise */
MSA_FN v16u8 __msa_and_v(v16u8 a, v16u8 b) { return a & b; }
MSA_FN v16u8 __msa_or_v(v16u8 a, v16u8 b) { return a | b; }
MSA_FN v16u8 __msa_xor_v(v16u8 a, v16u8 b) { return a ^ b; }
MSA_FN v16u8 __msa_nor_v(v16u8 a, v16u8 b) { return ~(a | b); }
MSA_FN v16u8 __msa_andi_b(v16u8 a, uint32_t n) { return a & (v16u8)__msa_fill_b((int32_t)n); }
MSA_FN v16u8 __msa_ori_b(v16u8 a, uint32_t n) { return a | (v16u8)__msa_fill_b((int32_t)n); }
MSA_FN v16u8 __msa_xori_b(v16u8 a, uint32_t n) { return a ^ (v16u8)__msa_fill_b((int32_t)n); }
MSA_FN v16u8 __msa_nori_b(v16u8 a, uint32_t n) { return ~(a | (v16u8)__msa_fill_b((int32_t)n)); }
MSA_FN v16u8 __msa_bmnz_v(v16u8 d, v16u8 s, v16u8 t) { return (v16u8)wasm_v128_bitselect(MSA_V(s), MSA_V(d), MSA_V(t)); }
MSA_FN v16u8 __msa_bmz_v(v16u8 d, v16u8 s, v16u8 t) { return (v16u8)wasm_v128_bitselect(MSA_V(d), MSA_V(s), MSA_V(t)); }
MSA_FN v16u8 __msa_bsel_v(v16u8 d, v16u8 s, v16u8 t) { return (v16u8)wasm_v128_bitselect(MSA_V(t), MSA_V(s), MSA_V(d)); }
MSA_FN int32_t __msa_test_bz_v(v16u8 a) { return !wasm_v128_any_true(MSA_V(a)); }
MSA_FN int32_t __msa_test_bnz_v(v16u8 a) { return wasm_v128_any_true(MSA_V(a)); }

/* Add, subtract, absolute difference, average */
#define MSA_ARITH(s, vs, vu, one)                                                             \
    MSA_FN vs __msa_addv_##s(vs a, vs b) { return (vs)((vu)a + (vu)b); }                       \
    MSA_FN vs __msa_subv_##s(vs a, vs b) { return (vs)((vu)a - (vu)b); }                       \
    MSA_FN vs __msa_mulv_##s(vs a, vs b) { return (vs)((vu)a * (vu)b); }                       \
    MSA_FN vs __msa_ave_s_##s(vs a, vs b) { return (a & b) + ((a ^ b) >> one); }               \
    MSA_FN vs __msa_aver_s_##s(vs a, vs b) { return (a | b) - ((a ^ b) >> one); }              \
    MSA_FN vu __msa_ave_u_##s(vu a, vu b) { return (a & b) + ((a ^ b) >> one); }
MSA_ARITH(b, v16i8, v16u8, 1)
MSA_ARITH(h, v8i16, v8u16, 1)
MSA_ARITH(w, v4i32, v4u32, 1)
MSA_ARITH(d, v2i64, v2u64, 1)
#undef MSA_ARITH
MSA_FN v16u8 __msa_aver_u_b(v16u8 a, v16u8 b) { return (v16u8)wasm_u8x16_avgr(MSA_V(a), MSA_V(b)); }
MSA_FN v8u16 __msa_aver_u_h(v8u16 a, v8u16 b) { return (v8u16)wasm_u16x8_avgr(MSA_V(a), MSA_V(b)); }
MSA_FN v4u32 __msa_aver_u_w(v4u32 a, v4u32 b) { return (a | b) - ((a ^ b) >> 1); }

MSA_FN v16i8 __msa_adds_s_b(v16i8 a, v16i8 b) { return (v16i8)wasm_i8x16_add_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v8i16 __msa_adds_s_h(v8i16 a, v8i16 b) { return (v8i16)wasm_i16x8_add_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v16u8 __msa_adds_u_b(v16u8 a, v16u8 b) { return (v16u8)wasm_u8x16_add_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v8u16 __msa_adds_u_h(v8u16 a, v8u16 b) { return (v8u16)wasm_u16x8_add_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v16i8 __msa_subs_s_b(v16i8 a, v16i8 b) { return (v16i8)wasm_i8x16_sub_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v8i16 __msa_subs_s_h(v8i16 a, v8i16 b) { return (v8i16)wasm_i16x8_sub_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v16u8 __msa_subs_u_b(v16u8 a, v16u8 b) { return (v16u8)wasm_u8x16_sub_sat(MSA_V(a), MSA_V(b)); }
MSA_FN v8u16 __msa_subs_u_h(v8u16 a, v8u16 b) { return (v8u16)wasm_u16x8_sub_sat(MSA_V(a), MSA_V(b)); }
/* Unsigned minus signed, saturated to unsigned. */
MSA_FN v16u8 __msa_subsus_u_b(v16u8 a, v16i8 b)
{
    v128_t zero = wasm_i8x16_splat(0);
    v128_t pos = wasm_i8x16_max(MSA_V(b), zero);
    v128_t neg = wasm_i8x16_sub(zero, wasm_i8x16_min(MSA_V(b), zero));
    return (v16u8)wasm_u8x16_add_sat(wasm_u8x16_sub_sat(MSA_V(a), pos), neg);
}

MSA_FN v8i16 __msa_add_a_h(v8i16 a, v8i16 b) { return (v8i16)wasm_i16x8_add(wasm_i16x8_abs(MSA_V(a)), wasm_i16x8_abs(MSA_V(b))); }
MSA_FN v4i32 __msa_add_a_w(v4i32 a, v4i32 b) { return (v4i32)wasm_i32x4_add(wasm_i32x4_abs(MSA_V(a)), wasm_i32x4_abs(MSA_V(b))); }
MSA_FN v16u8 __msa_asub_u_b(v16u8 a, v16u8 b)
{
    return (v16u8)wasm_v128_or(wasm_u8x16_sub_sat(MSA_V(a), MSA_V(b)), wasm_u8x16_sub_sat(MSA_V(b), MSA_V(a)));
}
MSA_FN v8u16 __msa_asub_s_h(v8i16 a, v8i16 b)
{
    return (v8u16)wasm_i16x8_sub(wasm_i16x8_max(MSA_V(a), MSA_V(b)), wasm_i16x8_min(MSA_V(a), MSA_V(b)));
}

/* Minimum, maximum, compare */
#define MSA_CMP(s, vs, vu, shape_s, shape_u)                                                                       \
    MSA_FN vs __msa_max_s_##s(vs a, vs b) { return (vs)wasm_##shape_s##_max(MSA_V(a), MSA_V(b)); }                 \
    MSA_FN vs __msa_min_s_##s(vs a, vs b) { return (vs)wasm_##shape_s##_min(MSA_V(a), MSA_V(b)); }                 \
    MSA_FN vu __msa_max_u_##s(vu a, vu b) { return (vu)wasm_##shape_u##_max(MSA_V(a), MSA_V(b)); }                 \
    MSA_FN vu __msa_min_u_##s(vu a, vu b) { return (vu)wasm_##shape_u##_min(MSA_V(a), MSA_V(b)); }                 \
    MSA_FN vs __msa_maxi_s_##s(vs a, int32_t n) { return __msa_max_s_##s(a, __msa_fill_##s(n)); }                  \
    MSA_FN vs __msa_mini_s_##s(vs a, int32_t n) { return __msa_min_s_##s(a, __msa_fill_##s(n)); }                  \
    MSA_FN vu __msa_maxi_u_##s(vu a, uint32_t n) { return __msa_max_u_##s(a, (vu)__msa_fill_##s((int32_t)n)); }    \
    MSA_FN vu __msa_mini_u_##s(vu a, uint32_t n) { return __msa_min_u_##s(a, (vu)__msa_fill_##s((int32_t)n)); }    \
    MSA_FN vs __msa_clt_u_##s(vu a, vu b) { return (vs)(a < b); }                                                  \
    MSA_FN vs __msa_cle_u_##s(vu a, vu b) { return (vs)(a <= b); }                                                 \
    MSA_FN vs __msa_clti_u_##s(vu a, uint32_t n) { return (vs)(a < (vu)__msa_fill_##s((int32_t)n)); }              \
    MSA_FN vs __msa_clei_u_##s(vu a, uint32_t n) { return (vs)(a <= (vu)__msa_fill_##s((int32_t)n)); }
MSA_CMP(b, v16i8, v16u8, i8x16, u8x16)
MSA_CMP(h, v8i16, v8u16, i16x8, u16x8)
MSA_CMP(w, v4i32, v4u32, i32x4, u32x4)
#undef MSA_CMP
#define MSA_CMP_S(s, vs)                                                                 \
    MSA_FN vs __msa_ceq_##s(vs a, vs b) { return (vs)(a == b); }                         \
    MSA_FN vs __msa_clt_s_##s(vs a, vs b) { return (vs)(a < b); }                        \
    MSA_FN vs __msa_cle_s_##s(vs a, vs b) { return (vs)(a <= b); }                       \
    MSA_FN vs __msa_ceqi_##s(vs a, int32_t n) { return (vs)(a == __msa_fill_##s(n)); }   \
    MSA_FN vs __msa_clti_s_##s(vs a, int32_t n) { return (vs)(a < __msa_fill_##s(n)); }  \
    MSA_FN vs __msa_clei_s_##s(vs a, int32_t n) { return (vs)(a <= __msa_fill_##s(n)); }
MSA_CMP_S(b, v16i8)
MSA_CMP_S(h, v8i16)
MSA_CMP_S(w, v4i32)
MSA_CMP_S(d, v2i64)
#undef MSA_CMP_S

/* Shifts. The r forms round: they add the last bit shifted out. */
#define MSA_SHIFT(s, vs, vu, mask)                                                                    \
    MSA_FN vs __msa_sll_##s(vs a, vs b) { return (vs)((vu)a << ((vu)b & mask)); }                      \
    MSA_FN vs __msa_sra_##s(vs a, vs b) { return a >> (b & mask); }                                    \
    MSA_FN vs __msa_srl_##s(vs a, vs b) { return (vs)((vu)a >> ((vu)b & mask)); }                      \
    MSA_FN vs __msa_slli_##s(vs a, uint32_t n) { return __msa_sll_##s(a, __msa_fill_##s((int32_t)n)); } \
    MSA_FN vs __msa_srai_##s(vs a, uint32_t n) { return __msa_sra_##s(a, __msa_fill_##s((int32_t)n)); } \
    MSA_FN vs __msa_srli_##s(vs a, uint32_t n) { return __msa_srl_##s(a, __msa_fill_##s((int32_t)n)); } \
    MSA_FN vs __msa_srar_##s(vs a, vs b)                                                              \
    {                                                                                                 \
        vs n = b & mask;                                                                              \
        vs round = (a >> ((n - 1) & mask)) & 1 & (vs)(n != 0);                                        \
        return (a >> n) + round;                                                                      \
    }                                                                                                 \
    MSA_FN vs __msa_srlr_##s(vs a, vs b)                                                              \
    {                                                                                                 \
        vu n = (vu)b & mask;                                                                          \
        vu round = ((vu)a >> ((n - 1) & mask)) & 1 & (vu)(n != 0);                                    \
        return (vs)(((vu)a >> n) + round);                                                            \
    }                                                                                                 \
    MSA_FN vs __msa_srari_##s(vs a, uint32_t n) { return __msa_srar_##s(a, __msa_fill_##s((int32_t)n)); } \
    MSA_FN vs __msa_srlri_##s(vs a, uint32_t n) { return __msa_srlr_##s(a, __msa_fill_##s((int32_t)n)); }
MSA_SHIFT(b, v16i8, v16u8, 7)
MSA_SHIFT(h, v8i16, v8u16, 15)
MSA_SHIFT(w, v4i32, v4u32, 31)
MSA_SHIFT(d, v2i64, v2u64, 63)
#undef MSA_SHIFT

/* Clamp to n + 1 bits. */
MSA_FN v8i16 __msa_sat_s_h(v8i16 a, uint32_t n) { return __msa_max_s_h(__msa_min_s_h(a, __msa_fill_h((1 << n) - 1)), __msa_fill_h(-(1 << n))); }
MSA_FN v4i32 __msa_sat_s_w(v4i32 a, uint32_t n) { return __msa_max_s_w(__msa_min_s_w(a, __msa_fill_w((int32_t)((1u << n) - 1))), __msa_fill_w((int32_t)(0u - (1u << n)))); }
MSA_FN v8u16 __msa_sat_u_h(v8u16 a, uint32_t n) { return __msa_min_u_h(a, (v8u16)__msa_fill_h((int32_t)((2u << n) - 1))); }
MSA_FN v4u32 __msa_sat_u_w(v4u32 a, uint32_t n) { return __msa_min_u_w(a, (v4u32)__msa_fill_w((int32_t)((2u << n) - 1))); }

/* Even (E) and odd (O) elements widened to the next size. */
#define MSA_E(w, a, bits) ((w)(a) << bits >> bits)
#define MSA_O(w, a, bits) ((w)(a) >> bits)
#define MSA_WIDE(s, wide, narrow, bits)                                                                              \
    MSA_FN wide __msa_hadd_##s(narrow a, narrow b) { return MSA_O(wide, a, bits) + MSA_E(wide, b, bits); }            \
    MSA_FN wide __msa_hsub_##s(narrow a, narrow b) { return MSA_O(wide, a, bits) - MSA_E(wide, b, bits); }            \
    MSA_FN wide __msa_dotp_##s(narrow a, narrow b)                                                                   \
    {                                                                                                                \
        return MSA_E(wide, a, bits) * MSA_E(wide, b, bits) + MSA_O(wide, a, bits) * MSA_O(wide, b, bits);             \
    }                                                                                                                \
    MSA_FN wide __msa_dpadd_##s(wide d, narrow a, narrow b) { return d + __msa_dotp_##s(a, b); }                      \
    MSA_FN wide __msa_dpsub_##s(wide d, narrow a, narrow b) { return d - __msa_dotp_##s(a, b); }
#define MSA_WIDE_NO_DOTP(s, wide, narrow, bits)                                                                      \
    MSA_FN wide __msa_hadd_##s(narrow a, narrow b) { return MSA_O(wide, a, bits) + MSA_E(wide, b, bits); }            \
    MSA_FN wide __msa_hsub_##s(narrow a, narrow b) { return MSA_O(wide, a, bits) - MSA_E(wide, b, bits); }
MSA_WIDE(s_h, v8i16, v16i8, 8)
MSA_WIDE(u_h, v8u16, v16u8, 8)
MSA_WIDE(u_w, v4u32, v8u16, 16)
MSA_WIDE(s_d, v2i64, v4i32, 32)
MSA_WIDE(u_d, v2u64, v4u32, 32)
MSA_WIDE_NO_DOTP(s_w, v4i32, v8i16, 16)
MSA_FN v4i32 __msa_dotp_s_w(v8i16 a, v8i16 b) { return (v4i32)wasm_i32x4_dot_i16x8(MSA_V(a), MSA_V(b)); }
MSA_FN v4i32 __msa_dpadd_s_w(v4i32 d, v8i16 a, v8i16 b) { return d + __msa_dotp_s_w(a, b); }
MSA_FN v4i32 __msa_dpsub_s_w(v4i32 d, v8i16 a, v8i16 b) { return d - __msa_dotp_s_w(a, b); }
#undef MSA_WIDE
#undef MSA_WIDE_NO_DOTP
#undef MSA_E
#undef MSA_O

/* Q15 multiply without rounding; -1 * -1 saturates. */
MSA_FN v8i16 __msa_mul_q_h(v8i16 a, v8i16 b)
{
    v128_t lo = wasm_i32x4_shr(wasm_i32x4_extmul_low_i16x8(MSA_V(a), MSA_V(b)), 15);
    v128_t hi = wasm_i32x4_shr(wasm_i32x4_extmul_high_i16x8(MSA_V(a), MSA_V(b)), 15);
    return (v8i16)wasm_i16x8_narrow_i32x4(lo, hi);
}

/* Interleave and pack */
#define MSA_SHUF_B(a, b, ...) ((v16i8)__builtin_shufflevector((v16i8)(b), (v16i8)(a), __VA_ARGS__))
#define MSA_SHUF_H(a, b, ...) ((v8i16)__builtin_shufflevector((v8i16)(b), (v8i16)(a), __VA_ARGS__))
#define MSA_SHUF_W(a, b, ...) ((v4i32)__builtin_shufflevector((v4i32)(b), (v4i32)(a), __VA_ARGS__))
#define MSA_SHUF_D(a, b, ...) ((v2i64)__builtin_shufflevector((v2i64)(b), (v2i64)(a), __VA_ARGS__))
MSA_FN v16i8 __msa_ilvr_b(v16i8 a, v16i8 b) { return MSA_SHUF_B(a, b, 0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23); }
MSA_FN v16i8 __msa_ilvl_b(v16i8 a, v16i8 b) { return MSA_SHUF_B(a, b, 8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31); }
MSA_FN v16i8 __msa_ilvev_b(v16i8 a, v16i8 b) { return MSA_SHUF_B(a, b, 0, 16, 2, 18, 4, 20, 6, 22, 8, 24, 10, 26, 12, 28, 14, 30); }
MSA_FN v16i8 __msa_ilvod_b(v16i8 a, v16i8 b) { return MSA_SHUF_B(a, b, 1, 17, 3, 19, 5, 21, 7, 23, 9, 25, 11, 27, 13, 29, 15, 31); }
MSA_FN v16i8 __msa_pckev_b(v16i8 a, v16i8 b) { return MSA_SHUF_B(a, b, 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30); }
MSA_FN v16i8 __msa_pckod_b(v16i8 a, v16i8 b) { return MSA_SHUF_B(a, b, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31); }
MSA_FN v8i16 __msa_ilvr_h(v8i16 a, v8i16 b) { return MSA_SHUF_H(a, b, 0, 8, 1, 9, 2, 10, 3, 11); }
MSA_FN v8i16 __msa_ilvl_h(v8i16 a, v8i16 b) { return MSA_SHUF_H(a, b, 4, 12, 5, 13, 6, 14, 7, 15); }
MSA_FN v8i16 __msa_ilvev_h(v8i16 a, v8i16 b) { return MSA_SHUF_H(a, b, 0, 8, 2, 10, 4, 12, 6, 14); }
MSA_FN v8i16 __msa_ilvod_h(v8i16 a, v8i16 b) { return MSA_SHUF_H(a, b, 1, 9, 3, 11, 5, 13, 7, 15); }
MSA_FN v8i16 __msa_pckev_h(v8i16 a, v8i16 b) { return MSA_SHUF_H(a, b, 0, 2, 4, 6, 8, 10, 12, 14); }
MSA_FN v8i16 __msa_pckod_h(v8i16 a, v8i16 b) { return MSA_SHUF_H(a, b, 1, 3, 5, 7, 9, 11, 13, 15); }
MSA_FN v4i32 __msa_ilvr_w(v4i32 a, v4i32 b) { return MSA_SHUF_W(a, b, 0, 4, 1, 5); }
MSA_FN v4i32 __msa_ilvl_w(v4i32 a, v4i32 b) { return MSA_SHUF_W(a, b, 2, 6, 3, 7); }
MSA_FN v4i32 __msa_ilvev_w(v4i32 a, v4i32 b) { return MSA_SHUF_W(a, b, 0, 4, 2, 6); }
MSA_FN v4i32 __msa_ilvod_w(v4i32 a, v4i32 b) { return MSA_SHUF_W(a, b, 1, 5, 3, 7); }
MSA_FN v4i32 __msa_pckev_w(v4i32 a, v4i32 b) { return MSA_SHUF_W(a, b, 0, 2, 4, 6); }
MSA_FN v4i32 __msa_pckod_w(v4i32 a, v4i32 b) { return MSA_SHUF_W(a, b, 1, 3, 5, 7); }
MSA_FN v2i64 __msa_ilvr_d(v2i64 a, v2i64 b) { return MSA_SHUF_D(a, b, 0, 2); }
MSA_FN v2i64 __msa_ilvl_d(v2i64 a, v2i64 b) { return MSA_SHUF_D(a, b, 1, 3); }
#define __msa_ilvev_d __msa_ilvr_d
#define __msa_ilvod_d __msa_ilvl_d
#define __msa_pckev_d __msa_ilvr_d
#define __msa_pckod_d __msa_ilvl_d

/* Slide: drop the n low bytes of s and fill from the low bytes of d. */
#define __msa_sldi_b(d, s, n)                                                          \
    MSA_SHUF_B(d, s, (n) + 0, (n) + 1, (n) + 2, (n) + 3, (n) + 4, (n) + 5, (n) + 6,    \
               (n) + 7, (n) + 8, (n) + 9, (n) + 10, (n) + 11, (n) + 12, (n) + 13,      \
               (n) + 14, (n) + 15)

/* Shuffle within each group of four; two bits of n per element. */
#define __msa_shf_h(a, n)                                                              \
    MSA_SHUF_H(a, a, (n) & 3, ((n) >> 2) & 3, ((n) >> 4) & 3, ((n) >> 6) & 3,          \
               4 + ((n) & 3), 4 + (((n) >> 2) & 3), 4 + (((n) >> 4) & 3),              \
               4 + (((n) >> 6) & 3))
#define __msa_shf_w(a, n) \
    MSA_SHUF_W(a, a, (n) & 3, ((n) >> 2) & 3, ((n) >> 4) & 3, ((n) >> 6) & 3)
#define __msa_shf_b(a, n)                                                              \
    MSA_SHUF_B(a, a, (n) & 3, ((n) >> 2) & 3, ((n) >> 4) & 3, ((n) >> 6) & 3,          \
               4 + ((n) & 3), 4 + (((n) >> 2) & 3), 4 + (((n) >> 4) & 3), 4 + (((n) >> 6) & 3), \
               8 + ((n) & 3), 8 + (((n) >> 2) & 3), 8 + (((n) >> 4) & 3), 8 + (((n) >> 6) & 3), \
               12 + ((n) & 3), 12 + (((n) >> 2) & 3), 12 + (((n) >> 4) & 3), 12 + (((n) >> 6) & 3))

/* Two-register table lookup. A lane whose index has bit 6 or 7 set is zero. */
MSA_FN v16i8 __msa_vshf_b(v16i8 m, v16i8 s, v16i8 t)
{
    v128_t index = wasm_v128_and(MSA_V(m), wasm_i8x16_splat((int8_t)0xdf));
    return (v16i8)wasm_v128_or(wasm_i8x16_swizzle(MSA_V(t), index),
                               wasm_i8x16_swizzle(MSA_V(s), wasm_i8x16_sub(index, wasm_i8x16_splat(16))));
}
MSA_FN v16i8 __msa_sld_b(v16i8 d, v16i8 s, int32_t n)
{
    v16i8 index = (v16i8){0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15} + __msa_fill_b(n & 15);
    return __msa_vshf_b(index, d, s);
}
MSA_FN v8i16 __msa_vshf_h(v8i16 m, v8i16 s, v8i16 t)
{
    v8i16 zero = (v8i16)((m & 0xc0) != 0);
    v8i16 bytes = (m & 15) * 0x202 + 0x100;
    return (v8i16)__msa_vshf_b((v16i8)bytes, (v16i8)s, (v16i8)t) & ~zero;
}
MSA_FN v4i32 __msa_vshf_w(v4i32 m, v4i32 s, v4i32 t)
{
    v4i32 zero = (v4i32)((m & 0xc0) != 0);
    v4i32 bytes = (m & 7) * 0x4040404 + 0x3020100;
    return (v4i32)__msa_vshf_b((v16i8)bytes, (v16i8)s, (v16i8)t) & ~zero;
}

/* Count of leading one bits. */
MSA_FN v8i16 __msa_nloc_h(v8i16 a)
{
    v8i16 r;
    for (int i = 0; i < 8; i++)
        r[i] = (int16_t)__builtin_clz(((uint32_t)(uint16_t)~a[i] << 16) | 0x8000);
    return r;
}
MSA_FN v2i64 __msa_nloc_d(v2i64 a)
{
    v2i64 r;
    for (int i = 0; i < 2; i++)
        r[i] = a[i] == -1 ? 64 : __builtin_clzll(~(uint64_t)a[i]);
    return r;
}

/*
 * Unaligned scalar access. The kernels' own versions are MIPS inline assembly,
 * which the build cuts out. The stores end in a semicolon, as those do, because
 * some callers leave it off.
 */
#define MSA_SCALAR(elem, load, store)                                              \
    MSA_FN elem load(const void *p) { elem v; __builtin_memcpy(&v, p, sizeof(v)); return v; } \
    MSA_FN void store(elem v, void *p) { __builtin_memcpy(p, &v, sizeof(v)); }
MSA_SCALAR(uint16_t, msa_lh, msa_sh)
MSA_SCALAR(uint32_t, msa_lw, msa_sw)
MSA_SCALAR(uint64_t, msa_ld, msa_sd)
#undef MSA_SCALAR
#define LH(p) msa_lh(p)
#define LW(p) msa_lw(p)
#define LD(p) msa_ld(p)
#define SH(v, p) msa_sh((uint16_t)(v), p);
#define SW(v, p) msa_sw((uint32_t)(v), p);
#define SD(v, p) msa_sd((uint64_t)(v), p);

/* Kernels also use the compiler's names for a few of these. */
#define __builtin_msa_copy_s_h __msa_copy_s_h
#define __builtin_msa_copy_u_h __msa_copy_u_h
#define __builtin_msa_copy_s_w __msa_copy_s_w

#endif

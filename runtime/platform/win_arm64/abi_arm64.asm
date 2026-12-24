; Windows on ARM64: the call and hook thunks between Cinder's Windows-shaped detours and
; Phoenix's AArch64 Rust functions (platform/win_arm64/abi_arm64.h). Assembled by build.cmd arm64
; with armasm64 (MSVC has no inline assembly for ARM64).
;
; A Rust function that returns a large value writes it through x8 and takes its arguments from x0;
; the x64 code Cinder's hooks are written for passes that pointer as the first argument instead.
;   - sret thunk k:  called as fn(out, a0..a6)          -> x8 = out, x0..x6 = a0..a6, branch to
;                    cinder_sret_targets[k]  (calls into Phoenix keep the Windows shape)
;   - entry thunk k: entered by Phoenix as (x8 = out, x0..x6) -> x0 = out, x1..x7 = x0..x6, branch to
;                    cinder_entry_targets[k] (a hook's C detour gets the Windows shape)
;   - cinder_call_sret(fn, out, a0..a5): calls fn(a0..a5) with out in x8.
; Every thunk is a tail branch through x16 (IP0, free at a call boundary): no stack, no frame, so
; the unwinder treats it as a leaf and SEH, Rust panics and the return go straight to the caller.
; Each thunk is 12 instructions (48 bytes); abi_arm64.cpp indexes them by that size.

        AREA |.text|, CODE, READONLY, ALIGN=4
        IMPORT cinder_sret_targets
        IMPORT cinder_entry_targets
        EXPORT cinder_sret_thunks
        EXPORT cinder_entry_thunks
        EXPORT cinder_call_sret

        MACRO
        SRET_THUNK $k
        mov x8, x0
        mov x0, x1
        mov x1, x2
        mov x2, x3
        mov x3, x4
        mov x4, x5
        mov x5, x6
        mov x6, x7
        adrp x16, cinder_sret_targets
        add x16, x16, cinder_sret_targets
        ldr x16, [x16, #($k * 8)]
        br x16
        MEND

        MACRO
        ENTRY_THUNK $k
        mov x7, x6
        mov x6, x5
        mov x5, x4
        mov x4, x3
        mov x3, x2
        mov x2, x1
        mov x1, x0
        mov x0, x8
        adrp x16, cinder_entry_targets
        add x16, x16, cinder_entry_targets
        ldr x16, [x16, #($k * 8)]
        br x16
        MEND

        ALIGN 16
cinder_sret_thunks
        SRET_THUNK 0
        SRET_THUNK 1
        SRET_THUNK 2
        SRET_THUNK 3
        SRET_THUNK 4
        SRET_THUNK 5
        SRET_THUNK 6
        SRET_THUNK 7
        SRET_THUNK 8
        SRET_THUNK 9
        SRET_THUNK 10
        SRET_THUNK 11
        SRET_THUNK 12
        SRET_THUNK 13
        SRET_THUNK 14
        SRET_THUNK 15
        SRET_THUNK 16
        SRET_THUNK 17
        SRET_THUNK 18
        SRET_THUNK 19
        SRET_THUNK 20
        SRET_THUNK 21
        SRET_THUNK 22
        SRET_THUNK 23
        SRET_THUNK 24
        SRET_THUNK 25
        SRET_THUNK 26
        SRET_THUNK 27
        SRET_THUNK 28
        SRET_THUNK 29
        SRET_THUNK 30
        SRET_THUNK 31
        SRET_THUNK 32
        SRET_THUNK 33
        SRET_THUNK 34
        SRET_THUNK 35
        SRET_THUNK 36
        SRET_THUNK 37
        SRET_THUNK 38
        SRET_THUNK 39
        SRET_THUNK 40
        SRET_THUNK 41
        SRET_THUNK 42
        SRET_THUNK 43
        SRET_THUNK 44
        SRET_THUNK 45
        SRET_THUNK 46
        SRET_THUNK 47
        SRET_THUNK 48
        SRET_THUNK 49
        SRET_THUNK 50
        SRET_THUNK 51
        SRET_THUNK 52
        SRET_THUNK 53
        SRET_THUNK 54
        SRET_THUNK 55
        SRET_THUNK 56
        SRET_THUNK 57
        SRET_THUNK 58
        SRET_THUNK 59
        SRET_THUNK 60
        SRET_THUNK 61
        SRET_THUNK 62
        SRET_THUNK 63

        ALIGN 16
cinder_entry_thunks
        ENTRY_THUNK 0
        ENTRY_THUNK 1
        ENTRY_THUNK 2
        ENTRY_THUNK 3
        ENTRY_THUNK 4
        ENTRY_THUNK 5
        ENTRY_THUNK 6
        ENTRY_THUNK 7
        ENTRY_THUNK 8
        ENTRY_THUNK 9
        ENTRY_THUNK 10
        ENTRY_THUNK 11
        ENTRY_THUNK 12
        ENTRY_THUNK 13
        ENTRY_THUNK 14
        ENTRY_THUNK 15

cinder_call_sret
        mov x16, x0
        mov x8, x1
        mov x0, x2
        mov x1, x3
        mov x2, x4
        mov x3, x5
        mov x4, x6
        mov x5, x7
        br x16

        END

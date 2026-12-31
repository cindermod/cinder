#pragma once
// The options Phoenix opens a window with, on Linux. An opener hands over a closure: call(out, self, in) copies the
// default options and changes what it wants. The one Cinder has (symbol modal_opts_vtable_lea) sets a single byte. With
// it the window lies above all others: a profile opened from a plugin's window was drawn under that window's dark
// backdrop. Windows of Discord's that open others don't set it, so Cinder puts the byte back.
#include <cstddef>
#include <cstdint>
#include <cstring>

// The offset of the byte the closure at `code` sets: its only `mov byte ptr [reg + disp32], 1`. -1: not that code.
inline int modal_options_flag(const uint8_t* code, size_t size) {
    int found = -1;
    for (size_t i = 0; i + 7 <= size; i++) {
        if (code[i] != 0xC6 || (code[i + 1] & 0xF8) != 0x80 || code[i + 1] == 0x84 || code[i + 6] != 1) continue;
        int32_t at;
        memcpy(&at, code + i + 2, 4);
        if (at < 0x40 || at >= 0x400 || found >= 0) return -1;
        found = at;
    }
    return found;
}

using ModalOptionsFn = void* (*)(void* out, void* self, const void* in);
struct ModalOptionsVtable { void* drop; size_t size, align; ModalOptionsFn call; };   // a Rust closure that holds nothing

inline ModalOptionsFn g_modal_options_call = nullptr;
inline int g_modal_options_flag = -1;
inline void* modal_options_plain(void* out, void* self, const void* in) {
    const uint8_t was = ((const uint8_t*)in)[g_modal_options_flag];
    void* r = g_modal_options_call(out, self, in);
    ((uint8_t*)out)[g_modal_options_flag] = was;
    return r;
}

// The vtable to open with: Cinder's when the closure behind `phoenix` is the known one, else null.
inline const ModalOptionsVtable* modal_options_vtable(const ModalOptionsVtable* phoenix) {
    static const ModalOptionsVtable plain{nullptr, 0, 1, &modal_options_plain};
    if (!phoenix || phoenix->drop || phoenix->size || phoenix->align != 1 || !phoenix->call) return nullptr;
    uint8_t code[0x40];
    memcpy(code, (const void*)phoenix->call, sizeof code);
    // Only up to its return: the next function's code is behind it
    size_t size = 0;
    while (size < sizeof code && !(code[size] == 0xC3 && size && code[size - 1] >= 0x58 && code[size - 1] <= 0x5F)) size++;
    if (size == sizeof code) return nullptr;
    const int flag = modal_options_flag(code, size);
    if (flag < 0) return nullptr;
    g_modal_options_call = phoenix->call;
    g_modal_options_flag = flag;
    return &plain;
}

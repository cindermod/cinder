"""Struct offsets (fields) the runtime reads, found per build like functions are.

Phoenix's structs change between builds (on 2.0.101652 menu items gained 8 bytes, the settings
window moved fields, the gateway transport grew 0x10). The runtime must not read a fixed offset
on a build it was not checked on, so each offset it uses is found again in every build, from an
instruction that uses it:

    ANCHORS[name] = (function symbol, instruction address on the baseline build, what)

`what` is "disp" (the memory operand's displacement) or "imm" (the immediate). gen() turns each
anchor into a window of instructions around it, normalized (registers, displacements and
immediates dropped, so register reallocation and moved fields keep it matching), grown until it
is unique in the function, and writes native_fields.py. find() looks for that window in the
same function of another build and reads the operand there.

    python patcher/fields.py gen <baseline Discord.exe> <baseline vp-symbols.json>
    python patcher/fields.py check <Discord.exe> <vp-symbols.json>
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import capstone  # noqa: E402

# name: (function symbol, instruction RVA on the baseline build, "disp" | "imm")
ANCHORS = {
    # message context menu: the menu context's message pointer
    "menu_ctx_message": ("message_menu_item", 0x6c5c160, "disp"),       # mov rax, [rdi + 0x38]
    # channel list text rows: the sidebar item's channel id and its name (SmolStr); 101652 grew it
    "channel_item_id": ("channel_list_item", 0xffb9697, "disp"),        # mov rax, [rcx + 0x70]
    "channel_item_name": ("channel_list_item", 0xffb9a89, "disp"),      # lea rdx, [rbx + 0x28]
    # message row render: the row's message id (2.0.101652: +0x10)
    "row_message_id": ("click_row_render", 0xe464f69, "disp"),         # mov rdx, [rax + 0x7d0]
    # server list: RailView's item slice (ptr; len follows), 2.0.101652: +0x10
    "rail_items": ("ui_site_rail_item", 0x2a4ce7a, "disp"),            # mov rax, [rdx + 0x348]
    # chat pane: the composer's Entity<RichTextState> (2.0.101652: +0x18)
    "pane_composer": ("reset_composer", 0x6dfd681, "disp"),           # lea rdx, [rdi + 0x1830]
    # message text builder: MessageContentProps' message id (same on 2.0.101652)
    # reply preview props (reply_quote's out): the replied-to message id and the author name's
    # Arc<str> length (its pointer is the word before); the name pointer's own store is reordered
    # between builds, the length's is not
    "reply_ref_id": ("reply_quote", 0xad401b8, "disp"),               # mov [rbx + 0x18], r11
    "reply_author_name_len": ("reply_quote", 0xad4019a, "disp"),      # mov [rbx + 0x118], rcx
    # ShowAllMessageButtons: the hover bar props' extra button kinds (Vec<u8>: this is its pointer,
    # cap before, len after) and the delete-only flag
    "hover_bar_extra_kinds": ("hover_bar_render", 0xa11fdbd, "disp"),   # mov rax, [rsi + 0x20]
    "hover_bar_delete_only": ("hover_bar_render", 0xa11fd74, "disp"),   # cmp byte ptr [rcx + 0x4c], 0
    # CharacterCounter: the counter props as counter_render reads them
    "char_counter_remaining": ("char_counter_render", 0x670237b, "disp"),  # mov r14, [rsi + 8]
    "char_counter_max": ("char_counter_render", 0x67026aa, "disp"),     # mov r15, [rsi + 0x30]
    "char_counter_count": ("char_counter_render", 0x6702834, "disp"),   # sub r15, [rsi + 0x38]
    "char_counter_flair": ("char_counter_render", 0x670267e, "disp"),   # cmp byte ptr [rsi + 0x40], 0
    # ... and its upsell state byte, written only by counter_props (0xff: none)
    "char_counter_upsell": ("char_counter_props", 0xbdc9c95, "disp"),  # mov byte ptr [rbx + 0x28], sil
    # PinDMs: the DM sort key's flag and channel id, and dm_order_update's "changed" byte
    "dm_key_flag": ("dm_sort_key", 0xc604ae3, "disp"),                 # mov [rax + 0x10], r14b
    "dm_key_channel": ("dm_sort_key", 0xc604aee, "disp"),              # mov [rax + 0x18], rbx
    "dm_update_changed": ("dm_order_update", 0xaac92b6, "disp"),       # mov byte ptr [rax + 0x18], 8
    # BetterUploadButton: the chat pane view's Rc cell holding the "+" button's bounds, cloned
    # right after the button is keyed "ta-attach"
    "composer_plus_bounds": ("composer_render", 0x6e3ccfa, "disp"),     # mov r8, [rax + 0x410]
}

MAX_WINDOW = 12

# Windows taken by hand from later builds, for fields whose baseline window no longer matches
# because the code around it changed. Tried in order after the generated one; the first that
# matches exactly once gives the value.
ALT_WINDOWS = {
    # 2.0.101652: `mov rbx, rcx; mov rax, [rcx + 0xc8]; ...` at the builder's start
    "channel_item_id": [{"pattern": ["mov r, r", "mov r, qword ptr m", "mov qword ptr m, r", "mov byte ptr m, i"],
                         "at": 1, "what": "disp"}],
    # 2.0.101652: the name SmolStr cloned inline: `xor edi, edi; lea rdx, [rbx + 0x68]; cmp byte ptr [rbx + 0x68], 0x19`
    # (7 instructions: the 3 around the lea alone also match an unrelated site on 2.0.101321)
    "channel_item_name": [{"pattern": ["mov r, i", "jmp i", "xor r, r", "lea r, m", "cmp byte ptr m, i", "je i",
                                       "mov r, qword ptr m"], "at": 3, "what": "disp"}],
    # 2.0.101652: the lone `cmp byte ptr [rsi + 0x40], 0` fits 5 compares there; with the Nitro
    # line's string set up after it (`mov qword ptr [rcx + 8], 0x3e`), as on 2.0.101321
    "char_counter_flair": [{"pattern": ["mov r, r", "mov qword ptr m, r", "cmp byte ptr m, i", "je i", "lea r, m",
                                        "lea r, m", "mov qword ptr m, r", "mov qword ptr m, i"], "at": 2, "what": "disp"}],
    # 2.0.101989: the render reads the kind and the remaining count up front (`mov ecx, [rcx];
    # mov rbx, [rsi + 8]`) and only then tests the kind
    # canary 2.0.102220: the same with `add rdi, 0x10` in front instead of a lea
    "char_counter_remaining": [{"pattern": ["lea r, m", "mov r, dword ptr m", "mov r, qword ptr m",
                                            "movupd r, xmmword ptr m"], "at": 2, "what": "disp"},
                               {"pattern": ["add r, i", "mov r, dword ptr m", "mov r, qword ptr m",
                                            "movupd r, xmmword ptr m"], "at": 2, "what": "disp"},
                               # canary 2.0.102335: what comes with the props are two words now, not a struct
                               {"pattern": ["mov r, r", "mov r, r", "add r, i", "mov r, dword ptr m", "mov r, qword ptr m",
                                            "mov qword ptr m, r"], "at": 4, "what": "disp"}],
    # 2.0.101652: counter_state inlined, the props stored field by field
    "char_counter_upsell": [{"pattern": ["mov qword ptr m, r", "mov qword ptr m, r", "mov byte ptr m, r",
                                         "mov qword ptr m, r", "mov qword ptr m, r", "mov byte ptr m, r"],
                             "at": 2, "what": "disp"}],
    # 2.0.101652: the key is stored through the out register itself, then `mov rax, rsi`
    "dm_key_channel": [{"pattern": ["mov byte ptr m, r", "mov qword ptr m, r", "mov qword ptr m, r",
                                    "mov qword ptr m, r", "mov r, r"], "at": 3, "what": "disp"}],
    # canary 2.0.102219 keeps the row in a register (no reload before the read)
    "row_message_id": [{"pattern": ["xor r, r", "mov r, qword ptr m", "mov r, qword ptr m", "mov r, i",
                                    "mov byte ptr m, r", "mov byte ptr m, r"], "at": 2, "what": "disp"}],
    # 2.0.101652 keeps the view in a register (no reload before the read): the window after it
    "composer_plus_bounds": [{"pattern": ["mov r, qword ptr m", "inc qword ptr m", "je i", "mov byte ptr m, i",
                                          "lea r, m", "lea r, m", "call i"], "at": 0, "what": "disp"},
                             # canary 2.0.102335: many drop flags are set there, all from one register
                             {"pattern": ["call i", "nop ", "mov r, qword ptr m", "inc qword ptr m", "je i", "mov r, i",
                                          "mov byte ptr m, r", "mov byte ptr m, r"], "at": 2, "what": "disp"}],
}

_MEM = re.compile(r"\[[^\]]*\]")
_IMM = re.compile(r"\b0x[0-9a-f]+\b|\b\d+\b")
_REG = re.compile(r"\b(r[a-z0-9]+|e[a-z]{2}|[a-d][lh]|[sd]il?|[bs]pl?|xmm\d+|ymm\d+)\b")


def norm(ins):
    ops = _MEM.sub("m", ins.op_str)
    ops = _IMM.sub("i", ops)
    ops = _REG.sub("r", ops)
    return ins.mnemonic + " " + ops


def _cs():
    cs = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
    cs.detail = True
    return cs


def _function(img, P, rva):
    try:
        b, e = img.func_of(rva)
    except P.PatchError:
        # a leaf without unwind info: up to its first ret
        b, e = rva, rva + 0x400
    off = img.rva_to_off(b)
    ins = list(_cs().disasm(bytes(img.data[off:off + (e - b)]), b))
    if e - b == 0x400:
        for k, x in enumerate(ins):
            if x.mnemonic == "ret":
                ins = ins[:k + 1]
                break
    return ins


def _operand(ins, what):
    for op in ins.operands:
        if what == "disp" and op.type == capstone.x86.X86_OP_MEM:
            return op.mem.disp
        if what == "imm" and op.type == capstone.x86.X86_OP_IMM:
            return op.imm
    return None


def _count(seq, window):
    n = len(window)
    return [i for i in range(len(seq) - n + 1) if seq[i:i + n] == window]


def make(img, P, func, at, what):
    """The spec for the instruction at `at` in the function starting at `func`."""
    ins = _function(img, P, func)
    idx = [k for k, x in enumerate(ins) if x.address == at]
    if not idx:
        raise P.PatchError(f"{at:#x} is not an instruction of {func:#x}")
    i = idx[0]
    value = _operand(ins[i], what)
    if value is None:
        raise P.PatchError(f"{at:#x} ({ins[i].mnemonic} {ins[i].op_str}) has no {what} operand")
    seq = [norm(x) for x in ins]
    # grow the window around i, alternating after and before, until it is unique
    lo, hi = i, i + 1
    while True:
        if len(_count(seq, seq[lo:hi])) == 1:
            return {"pattern": seq[lo:hi], "at": i - lo, "what": what, "value": value}
        if hi - lo >= MAX_WINDOW:
            raise P.PatchError(f"no unique window of {MAX_WINDOW} instructions around {at:#x}")
        if (hi - lo) % 2 and hi < len(seq):
            hi += 1
        elif lo > 0:
            lo -= 1
        elif hi < len(seq):
            hi += 1
        else:
            raise P.PatchError(f"no unique window around {at:#x}")


def find(img, P, func, spec):
    ins = _function(img, P, func)
    seq = [norm(x) for x in ins]
    hits = _count(seq, spec["pattern"])
    if len(hits) != 1:
        raise P.PatchError(f"window matched {len(hits)} times")
    v = _operand(ins[hits[0] + spec["at"]], spec["what"])
    if v is None:
        raise P.PatchError("no operand")
    return v


# A function a field is read from, and the one that replaced it on a later build (same code around
# the field): 2.0.101989's message menu builder takes its entry by reference but reads the
# context as 2.0.101652's does.
FUNC_ALIASES = {"message_menu_item": "message_menu_entry_item"}


def fields(img, syms):
    """{name: value} for every field whose window is found; errors as (name, why)."""
    import phxpatch as P
    try:
        from native_fields import FIELDS
    except ImportError:
        return {}, []
    out, errors = {}, []
    for name, spec in FIELDS.items():
        s = syms.get(spec["func"]) or syms.get(FUNC_ALIASES.get(spec["func"], ""))
        if not s:
            errors.append((name, f"function {spec['func']} not found"))
            continue
        why = None
        for sp in [spec] + ALT_WINDOWS.get(name, []):
            try:
                out[name] = find(img, P, s["rva"], sp)
                break
            except P.PatchError as e:
                why = why or str(e)
            except Exception as e:
                why = why or P.failed(e)
        else:
            errors.append((name, why))
    # Values phxpatch works out from code rather than from one instruction's operand.
    for name, fn in getattr(P, "DERIVED_FIELDS", {}).items():
        try:
            out[name] = fn(img)
        except P.FieldDefault:
            pass   # the runtime's default is right on this build
        except P.PatchError as e:
            errors.append((name, str(e)))
        except Exception as e:
            errors.append((name, P.failed(e)))
    return out, errors


def _load_syms(path):
    return {k: {"rva": v["rva"] if isinstance(v["rva"], int) else int(v["rva"], 16)}
            for k, v in json.load(open(path))["symbols"].items()}


def gen(exe, syms_path):
    import hashlib
    import phxpatch as P
    img = P.Image(exe)
    syms = _load_syms(syms_path)
    out = {}
    for name, (func, at, what) in ANCHORS.items():
        spec = make(img, P, syms[func]["rva"], at, what)
        spec["func"] = func
        out[name] = spec
        print(f"{name}: {func} {at:#x} -> {spec['value']:#x}, {len(spec['pattern'])} instructions")
    sha = hashlib.sha256(bytes(img.data)).hexdigest()
    lines = ['"""Generated by fields.py gen: do not edit by hand."""', "",
             f"GENERATED_FOR = {sha!r}", "", "FIELDS = {"]
    for name, spec in out.items():
        lines.append(f"    {name!r}: {spec!r},")
    lines.append("}")
    open(os.path.join(HERE, "native_fields.py"), "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")
    # every field must come back with its own value on the build it was made from
    import importlib
    import native_fields
    importlib.reload(native_fields)
    got, errors = fields(img, syms)
    bad = [n for n, s in out.items() if got.get(n) != s["value"]] + [n for n, _ in errors]
    print("CHECK FAILED: " + ", ".join(bad) if bad else f"wrote {len(out)} fields")


def check(exe, syms_path):
    import phxpatch as P
    img = P.Image(exe)
    got, errors = fields(img, _load_syms(syms_path))
    try:
        from native_fields import FIELDS
    except ImportError:
        FIELDS = {}
    for name in FIELDS:
        if name in got:
            base = FIELDS[name]["value"]
            print(f"{name}: {got[name]:#x}" + ("" if got[name] == base else f" (was {base:#x})"))
    for name, why in errors:
        print(f"{name}: NOT FOUND ({why})")


if __name__ == "__main__":
    {"gen": gen, "check": check}[sys.argv[1]](*sys.argv[2:4])

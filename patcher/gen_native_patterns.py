"""Generates patcher/native_patterns.py: byte patterns for the Phoenix functions Cinder's native
settings pages call (runtime/ui/native_page.cpp, kFns).

Each pattern is the start of the function with every part that moves between builds masked out
(rel32 call/jmp/jcc targets, RIP-relative displacements), made just long enough to match one
function start only. phxpatch.py looks the patterns up on each new Discord build, so the native
pages keep working as long as those functions are compiled the same way; when one is not found,
the runtime falls back to its fixed table and then to the empty page.

Run against the build the fixed RVAs were read from (the symbol map next to it gives the
addresses of the symbols phxpatch scans for; they get patterns too, as a fast path):
    python patcher/gen_native_patterns.py sandbox-phx/Discord.exe [sandbox-phx/vp-symbols.json]
"""
import os
import sys

from capstone import CS_ARCH_X86, CS_MODE_64, Cs
from capstone.x86 import X86_OP_MEM, X86_REG_RIP

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import json  # noqa: E402
import phxpatch  # noqa: E402
from phxpatch import Image, call_target, find_pattern, rip_data, same_code  # noqa: E402

# name in vp-symbols.json -> RVA on 2.0.101321 (same list as kFns in native_page.cpp)
FUNCS = {
    "ui_div": 0x9df0510, "ui_flex": 0x9e16740, "ui_flex_col": 0x9e16ae0, "ui_gap": 0x94dd3f0,
    "ui_child_div": 0x9d6a570, "ui_child_str": 0x9d6a600,
    "ui_div_into_any": 0x9cd5020, "ui_switch_new": 0xcf20c8e, "ui_switch_label": 0x1fe1f4,
    "ui_switch_description": 0x1fe050, "ui_switch_row": 0x227776, "ui_alloc_or_oom": 0x14f126,
    "ui_gpui_wndproc": 0xd4361f0, "ui_items_center": 0x9a68ea0, "ui_child_any": 0x9a432b0,
    "ui_button_new": 0x84898bf, "ui_child_button": 0x8702b00, "ui_select_new": 0xd173465,
    "ui_select_label": 0xd173c4b, "ui_select_option_new": 0x78a57d7, "ui_select_options": 0xd1740a3,
    "ui_select_value": 0xd173e4d, "ui_select_into_any": 0x937be50, "ui_field_state_new": 0x5c2b8bc,
    "ui_text_input_new": 0x8f83040, "ui_text_input_placeholder": 0x6679e5b, "ui_child_text_input": 0xd1bb565,
    "ui_style_mut": 0x9e02830,
    # themes (runtime/ui/themes.cpp)
    "theme_current": 0x9570d30, "theme_resolve": 0x9570220, "theme_rebuild_derived": 0x95b9940,
    "app_refresh_windows": 0x9b8b9f0, "theme_builtin": 0xc0555f3, "ui_entity_map_get": 0x9b5a4a0, "ui_field_state_text": 0x952f3f0, "ui_deferred_into_any": 0x9e47dc0,
    "ui_update_entity": 0x9b8cef0, "ui_field_set_value_call": 0x45a7a10,
    # message clicks (runtime/ui/click_actions.cpp)
    # (the edit/reply handlers are 2 of 52 identical-looking command handlers and the listener push has
    # 2 copies: a pattern cannot tell them apart, so those stay on the fixed addresses in click_actions.cpp)
    "click_row_render": 0xe464865, "click_hitbox_is_hovered": 0x9b92300, "click_msg_command_mods": 0x6d811c5,
    # message decorations (runtime/ui/message_header.cpp)
    "header_time_build": 0x6b6c75e,
    "submit_classify": 0xf1349a4,
    # role colours (runtime/ui/role_colors.cpp)
    "voice_user_row": 0x543b515,
    "voice_name_leaf": 0x512b016,
    # message header author name (runtime/ui/message_header.cpp)
    "header_author_name": 0x6b620b8,
    # user, channel, group DM and server menus (runtime/ui/nav_menus.cpp)
    "menu_user_build": 0x152e280, "menu_user_collect": 0x152dd21, "menu_channel_build": 0x40485e5,
    "menu_gdm_build": 0x2f63540, "menu_finish": 0x71ec47d, "menu_item_new_u64": 0x4005850,
    "menu_items_push": 0x403a8cb, "menu_guild_build": 0x740398b, "menu_guild_finish": 0x7402650,
    "menu_guild_click": 0x740290e, "menu_guild_item_new": 0x828488b, "menu_guild_items_push": 0x73fc2d0,
    # the emoji picker's menu, a builder-chain menu (runtime/ui/nav_menus.cpp)
    # workspace hooks (runtime/ui/modal.cpp, nav_menus.cpp; phxpatch confirms them in the hook table)
    "modal_open_fn": 0x649d330, "modal_close_fn": 0x649b6e0, "context_menu_open_fn": 0x649b810,
    "modal_opts_user": 0x1cb074,
    # VolumeBooster (runtime/plugins/volumeBooster), role text colour, native page spacing
    "slider_new": 0x8aa4840, "volume_to_slider_position": 0x8380e5f, "role_text_color": 0x9648280,
    "ui_spacing": 0xd90866c,
    "menu_emoji_build": 0x350bb0e, "menu_chain_item_new": 0x83e539d, "menu_chain_icon": 0x8875780,
    "menu_chain_set_click": 0x33df0ee, "menu_chain_push": 0x83e6031, "rc_alloc": 0x64345c,
    # the role menu (runtime/ui/nav_menus.cpp)
    "menu_role_item": 0x13d0c9a, "menu_role_open": 0x10c058c,
    "menu_profile_actions_build": 0x151bde0, "user_profile_open": 0x8355bfe,
    "menu_search_result_build": 0xa8c180,
    # channel list names (runtime/ui/channel_list.cpp)
    "channel_list_label": 0x3fea2db, "channel_list_item": 0xffb964e,
    # DM list decorators (runtime/ui/dm_row.cpp)
    "dm_row_render": 0x162db85,
    # CharacterCounter, ShowAllMessageButtons (runtime/plugins/*)
    "smolstr_new": 0xaefc9a9, "char_counter_state": 0xbdc9d4d, "char_counter_render": 0x670234f,
    "hover_bar_render": 0xa11fd35, "relative_time_bucket": 0xc067227,
    "profile_roles_count": 0xcb11fce, "profile_roles_section": 0x12033fd,
    "rtc_panel_text": 0x82506fe, "rtc_status_label": 0xc1b1b80,
    "emoji_query": 0xe4b590e,
    "reply_quote": 0xad3f4b3,
    "member_row_a": 0xbd8f440, "member_row_b": 0xbd93a0b, "member_row_c": 0xf4dd4f9,
    # toasts (runtime/core/toast.cpp)
    "toast_show": 0x82c6dc7, "paint_svg": 0x9bd7970,
    # notices (runtime/core/notice.cpp)
    "shown_notice_get": 0x72e0f72, "shown_notice_dismiss_click": 0x65d4660, "string_clone": 0x9cafef0,
    "shown_notice_set": 0x72e0ee1, "shown_notice_clear": 0x72e10c0, "message_notice_new": 0x64b5ede,
    # plugin element sites (runtime/ui/ui_inject.cpp)
    "ui_site_rail_item": 0x2a4ce1b, "ui_site_account_panel": 0x663d229, "ui_site_typing": 0x6e6d3e8,
    "ui_site_chatbar_gift": 0x1d26520, "ui_site_chatbar_gif": 0x3507e60, "ui_site_chatbar_sticker": 0x3509810,
    "ui_site_chatbar_emoji": 0x3508a20, "ui_site_chatbar_apps": 0x495bd40, "ui_site_chatbar_send": 0x6984930,
    # Entity<RichTextState>::read, the message box text for DraftStore (runtime/ui/ui_inject.cpp)
    "entity_read_rich_text": 0x6d5b72a,
    # ui/modal.cpp: the Workspace lookup every workspace action uses, and the modal key constructor
    "workspace_lookup": 0x697fcd6, "smol_str_new": 0xaefc9a9,
    # writing the message box (insertTextIntoChatInputBox): RichTextState::set_text, and the
    # weak entity clone / drop a Context<RichTextState> needs
    "rich_text_set_text": 0x6690f59, "entity_handle_clone": 0x9b656e0, "entity_weak_drop": 0x1596910,
    "composer_plus_clicked": 0x6e2a6a5, "composer_render": 0x6e371d5,
    "dm_sort_key": 0xc604810, "dm_order_update": 0xaac8790, "dm_order_rebuild": 0xaac9bb0,
    # ui/composer.cpp: the "/" command picker's Enter; plugins/spotifyCrack: the auto-pause task's poll
    "autocomplete_enter": 0x69a40a0, "spotify_auto_pause_poll": 0xf8c0c20,
    # core/inline_icons.cpp: Window::paint_image, images in element trees
    "paint_image": 0x9bbbfd0,
}
MIN_LEN, MAX_LEN = 24, 1024


def masked(img, rva, length):
    """Bytes of the function at rva with build-dependent fields masked (None)."""
    off = img.rva_to_off(rva)
    raw = bytes(img.data[off:off + length + 16])
    cs = Cs(CS_ARCH_X86, CS_MODE_64)
    cs.detail = True
    out = list(raw[:length])
    for ins in cs.disasm(raw, rva):
        at = ins.address - rva
        if at >= length:
            break
        for op in ins.operands:
            if op.type == X86_OP_MEM and op.mem.base == X86_REG_RIP and ins.disp_size:
                for k in range(ins.disp_offset, ins.disp_offset + ins.disp_size):
                    if at + k < length:
                        out[at + k] = None
        if ins.mnemonic in ("call", "jmp") or (ins.mnemonic.startswith("j") and ins.size >= 5):
            if ins.size >= 5 and ins.bytes[0] in (0xE8, 0xE9, 0x0F):
                for k in range(ins.size - 4, ins.size):
                    if at + k < length:
                        out[at + k] = None
    return out


def to_text(pat):
    return " ".join("??" if b is None else f"{b:02x}" for b in pat)


def differing_calls(img, rva, hits, length):
    """{offset: target} of calls in our function whose target differs in some other hit."""
    out = {}
    for ins in img.disasm(rva, rva + length):
        if ins.bytes[0] == 0xE8:
            off = ins.address - rva
            t = call_target(img, ins.address)
            if any(call_target(img, h + off) != t for h in hits if h != rva):
                out[off] = t
    return out


class Solver:
    """Finds the shortest pattern (plus call/data pins) that picks out each function."""

    def __init__(self, img):
        self.img = img
        self.funcs = dict(FUNCS)
        self.done = {}        # name -> spec
        self.failed = set()
        self.busy = set()     # names being solved (cycle guard)

    def name_for(self, rva):
        for k, v in self.funcs.items():
            if v == rva:
                return k
        name = f"ui_aux_{rva:x}"
        self.funcs[name] = rva
        return name

    def solve(self, name):
        if name in self.done:
            return self.done[name]
        if name in self.failed or name in self.busy:
            return None
        self.busy.add(name)
        try:
            spec = self._solve(name, self.funcs[name])
        finally:
            self.busy.discard(name)
        if spec is None:
            self.failed.add(name)
        else:
            self.done[name] = spec
        return spec

    def _solve(self, name, rva):
        img = self.img
        try:
            b, e = img.func_of(rva)
        except Exception:   # leaf function: no .pdata; its body runs to the first ret
            e = next(i.address + i.size for i in img.disasm(rva, rva + MAX_LEN) if i.mnemonic == "ret")
            for n in range(min(MIN_LEN, e - rva), e - rva + 1, 4):
                pat = to_text(masked(img, rva, n))
                if find_pattern(img, pat, limit=2, leaf=True) == [rva]:
                    return {"pattern": pat, "leaf": True}
            return None
        if b != rva:
            sys.exit(f"{name}: {rva:#x} is not a function start ({b:#x})")
        top = min(MAX_LEN, e - b)
        for n in sorted(set(list(range(min(MIN_LEN, top), min(top, 256), 8)) + list(range(256, top, 64)) + [top])):
            pat = to_text(masked(img, rva, n))
            hits = find_pattern(img, pat, limit=4096)
            if hits == [rva] or (rva in hits and n >= top and same_code(img, hits)):
                return pat
            if n >= top and rva in hits:
                return self.pin(rva, pat, hits, n)
        return None

    def resolve(self, name):
        """Every address phxpatch.pattern_copies would give for name's spec (identical copies
        included): a call pin on name accepts a call to any of them."""
        spec = self.done[name]
        if isinstance(spec, str):
            spec = {"pattern": spec}
        hits = find_pattern(self.img, spec["pattern"], limit=4096, leaf=spec.get("leaf", False))
        for off, other in spec.get("calls", {}).items():
            want = set(self.resolve(other))
            hits = [h for h in hits if call_target(self.img, h + int(off)) in want]
        for off, data in spec.get("data", {}).items():
            hits = [h for h in hits if rip_data(self.img, h + int(off)) == data]
        return hits

    def unique(self, rva, left):
        return rva in left and (left == [rva] or same_code(self.img, left))

    def pin(self, rva, pat, hits, n):
        """Twins with the same bytes: tell them apart by where their calls land (on functions
        that can themselves be found) or by the data their RIP operands point at."""
        img = self.img
        diff = differing_calls(img, rva, hits, n)
        known = sorted(diff, key=lambda o: (self.name_for(diff[o]) not in self.done and diff[o] not in FUNCS.values(), o))
        calls, left = {}, list(hits)
        for off in known:
            if self.unique(rva, left):
                break
            t = diff[off]
            other = self.name_for(t)
            if self.solve(other) is None:
                continue
            # The runtime accepts a call to any copy of `other`, so narrow the same way.
            want = set(self.resolve(other))
            narrowed = [h for h in left if call_target(img, h + off) in want]
            if len(narrowed) == len(left):
                continue
            calls[off], left = other, narrowed
        data = {}
        if not self.unique(rva, left):
            for ins in img.disasm(rva, rva + n):
                o = ins.address - rva
                d = rip_data(img, ins.address)
                if d and any(rip_data(img, h + o) != d for h in left if h != rva):
                    data[o] = d
                    left = [h for h in left if rip_data(img, h + o) == d]
                    if self.unique(rva, left):
                        break
        if not self.unique(rva, left):
            return None
        spec = {"pattern": pat}
        if calls:
            spec["calls"] = calls
        if data:
            spec["data"] = data
        return spec


def near_pin(img, solver, name):
    """Last resort for a function whose pattern also fits copies that cannot be told apart: pin it
    at its distance from the nearest found function (a sibling method of the same impl, emitted
    next to it). The pattern must still match exactly there, so a moved function is refused."""
    rva = FUNCS[name]
    b, e = img.func_of(rva)
    pat = to_text(masked(img, rva, min(MAX_LEN, e - b)))
    best = None
    for other, spec in solver.done.items():
        if other == name or other.startswith("ui_aux_") or (isinstance(spec, dict) and "near" in spec):
            continue
        delta = rva - FUNCS[other]
        if abs(delta) <= 0x4000 and (best is None or abs(delta) < abs(best[1])):
            best = (other, delta)
    if not best:
        return None
    return {"pattern": pat, "near": {"symbol": best[0], "delta": best[1]}}


def legacy_symbols(map_path):
    """Symbols phxpatch finds with its own code scans, at their addresses in a symbol map those
    scans produced (vp-symbols.json of the same build). Their patterns only make the lookup fast:
    phxpatch still runs the scan when a pattern finds nothing."""
    syms = json.load(open(map_path))["symbols"]
    own = {n for n, _, _ in phxpatch.SYMBOLS if n not in phxpatch.PATTERNS or n in phxpatch.FAST_PATTERNS}
    # Derived symbols (data, instructions inside a function, or a pattern hit confirmed another
    # way) get no pattern of their own.
    own -= set(FUNCS) | {"theme_tokens_json", "modal_open", "modal_close", "context_menu_open",
                         "modal_opts_vtable_lea", "chat_pane_type_id"}
    return {n: (v["rva"] if isinstance(v["rva"], int) else int(v["rva"], 16)) for n, v in syms.items() if n in own}


def main():
    exe = sys.argv[1] if len(sys.argv) > 1 else "sandbox-phx/Discord.exe"
    img = Image(exe)
    legacy = legacy_symbols(sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(exe), "vp-symbols.json"))
    FUNCS.update(legacy)
    solver = Solver(img)
    missing = []
    for name in FUNCS:
        try:
            spec = solver.solve(name)
        except (StopIteration, phxpatch.PatchError) as e:
            if name not in legacy:
                raise
            spec = None   # not a function start (data, or code without .pdata): scan only
            solver.failed.add(name)
            solver.busy.discard(name)
        if spec is None:
            try:
                spec = near_pin(img, solver, name)
            except (StopIteration, phxpatch.PatchError):
                if name not in legacy:
                    raise
                spec = None
            if spec:
                solver.done[name] = spec
        if spec is None:
            missing.append(name)
            print(f"{name}: NO PATTERN" + (" (phxpatch scans for it)" if name in legacy else " (the runtime uses its fixed table for it)"))
            continue
        pat = spec["pattern"] if isinstance(spec, dict) else spec
        print(f"{name}: {len(pat.split())} bytes" + (" (pinned)" if isinstance(spec, dict) and ("calls" in spec or "data" in spec) else ""))
    # Only what the patterns need: requested functions plus aux functions some pin refers to.
    used = set(FUNCS)
    for spec in list(solver.done.values()):
        if isinstance(spec, dict):
            used |= set(spec.get("calls", {}).values())
    # What each function references (source files of its panic Locations, string literals): a
    # pattern hit on another build must share one of them (phxpatch.pattern_copies).
    for name in list(solver.done):
        refs = sorted(phxpatch.func_refs(img, solver.funcs[name]), key=lambda r: (not r.startswith("L:"), r))[:8]
        if refs:
            spec = solver.done[name]
            spec = dict(spec) if isinstance(spec, dict) else {"pattern": spec}
            spec["refs"] = refs
            solver.done[name] = spec
    lines = ['"""Generated by gen_native_patterns.py: do not edit by hand."""', "", "PATTERNS = {"]
    for name, v in solver.done.items():
        if name in used:
            lines.append(f"    {name!r}: {v!r},")
    lines.append("}")
    fast = sorted(n for n in legacy if n in solver.done)
    lines += ["", "# Symbols phxpatch also finds by scanning: their patterns only speed the lookup up,",
              "# and only on the exe they were generated from (on other builds the scan decides).",
              "FAST = {" + ", ".join(repr(n) for n in fast) + "}",
              f"GENERATED_FOR = {phxpatch.image_sha256(img)!r}   # sha256 of {os.path.basename(exe)}"]
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "native_patterns.py")
    open(path, "w", newline="\n").write("\n".join(lines) + "\n")
    print("wrote", path)
    # Check the file as phxpatch reads it: every pattern must resolve to its function here.
    import importlib
    import native_patterns
    importlib.reload(native_patterns)
    phxpatch.PATTERNS = native_patterns.PATTERNS
    img.__dict__.pop("_native_cache", None)
    bad = []
    for name in native_patterns.PATTERNS:
        try:
            hits = phxpatch.pattern_copies(img, name)
            if solver.funcs[name] not in hits:
                bad.append(f"{name}: resolves to {hits[0]:#x}, not {solver.funcs[name]:#x}")
        except phxpatch.PatchError as e:
            bad.append(f"{name}: {e}")
    for line in bad:
        print("CHECK FAILED", line)
    if missing:
        print(f"{len(missing)} without a pattern:", ", ".join(missing))


if __name__ == "__main__":
    main()

"""phxpatch._takes_at_most: a function with more arguments than the runtime's hook passes on stays out of
the map, whether its scan, its pattern or an anchor rule found it.

On code made up here. Run with `python -m pytest patcher/tests` or `python patcher/tests/test_hook_args.py`.
"""
import os, re, sys
from collections import namedtuple

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch as P  # noqa: E402

I = namedtuple("I", "address mnemonic op_str")
F = 0x1000


class Image:
    """One function that reads its arguments up to number `args` (None: without an rbp frame)."""
    is_elf, data = False, bytes(0x2000)

    def __init__(self, args):
        code = ["push rbp", "sub rsp, 0x100"] + ([] if args is None else ["lea rbp, [rsp + 0x80]"]) + ["nop"] * 16
        # argument n is at entry rsp + 8 * n; rbp is 0x88 below that rsp here
        code += [f"mov rax, qword ptr [rbp + {0x88 + 8 * n:#x}]" for n in range(5, (args or 4) + 1)] + ["ret"]
        self.code = [I(F + k, *line.partition(" ")[::2]) for k, line in enumerate(code)]

    def func_of(self, rva):
        return F, F + len(self.code)

    def disasm(self, beg, end):
        return self.code

    def rva_to_off(self, rva):
        return rva


def counted(*lines):
    img = Image(None)
    img.code = [I(F + k, *line.partition(" ")[::2]) for k, line in enumerate(lines)]
    return P._stack_args(img, F)


FRAME = ["push rbp", "push rsi", "sub rsp, 0x100", "lea rbp, [rsp + 0x80]"]   # entry rsp is rbp + 0x90
REST = ["nop"] * 20


def test_arguments_read_right_after_the_prologue():
    fifth = "mov rax, qword ptr [rbp + 0xb8]"
    assert counted(*FRAME, fifth, *REST, "ret") == 5
    assert counted(*FRAME, *REST, fifth, "ret") == 5
    assert counted(*FRAME, "mov al, byte ptr [rbp + 0xd0]", fifth, *REST, "ret") == 8
    assert counted(*FRAME, "mov rax, qword ptr [rbp + 0xb0]", *REST, "ret") == 4   # r9's own place
    assert counted(*FRAME, fifth, "ret") == 5                                      # a short function


def test_a_large_frame():
    start = ["push rbp", "mov eax, 0x1100", "call 0x5000", "sub rsp, rax", "lea rbp, [rsp + 0x80]"]
    assert counted(*start, "mov rax, qword ptr [rbp + 0x10b8]", *REST, "ret") == 6
    # a number in eax alone is no frame
    assert counted("push rbp", "mov eax, 0x1100", "lea rbp, [rsp + 0x80]", *REST, "ret") is None


def test_a_function_without_rbp():
    assert counted("push rsi", "sub rsp, 0x20", "mov rax, qword ptr [rsp + 0x58]", "ret") == 6
    assert counted("mov rax, qword ptr [rsp + 0x28]", "ret") == 5
    assert counted("push rsi", "sub rsp, 0x20", "mov rax, qword ptr [rsp + 0x20]", "ret") == 4
    assert counted("push rsi", "sub rsp, 0x20", "mov rax, qword ptr [rsp + 0x58]", *REST, "ret") is None


def in_the_map(name, args, scan_finds=True):
    def scan(img):
        if not scan_finds:
            raise P.PatchError("not found")
        return F
    put = {"SYMBOLS": [(name, scan, "discord.exe")], "file_key": lambda img: "discord.exe",
           "_anchor": lambda img, name: (F, None)}
    saved = {k: getattr(P, k) for k in put}
    try:
        for k, v in put.items():
            setattr(P, k, v)
        out, errors = P.symbols(Image(args))
    finally:
        for k, v in saved.items():
            setattr(P, k, v)
    assert name in out or errors[0][0] == name
    return name in out


def test_the_channel_row():
    for scan_finds in (True, False):       # False: found by its anchor rules
        assert in_the_map("channel_list_item", 7, scan_finds) and in_the_map("channel_list_item", 8, scan_finds)
        assert not in_the_map("channel_list_item", 9, scan_finds)
        assert not in_the_map("channel_list_item", None, scan_finds)


def test_the_dm_row():
    assert in_the_map("dm_row_render", 5)
    assert not in_the_map("dm_row_render", 4)          # canary 2.0.102307: its third argument is the window


def test_every_hook_of_the_list():
    for name, n in P.HOOK_ARGS.items():
        assert in_the_map(name, n) and not in_the_map(name, n + 1), name


# {symbols: (the file with their hook, the hook)}
HOOKS = {
    "channel_list_item": ("ui/channel_list.cpp", "item_hook"), "channel_list_label": ("ui/channel_list.cpp", "label_hook"),
    "dm_row_render": ("ui/dm_row.cpp", "row_hook"), "dm_row_render_view": ("ui/dm_row.cpp", "view_hook"), "dm_order_update": ("plugins/pinDms/native.cpp", "update_hook"),
    "hover_bar_render": ("plugins/showAllMessageButtons/native.cpp", "render_hook"),
    "hover_bar_quick": ("ui/message_popover.cpp", "quick_hook"),
    "quick_reactions_list": ("plugins/moreQuickReactions/native.cpp", "list_hook"),
    "quick_reactions_take": ("plugins/moreQuickReactions/native.cpp", "take_hook"),
    "rtc_panel_text": ("plugins/callTimer/native.cpp", "panel_hook"), "rtc_status_label": ("plugins/callTimer/native.cpp", "label_hook"),
    "char_counter_render": ("plugins/characterCounter/native.cpp", "render_hook"),
    "emoji_query": ("plugins/favoriteEmojiFirst/native.cpp", "hook"),
    "reply_quote": ("plugins/replyTimestamp/native.cpp", "hook"), "reply_quote_b": ("plugins/replyTimestamp/native.cpp", "hook_b"),
    "gif_picker_new": ("plugins/betterGifPicker/native.cpp", "new_hook"),
    "profile_roles_section": ("plugins/alwaysExpandRoles/native.cpp", "section_hook"),
    "header_author_name": ("ui/message_header.cpp", "name_hook"), "header_time_build": ("ui/message_header.cpp", "time_hook"),
    "header_time_build_21": ("ui/message_header.cpp", "time_hook_21"),
    "tile_paint": ("ui/theme_home.cpp", "tile_hook"), "tile_paint_5": ("ui/theme_home.cpp", "tile_hook_5"),
    "ui_site_rail_item": ("ui/ui_inject.cpp", "site_hook"), "ui_site_typing": ("ui/ui_inject.cpp", "site_hook"),
    "ui_site_channel_toolbar": ("ui/ui_inject.cpp", "site_hook"),
    **{f"ui_site_chatbar_{kind}": ("ui/ui_inject.cpp", "chat_hook") for kind in ("gift", "gif", "sticker", "emoji", "apps", "send")},
}


def count(args):
    listed = re.fullmatch(r"(?:ARGS|PASS)(\d+)", args)
    return int(listed[1]) if listed else args.count(",") + 1


def source(path):
    with open(os.path.join(os.path.dirname(PATCHER), "runtime", *path.split("/")), encoding="utf-8") as f:
        return f.read()


def test_as_many_as_the_hook_passes():
    assert set(HOOKS) == set(P.HOOK_ARGS)
    for name, (path, hook) in HOOKS.items():
        args = re.search(rf"\b{hook}\(([^;{{]*?)\) \{{", source(path))[1]
        assert P.HOOK_ARGS[name] == count(args), (name, args)


# {symbol: (file, hook, its original, the original's type, how many it passes on)}: hooks that had no argument to
# spare. Those not in HOOK_ARGS pass on two more than their function has instead of a check.
SPARE = {
    "profile_roles_section": ("plugins/alwaysExpandRoles/native.cpp", "section_hook", "g_section_orig", "section_t", 16),
    "gateway_on_message": ("core/vpcore.cpp", "on_message_hook", "g_on_message_orig", "on_message_t", 8),
    "message_notice_new": ("core/notice.cpp", "hook_new", "g_new_orig", "New", 8),
    "global_banner_new": ("core/notice.cpp", "hook_banner", "g_banner_orig", "Banner", 5),   # (its finder counts them)
    "composer_sticker_draft": ("ui/composer_sticker.cpp", "decide_hook", "g_orig", "Decide", 7),
    "submit_classify": ("ui/composer.cpp", "classify_hook", "g_orig", "Classify", 7),
    "masked_link_paste": ("plugins/noMaskedUrlPaste/native.cpp", "masked_hook", "g_masked", "masked_t", 7),
}


def test_the_hook_its_original_and_the_type_agree():
    for name, (path, hook, orig, kind, n) in SPARE.items():
        text = source(path)
        taken = [re.search(rf"\b{hook}\(([^;{{]*?)\) \{{", text)[1], re.search(rf"using {kind} = [^;]*\(([^;()]*)\);", text)[1]]
        passed = re.findall(rf"\b{orig}\(((?:[^;()]|\([^()]*\))*)\);", text)
        assert passed and {count(a) for a in taken + passed} == {n}, (name, taken, passed)
        assert P.HOOK_ARGS.get(name, n) == n


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")

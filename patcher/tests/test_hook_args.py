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


def test_as_many_as_the_hook_passes():
    with open(os.path.join(os.path.dirname(PATCHER), "runtime", "ui", "channel_list.cpp"), encoding="utf-8") as f:
        assert re.search(r"item_hook\(ARGS8\)", f.read())


if __name__ == "__main__":
    for k, v in list(globals().items()):
        if k.startswith("test_"):
            v()
    print("ok")

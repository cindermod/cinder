"""phxpatch._masked_link_trusted (masked_link_trusted and masked_link_trusted_ret) and
sym_masked_link_download_warning (AlwaysTrust, runtime/plugins/alwaysTrust/native.cpp).

On code made up here in the shape of 2.0.101989's:
- getOnClick: `call external; nop; mov r12d, eax; test al, al; je; mov rcx, rdi; call trusted; nop;
  mov r15d, eax`, and a call to the download check;
- the trusted check: four pushes, three calls, `nop; mov bl, al`, a fourth call, `mov eax, ebx`;
- its other caller, the dialog's "trust this domain": `call trusted; test al, al; jne`.
That the finders take them, and what they refuse. getOnClick (the "getOnClick" string) and the
suspicious_download.rs panic Location are the string and Location helpers' work, stubbed here; the
real builds are checked in test_build_scans.py (CINDER_TEST_PHOENIX).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_always_trust.py`.
"""
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

GOC, TRUSTED, DIALOG, DOWNLOAD, STUB, TRUSTED2, EXTRA, OTHER = (0x1000 * n for n in range(1, 9))
EXTERNAL = STUB


def call(at, pos, target):
    return b"\xe8" + struct.pack("<i", target - (at + pos + 5))


def code(at, parts):
    """parts: bytes, hex strings, or ("call", target)."""
    out = bytearray()
    for p in parts:
        if isinstance(p, tuple):
            out += call(at, len(out), p[1])
        else:
            out += bytes.fromhex(p) if isinstance(p, str) else p
    return bytes(out)


def get_on_click(trusted=TRUSTED, test="84c0", jcc="74", result="4189c7", second=None, downloads=(DOWNLOAD,)):
    """call external; nop; mov r12d, eax; test al, al; je SKIP; mov rcx, rdi; call trusted; nop;
    mov r15d, eax; SKIP: [the same again for `second`]; call each of `downloads`; nop; ret."""
    def ask(t):
        tail = [("call", t), "90", result]
        skip = len(code(0, tail)) + 3                                  # + mov rcx, rdi
        return [("call", EXTERNAL), "90", "4189c4", test, jcc + f"{skip:02x}", "4889f9"] + tail
    parts = ask(trusted) + (ask(second) if second else []) + [("call", d) for d in downloads] + ["90", "c3"]
    return lambda: code(GOC, parts)


def trusted(at=TRUSTED, calls_before=3, keep="88c3", ret="89d8"):
    """push rbp/rsi/rdi/rbx; sub rsp, 0x58; `calls_before` calls; nop; mov bl, al; call; mov eax, ebx; .. ret."""
    parts = ["55" "56" "57" "53" "4883ec58"] + [("call", STUB)] * calls_before + ["90", keep, ("call", STUB), ret,
                                                                                    "4883c458" "5b" "5f" "5e" "5d" "c3"]
    return lambda: code(at, parts)


def dialog(target=TRUSTED, at=DIALOG, jcc="75"):
    """call trusted; test al, al; jne DONE; ret (it would add the domain here); DONE: ret."""
    return lambda: code(at, [("call", target), "84c0", jcc + "01", "c3", "c3"])


def download(at=DOWNLOAD):
    return lambda: code(at, ["55" "4889ce" "48c706ffffffff" "4889f0" "5d" "c3"])   # None at out


class FakeImage:
    def __init__(self, funcs):
        self.cs = Cs(CS_ARCH_X86, CS_MODE_64)
        self.code = {at: make() for at, make in funcs.items()}
        self.code.setdefault(STUB, b"\xc3")

    def func_of(self, rva):
        for b, c in self.code.items():
            if b <= rva < b + len(c):
                return b, b + len(c)
        raise P.PatchError(f"no function covers {rva:#x}")

    def disasm(self, beg, end):
        return list(self.cs.disasm(self.code[beg][:end - beg], beg))

    def callers(self, target):
        return {b for b, c in self.code.items() for i in self.cs.disasm(c, b)
                if i.mnemonic == "call" and i.op_str == f"{target:#x}"}


def run(find, funcs, goc=(GOC,), located=(DOWNLOAD,)):
    img = FakeImage(funcs)
    saved = P.funcs_referencing, P._location_funcs_any, P._callers
    P.funcs_referencing = lambda im, text: {im.func_of(g) for g in goc} if text == "getOnClick" else set()
    P._location_funcs_any = lambda im, path: set(located) if path.endswith("\\suspicious_download.rs") else set()
    P._callers = lambda im, target: im.callers(target)
    try:
        return find(img)
    finally:
        P.funcs_referencing, P._location_funcs_any, P._callers = saved


def refused(find, funcs, **kw):
    try:
        run(find, funcs, **kw)
    except P.PatchError as e:
        return str(e)
    return None


REAL = {GOC: get_on_click(), TRUSTED: trusted(), DIALOG: dialog(), DOWNLOAD: download()}


def test_made_up_code_decodes_as_meant():
    img = FakeImage(REAL)
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(GOC))]
    assert ops[:9] == [("call", f"{EXTERNAL:#x}"), ("nop", ""), ("mov", "r12d, eax"), ("test", "al, al"),
                       ("je", f"{GOC + 0x19:#x}"), ("mov", "rcx, rdi"), ("call", f"{TRUSTED:#x}"), ("nop", ""),
                       ("mov", "r15d, eax")]
    assert ops[9] == ("call", f"{DOWNLOAD:#x}")
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(TRUSTED))]
    assert ("mov", "bl, al") in ops and ("mov", "eax, ebx") in ops and ops[-1] == ("ret", "")
    assert [o for m, o in ops if m == "call"] == [f"{STUB:#x}"] * 4
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(DIALOG))]
    assert ops[:3] == [("call", f"{TRUSTED:#x}"), ("test", "al, al"), ("jne", f"{DIALOG + 0xa:#x}")]


def test_found():
    got = run(P._masked_link_trusted, REAL)
    assert got == {"fn": TRUSTED, "ret": GOC + 0x15}                    # the address after getOnClick's call
    assert run(P.sym_masked_link_trusted, REAL) == TRUSTED
    assert run(P.sym_masked_link_download_warning, REAL) == DOWNLOAD


def test_trusted_refusals():
    find = P._masked_link_trusted
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(test="85c0")})       # not `test al, al`
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(jcc="75")})          # jne, not je
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(result="4189df")})   # result not from eax
    assert "found 0" in refused(find, {**REAL, TRUSTED: trusted(calls_before=2)})     # bl not after the third call
    assert "found 0" in refused(find, {**REAL, TRUSTED: trusted(keep="88cb")})        # mov bl, cl
    assert "found 0" in refused(find, {**REAL, TRUSTED: trusted(ret="89c8")})         # mov eax, ecx
    assert "found 0" in refused(find, {GOC: get_on_click(), TRUSTED: trusted(), DOWNLOAD: download()})  # one caller
    assert "found 0" in refused(find, {**REAL, DIALOG: dialog(jcc="74")})             # the other caller: je
    assert "found 0" in refused(find, {**REAL, EXTRA: dialog(at=EXTRA)})              # a third caller
    assert "found 2" in refused(find, {**REAL, GOC: get_on_click(second=TRUSTED2), TRUSTED2: trusted(TRUSTED2),
                                       EXTRA: dialog(TRUSTED2, EXTRA)})               # two of them
    assert "found 2" in refused(find, {**REAL, EXTRA: get_on_click()}, goc=(GOC, EXTRA))  # "getOnClick" twice


def test_download_refusals():
    find = P.sym_masked_link_download_warning
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(downloads=())})        # getOnClick doesn't call it
    assert "found 0" in refused(find, REAL, located=())                                   # no suspicious_download.rs
    other = {**REAL, EXTRA: download(EXTRA), OTHER: lambda: code(OTHER, [("call", EXTRA), "c3"])}
    assert "found 0" in refused(find, other, located=(EXTRA,))                            # called, not by getOnClick
    assert run(find, other, located=(DOWNLOAD, EXTRA)) == DOWNLOAD                        # only getOnClick's counts
    two = {**REAL, EXTRA: download(EXTRA), GOC: get_on_click(downloads=(DOWNLOAD, EXTRA))}
    assert "found 2" in refused(find, two, located=(DOWNLOAD, EXTRA))


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")

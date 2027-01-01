"""phxpatch._masked_link_trusted (the trusted-protocol check, an anchor), _masked_link_domain
(masked_link_domain_trusted, masked_link_domain_trusted_ret and _ret2), sym_masked_link_download_warning
_masked_link_download_ret and _masked_link_download_attachment_ret (AlwaysTrust,
runtime/plugins/alwaysTrust/native.cpp), and _download_call_ret on its own.

On code made up here in the shape of 2.0.101989's:
- getOnClick: `call external; nop; mov r12d, eax; test al, al; je; mov rcx, rdi; call trusted; nop;
  mov r15d, eax`, `lea rcx, [out]; call download; nop; cmp qword ptr [out], -1`, then the
  trusted-domain check (`call; nop; test al, al; jne`, or 2.0.101989's two calls, the first
  `nop; jmp` to the second's test);
- the download check: `mov rsi, rcx; mov qword ptr [rsi], -1; mov rax, rsi`;
- the protocol check: four pushes, three calls, `nop; mov bl, al`, a fourth call, `mov eax, ebx`;
- its other caller, the protocol dialog's save: `call trusted; test al, al; jne`, and the domain
  dialog's save, with the same callers (the dialogs' confirm handlers), asking the domain check;
- the attachment link classifier, called by the attachment link's click (the "attachment link:
  URL refresh failed" string) and markup's layout, whose call of the download check is tested for
  None, as getOnClick's (2.0.101321's loads it, drops the Option, then compares).
That the finders take them, and what they refuse. The strings and the suspicious_download.rs panic
Location are the string and Location helpers' work, stubbed here; the
real builds are checked in test_build_scans.py (CINDER_TEST_PHOENIX).
Run with `python -m pytest patcher/tests` or `python patcher/tests/test_always_trust.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, struct, sys

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
from capstone import Cs, CS_ARCH_X86, CS_MODE_64  # noqa: E402
import phxpatch as P  # noqa: E402

(GOC, TRUSTED, DIALOG, DOWNLOAD, STUB, TRUSTED2, EXTRA, OTHER, CLASSIFIER, DOMAIN, DSAVE, CONFIRM, CONFIRM2,
 DOMAIN2, ATTACH, LAYOUT) = (0x1000 * n for n in range(1, 17))
OUT = "488d4d58"                                 # lea rcx, [rbp + 0x58]
NONE_TEST = "48837d58ff"                         # cmp qword ptr [rbp + 0x58], -1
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


def get_on_click(trusted=TRUSTED, test="84c0", jcc="74", result="4189c7", second=None, downloads=(DOWNLOAD,),
                 none=NONE_TEST, domain=(DOMAIN,), dtest="84c0", first="4189c4"):
    """call external; nop; mov r12d, eax; test al, al; je SKIP; mov rcx, rdi; call trusted; nop;
    mov r15d, eax; SKIP: [the same again for `second`]; for each of `downloads`: lea rcx, [rbp + 0x58];
    call it; nop; `none`. Then the domain check: one call, `call; nop; dtest; jne +1; nop`, or two
    (2.0.101989's), `call; nop; jmp L; call; nop; L: dtest; jne +1; nop`; three: three of the first. ret."""
    def ask(t):
        tail = [("call", t), "90", result]
        skip = len(code(0, tail)) + 3                                  # + mov rcx, rdi
        return [("call", EXTERNAL), "90", first, test, jcc + f"{skip:02x}", "4889f9"] + tail
    if len(domain) == 2:
        dom = [("call", domain[0]), "90", "eb06", ("call", domain[1]), "90", dtest, "7501", "90"]
    else:
        dom = sum(([("call", d), "90", dtest, "7501", "90"] for d in domain), [])
    parts = (ask(trusted) + (ask(second) if second else []) + sum(([OUT, ("call", d), "90", none] for d in downloads), [])
             + dom + ["c3"])
    return lambda: code(GOC, parts)


def trusted(at=TRUSTED, calls_before=3, keep="88c3", ret="89d8"):
    """push rbp/rsi/rdi/rbx; sub rsp, 0x58; `calls_before` calls; nop; mov bl, al; call; mov eax, ebx; .. ret."""
    parts = ["55" "56" "57" "53" "4883ec58"] + [("call", STUB)] * calls_before + ["90", keep, ("call", STUB), ret,
                                                                                    "4883c458" "5b" "5f" "5e" "5d" "c3"]
    return lambda: code(at, parts)


def dialog(target=TRUSTED, at=DIALOG, jcc="75"):
    """call trusted; test al, al; jne DONE; ret (it would add the domain here); DONE: ret."""
    return lambda: code(at, [("call", target), "84c0", jcc + "01", "c3", "c3"])


def confirm(at, saves=(DIALOG, DSAVE)):
    return lambda: code(at, [("call", t) for t in saves] + ["c3"])


def download(at=DOWNLOAD, ret="4889f0"):
    """push rbp; mov rsi, rcx; mov qword ptr [rsi], -1; `ret` (mov rax, rsi); pop rbp; ret."""
    return lambda: code(at, ["55" "4889ce" "48c706ffffffff", ret, "5d" "c3"])


def classifier(at=CLASSIFIER, after=("90", NONE_TEST), calls=1, out=OUT):
    """`out` (lea rcx, [rbp + 0x58]); call download (x `calls`); `after`; ret."""
    return lambda: code(at, [out] + [("call", DOWNLOAD)] * calls + list(after) + ["c3"])


# 2.0.101321's: nop; lea rcx, [rbp - 0x28]; mov rdi, [rcx]; call drop; nop; xor eax, eax; cmp rdi, -1
CLASSIFIER_321 = ("90", "488d4dd8", "488b39", ("call", STUB), "90", "31c0", "4883ffff")


def attach_click(targets=(CLASSIFIER,), at=ATTACH):
    return lambda: code(at, [("call", t) for t in targets] + ["c3"])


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


def run(find, funcs, goc=(GOC,), located=(DOWNLOAD,), attach=(ATTACH,)):
    img = FakeImage(funcs)
    saved = P.funcs_referencing, P._location_funcs_any, P._callers
    texts = {"getOnClick": goc, "attachment link: URL refresh failed": attach}
    P.funcs_referencing = lambda im, text: {im.func_of(g) for g in texts.get(text, ()) if g in im.code}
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


REAL = {GOC: get_on_click(), TRUSTED: trusted(), DIALOG: dialog(), DOWNLOAD: download(), CLASSIFIER: classifier(),
        DOMAIN: lambda: code(DOMAIN, ["31c0" "c3"]), DSAVE: dialog(DOMAIN, DSAVE), CONFIRM: confirm(CONFIRM),
        CONFIRM2: confirm(CONFIRM2), ATTACH: attach_click(), LAYOUT: lambda: code(LAYOUT, [("call", CLASSIFIER), "c3"])}
DOMAIN_RET = GOC + 0x2d                          # after getOnClick's call of the domain check
TWO = {**REAL, GOC: get_on_click(domain=(DOMAIN, DOMAIN))}   # 2.0.101989's: rets GOC + 0x2d and GOC + 0x35
CLASSIFIER_321_OUT = "488d4dd8"                  # lea rcx, [rbp - 0x28]


def test_made_up_code_decodes_as_meant():
    img = FakeImage(REAL)
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(GOC))]
    assert ops[:9] == [("call", f"{EXTERNAL:#x}"), ("nop", ""), ("mov", "r12d, eax"), ("test", "al, al"),
                       ("je", f"{GOC + 0x19:#x}"), ("mov", "rcx, rdi"), ("call", f"{TRUSTED:#x}"), ("nop", ""),
                       ("mov", "r15d, eax")]
    assert ops[9:13] == [("lea", "rcx, [rbp + 0x58]"), ("call", f"{DOWNLOAD:#x}"), ("nop", ""),
                         ("cmp", "qword ptr [rbp + 0x58], -1")]
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(DOWNLOAD))]
    assert ops[1:4] == [("mov", "rsi, rcx"), ("mov", "qword ptr [rsi], 0xffffffffffffffff"), ("mov", "rax, rsi")]
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(CLASSIFIER))]
    assert ops == [("lea", "rcx, [rbp + 0x58]"), ("call", f"{DOWNLOAD:#x}"), ("nop", ""),
                   ("cmp", "qword ptr [rbp + 0x58], -1"), ("ret", "")]
    img = FakeImage({**REAL, CLASSIFIER: classifier(after=CLASSIFIER_321, out=CLASSIFIER_321_OUT)})
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(CLASSIFIER))]
    assert ops[0] == ("lea", "rcx, [rbp - 0x28]")
    assert ops[2:9] == [("nop", ""), ("lea", "rcx, [rbp - 0x28]"), ("mov", "rdi, qword ptr [rcx]"), ("call", f"{STUB:#x}"),
                        ("nop", ""), ("xor", "eax, eax"), ("cmp", "rdi, -1")]
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(TRUSTED))]
    assert ("mov", "bl, al") in ops and ("mov", "eax, ebx") in ops and ops[-1] == ("ret", "")
    assert [o for m, o in ops if m == "call"] == [f"{STUB:#x}"] * 4
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(DIALOG))]
    assert ops[:3] == [("call", f"{TRUSTED:#x}"), ("test", "al, al"), ("jne", f"{DIALOG + 0xa:#x}")]


def test_found():
    got = run(P._masked_link_trusted, REAL)
    assert got == {"fn": TRUSTED, "ret": GOC + 0x15}                    # the address after getOnClick's call
    assert run(P.sym_masked_link_download_warning, REAL) == DOWNLOAD
    assert run(P._masked_link_download_ret, REAL) == GOC + 0x22


def call_ret(funcs, fn=CLASSIFIER):
    return run(lambda img: P._download_call_ret(img, fn, DOWNLOAD), funcs)


def test_download_call_ret():
    assert call_ret(REAL) == CLASSIFIER + 0x9
    assert call_ret({**REAL, CLASSIFIER: classifier(after=CLASSIFIER_321, out=CLASSIFIER_321_OUT)}) == CLASSIFIER + 0x9
    # out passed in a register: mov rcx, rbx; call; cmp qword ptr [rbx], -1 (2.0.101989's video caller)
    assert call_ret({**REAL, CLASSIFIER: classifier(out="4889d9", after=("48833bff",))}) == CLASSIFIER + 0x8
    for funcs in ({**REAL, CLASSIFIER: classifier(after=("90",))},          # no None test
                  {**REAL, CLASSIFIER: classifier(calls=2)},                # two calls of it
                  {**REAL, CLASSIFIER: classifier(after=CLASSIFIER_321)},   # 321's, other slot
                  {**REAL, CLASSIFIER: classifier(out="90")}):              # out not set
        assert call_ret(funcs) is None


def test_domain_found():
    img = FakeImage(TWO)
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(GOC))]
    assert ops[13:20] == [("call", f"{DOMAIN:#x}"), ("nop", ""), ("jmp", f"{GOC + 0x36:#x}"), ("call", f"{DOMAIN:#x}"),
                          ("nop", ""), ("test", "al, al"), ("jne", f"{GOC + 0x3b:#x}")]
    assert run(P._masked_link_domain, REAL) == {"fn": DOMAIN, "rets": [DOMAIN_RET]}
    assert run(P._masked_link_domain, TWO) == {"fn": DOMAIN, "rets": [DOMAIN_RET, GOC + 0x35]}
    assert run(P._masked_link_domain_ret2, TWO) == GOC + 0x35
    try:
        run(P._masked_link_domain_ret2, REAL)
        assert False, "a second return address on a build with one call"
    except P.Absent as e:
        assert "once" in str(e)
    # the protocol check is not the domain one: the hooked function is the one both the domain
    # save and getOnClick call, and getOnClick's call of the protocol check is not a return address
    got = run(P._masked_link_domain, REAL)
    assert TRUSTED != got["fn"] and GOC + 0x15 not in got["rets"]


def test_domain_refusals():
    find = P._masked_link_domain
    assert "found 0" in refused(find, {**REAL, CONFIRM: confirm(CONFIRM, (DIALOG,)),
                                       CONFIRM2: confirm(CONFIRM2, (DIALOG,))})            # no domain save
    assert "found 0" in refused(find, {**REAL, EXTRA: confirm(EXTRA, (DSAVE,))})          # the save: other callers
    assert "found 0" in refused(find, {**REAL, DSAVE: dialog(DOMAIN, DSAVE, jcc="74")})  # the save: je
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(domain=())})            # getOnClick doesn't ask it
    assert "has no callers" in refused(find, {k: v for k, v in REAL.items() if k not in (CONFIRM, CONFIRM2)})
    assert "expected shape (1)" in refused(find, {**REAL, GOC: get_on_click(dtest="85c0")})  # not `test al, al`
    assert "expected shape (2)" in refused(find, {**TWO, GOC: get_on_click(domain=(DOMAIN, DOMAIN), dtest="85c0")})
    assert "expected shape (3)" in refused(find, {**REAL, GOC: get_on_click(domain=(DOMAIN,) * 3)})
    two_saves = {**REAL, GOC: get_on_click(domain=(DOMAIN, DOMAIN2)), DOMAIN2: lambda: code(DOMAIN2, ["31c0" "c3"]),
                 EXTRA: dialog(DOMAIN2, EXTRA), CONFIRM: confirm(CONFIRM, (DIALOG, DSAVE, EXTRA)),
                 CONFIRM2: confirm(CONFIRM2, (DIALOG, DSAVE, EXTRA))}
    assert "found 2" in refused(find, two_saves)                                          # two such checks


def test_attachment_found():
    find = P._masked_link_download_attachment_ret
    assert run(P._attachment_classifier, REAL) == CLASSIFIER
    assert run(find, REAL) == CLASSIFIER + 0x9
    assert run(find, {**REAL, CLASSIFIER: classifier(after=CLASSIFIER_321, out=CLASSIFIER_321_OUT)}) == CLASSIFIER + 0x9
    # the click's other callees that don't call the download check don't count
    assert run(find, {**REAL, ATTACH: attach_click((STUB, CLASSIFIER))}) == CLASSIFIER + 0x9
    # canary 2.0.102318's click calls it through a small function of its own; a direct call still comes first
    between = {**REAL, ATTACH: attach_click((STUB, EXTRA)), EXTRA: attach_click(at=EXTRA)}
    assert run(find, between) == CLASSIFIER + 0x9
    both = {**between, ATTACH: attach_click((CLASSIFIER, EXTRA)), EXTRA: attach_click((OTHER,), EXTRA), OTHER: classifier(OTHER)}
    assert run(find, both) == CLASSIFIER + 0x9
    assert "found 2" in str(refused(find, {**between, EXTRA: attach_click((CLASSIFIER, OTHER), EXTRA), OTHER: classifier(OTHER)}))
    large = lambda: code(EXTRA, ["90" * 0x200, ("call", CLASSIFIER), "c3"])  # noqa: E731
    assert "found 0" in str(refused(find, {**between, EXTRA: large}))


def test_attachment_refusals():
    find = P._masked_link_download_attachment_ret
    for funcs, kw, why in (({**REAL, CLASSIFIER: classifier(after=("90",))}, {}, "expected shape"),  # no None test
                           ({**REAL, CLASSIFIER: classifier(calls=2)}, {}, "expected shape"),     # two calls of it
                           ({**REAL, CLASSIFIER: classifier(after=CLASSIFIER_321)}, {}, "expected shape"),  # other slot
                           ({**REAL, ATTACH: attach_click(())}, {}, "found 0"),                   # no classifier called
                           (REAL, {"attach": ()}, "found 0"),                                     # no attachment click
                           ({**REAL, EXTRA: classifier(EXTRA), ATTACH: attach_click((CLASSIFIER, EXTRA))}, {}, "found 2")):
        assert why in refused(find, funcs, **kw)
        assert run(P._masked_link_download_ret, funcs, **kw) == GOC + 0x22   # getOnClick's is found alone


def test_download_ret_refusals():
    find = P._masked_link_download_ret
    assert "expected shape" in refused(find, {**REAL, GOC: get_on_click(none="90")})          # no None test
    assert "expected shape" in refused(find, {**REAL, GOC: get_on_click(none="48837d60ff")})  # cmp [rbp + 0x60]: not out
    # the domain answer doesn't depend on it
    assert run(P._masked_link_domain, {**REAL, GOC: get_on_click(none="48837d60ff")}) == {"fn": DOMAIN, "rets": [DOMAIN_RET]}


# 2.0.102033 (canary) keeps the external check's bool on the stack:
# `mov byte ptr [rbp + 0x3dc], al; cmp byte ptr [rbp + 0x3dc], 0; je`, and the answer `mov dword ptr [rbp + 0x3b4], eax`
SPILL, SPILL_TEST, SPILL_RESULT = "8885dc030000", "80bddc03000000", "8985b4030000"
SPILLED = {**REAL, GOC: get_on_click(first=SPILL, test=SPILL_TEST, result=SPILL_RESULT)}


def test_trusted_found_with_the_bool_on_the_stack():
    img = FakeImage(SPILLED)
    ops = [(i.mnemonic, i.op_str) for i in img.disasm(*img.func_of(GOC))]
    assert ops[2:4] == [("mov", "byte ptr [rbp + 0x3dc], al"), ("cmp", "byte ptr [rbp + 0x3dc], 0")]
    assert ops[7:9] == [("nop", ""), ("mov", "dword ptr [rbp + 0x3b4], eax")]
    assert run(P._masked_link_trusted, SPILLED) == {"fn": TRUSTED, "ret": GOC + 0x1d}
    assert run(P._masked_link_domain, SPILLED)["fn"] == DOMAIN


def test_trusted_refusals_with_the_bool_on_the_stack():
    find = P._masked_link_trusted
    # compares another slot than the one it stored
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(first=SPILL, test="80bde003000000")})
    # compares against 1, not 0
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(first=SPILL, test="80bddc03000001")})
    # stores a byte that is not al
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(first="889ddc030000", test=SPILL_TEST)})
    # the cmp without the store
    assert "found 0" in refused(find, {**REAL, GOC: get_on_click(test=SPILL_TEST)})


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



def test_download_abi_refusals():
    find = P.sym_masked_link_download_warning
    assert "found 0" in refused(find, {**REAL, DOWNLOAD: download(ret="4889f8")})      # returns rdi, not out
    assert "found 0" in refused(find, {**REAL, DOWNLOAD: lambda: code(DOWNLOAD, ["55" "4889ce" "4889f0" "5d" "c3"])})  # no None


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print(f"ok    {name}")

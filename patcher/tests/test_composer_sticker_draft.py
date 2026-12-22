"""StickerPaste's finder (phxpatch._composer_sticker_draft) on a small made-up program with
2.0.101989's rule in it, and what a build could change. The real build is checked by
test_build_scans.py.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_composer_sticker_draft.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys
import numpy as np
import pytest
from capstone import Cs, CS_ARCH_X86, CS_MODE_64

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

RVA = 0x1000
SEARCH = "L:x/discord-desktop-expressions/src\\expression_picker_refresh\\search.rs"
AUTOCOMPLETE = "S:autocompleteexternal/+de"
RULE = bytes.fromhex(
    "56574883ec38440a4c247040b601754284c974280fb6c183f8017534488d7c24204889f9e81effffff48837f1002"
    "400f93c64889f9e8a0fbbcffeb164889d14c89c2e8369315fd4885d2400f95c6eb0231f689f04883c4385f5ec3")
PICK_0, PICK_1, PICK_2 = b"\x31\xd2", b"\xb2\x01", b"\xb2\x02"      # xor edx, edx; mov dl, 1 / 2
KEEP_R8, KEEP_R9, KEEP_EDX = b"\x44\x89\xc3", b"\x44\x89\xcb", b"\x89\xd3"   # mov ebx, r8d / r9d / edx
TO_ECX, TO_R8 = b"\x89\xd9", b"\x41\x89\xd8"                       # mov ecx, ebx; mov r8d, ebx


class Img:
    """Functions laid out one after the other: name -> (bytes before its call, the called name, refs)."""
    def __init__(self, funcs, rule=RULE):
        self.cs, self.text_rva, self.at, self.refs_of, raw = Cs(CS_ARCH_X86, CS_MODE_64), RVA, {}, {}, b""
        funcs = {"rule": (rule, None, set()), **funcs}
        for name, (code, callee, refs) in funcs.items():
            self.at[name] = (RVA + len(raw), RVA + len(raw) + len(code) + (6 if callee else 0))
            self.refs_of[self.at[name][0]] = refs
            raw += code + (b"\x90" * 5 + b"\xc3" if callee else b"")
        raw, self.sites = bytearray(raw), {}
        for name, (code, callee, _) in funcs.items():
            if callee:
                s, t = self.at[name][0] + len(code), self.at[callee][0]
                raw[s - RVA:s - RVA + 5] = b"\xe8" + (t - s - 5).to_bytes(4, "little", signed=True)
                self.sites.setdefault(t, []).append(s)
        self.text = np.frombuffer(bytes(raw), dtype=np.uint8)

    def func_of(self, rva):
        for b, e in self.at.values():
            if b <= rva < e:
                return b, e
        raise phxpatch.PatchError(f"no function covers {rva:#x}")

    def disasm(self, b, e):
        return self.cs.disasm(self.text.tobytes()[b - RVA:e - RVA], b)


def funcs(**changed):
    out = {
        "check": (KEEP_R8 + TO_ECX, "rule", set()),
        "forum": (KEEP_R9 + TO_ECX, "rule", set()),
        "ask": (KEEP_EDX + TO_R8, "check", set()),
        "search": (PICK_0, "ask", {SEARCH}),
        "autocomplete": (PICK_1, "ask", {AUTOCOMPLETE}),
        "suggestions": (PICK_2, "ask", set()),
    }
    out.update(changed)
    return {k: v for k, v in out.items() if v}


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(phxpatch, "_call_sites", lambda img, t: img.sites.get(t, []))
    monkeypatch.setattr(phxpatch, "func_refs", lambda img, f: img.refs_of[f])


def test_the_check_is_found():
    img = Img(funcs())
    assert phxpatch._composer_sticker_draft(img) == img.at["check"][0]


@pytest.mark.parametrize("changed", [
    dict(search=(PICK_1, "ask", {SEARCH})),                       # the numbers moved
    dict(search=(b"", "ask", {SEARCH})),                          # not known what it passes
    dict(autocomplete=(PICK_0, "ask", {AUTOCOMPLETE})),
    dict(autocomplete=(PICK_2, "ask", {AUTOCOMPLETE})),
    dict(search=None),                                            # nobody to tell which is the picker
    dict(autocomplete=None),
    dict(check=(KEEP_R9 + TO_ECX, "rule", set())),                # source in another argument
    dict(check=(KEEP_R8 + b"\x31\xdb" + TO_ECX, "rule", set())),  # source changed on the way
    dict(forum=(KEEP_R8 + TO_ECX, "rule", set())),                # two that look like it
    dict(ask=(KEEP_EDX + TO_ECX, "check", set())),                # its caller passes something else
    dict(ask2=(KEEP_EDX + TO_R8, "check", set())),                # a second caller
])
def test_another_build_is_refused(changed):
    with pytest.raises(phxpatch.PatchError):
        phxpatch._composer_sticker_draft(Img(funcs(**changed)))


@pytest.mark.parametrize("old, new", [
    ("83f801", "83f802"),              # another source counts words
    ("48837f1002", "48837f1003"),      # three words
    ("400f95c6", "400f94c6"),          # sete: without text, not with
    ("754284c9", "754384c9"),
])
def test_another_rule_is_refused(old, new):
    old, new = bytes.fromhex(old), bytes.fromhex(new)
    assert RULE.count(old) == 1
    with pytest.raises(phxpatch.PatchError):
        phxpatch._composer_sticker_draft(Img(funcs(), RULE.replace(old, new)))


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))

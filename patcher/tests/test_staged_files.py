"""The finder for the files of the message that is about to be sent (phxpatch._staged_files), on a small made-up
program with the shapes of 2.0.102170, and what a build could change."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os
import sys

import pytest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402
from test_composer_sticker_draft import Img as Base  # noqa: E402

MEDIA = "L:x/libdiscord/crates/ops-forums/src\\forum_post_media.rs"
PASS_ON = bytes.fromhex("4989d04889ce4889f2")          # mov r8, rdx; mov rsi, rcx; mov rdx, rsi
COUNT = bytes.fromhex("48837e10000f95c34889f1")        # cmp qword ptr [rsi + 0x10], 0; setne bl; mov rcx, rsi


class Img(Base):
    """Functions as name -> ([bytes, "called name", ...], refs)."""
    def __init__(self, funcs):
        flat, self.calls = {}, []
        for name, (parts, refs) in funcs.items():
            code = b""
            for p in parts:
                if isinstance(p, str):
                    self.calls.append((name, len(code), p))
                    p = b"\x90" * 5
                code += p
            flat[name] = (code + b"\xc3", None, refs)
        super().__init__(flat, b"\xc3")
        raw = bytearray(self.text.tobytes())
        for name, off, callee in self.calls:
            s, t = self.at[name][0] + off, self.at[callee][0]
            raw[s - 0x1000:s - 0x1000 + 5] = b"\xe8" + (t - s - 5).to_bytes(4, "little", signed=True)
            self.sites.setdefault(t, []).append(s)
        self.text = phxpatch.np.frombuffer(bytes(raw), dtype=phxpatch.np.uint8)


def funcs(**changed):
    out = {
        "submit": ([b"\x90" * 3], set()),
        "list": ([b"\x90" * 4], set()),
        "drop": ([b"\x90" * 2], set()),
        "other": ([b"\x90" * 6], set()),
        "media": ([PASS_ON, "list", "other"], {MEDIA}),
        "pane": (["submit", "other", "media"], set()),
        "count": (["list", COUNT, "drop"], set()),
        "show": (["list", "other", "drop"], set()),
    }
    out.update(changed)
    return {k: v for k, v in out.items() if v}


@pytest.fixture(autouse=True)
def fakes(monkeypatch):
    monkeypatch.setattr(phxpatch, "_call_sites", lambda img, t: img.sites.get(t, []))
    monkeypatch.setattr(phxpatch, "func_refs", lambda img, f: img.refs_of[f])
    monkeypatch.setattr(phxpatch, "pattern_copies", lambda img, name: [img.at["submit"][0]])


def test_the_list_and_its_end_are_found():
    img = Img(funcs())
    assert phxpatch._staged_files(img) == (img.at["list"][0], img.at["drop"][0])


@pytest.mark.parametrize("changed", [
    dict(media=([PASS_ON, "list"], set())),                              # the media check went
    dict(media=([bytes.fromhex("4989d04889ce"), "list"], {MEDIA})),      # it gives the list something else
    dict(media=([PASS_ON], {MEDIA})),                                    # it calls nothing
    dict(count=(["list", "drop"], set())),                               # nobody only counts them
    dict(count2=(["list", COUNT, "other"], set())),                      # two ways to let go
    dict(show=(["list"], set()), show2=(["list"], set())),               # most keep the list
])
def test_another_shape_is_refused(changed):
    with pytest.raises(phxpatch.PatchError, match="staged_files"):
        phxpatch._staged_files(Img(funcs(**changed)))

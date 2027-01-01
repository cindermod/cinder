"""SecretRingToneEnabler's finder (phxpatch._ringtone_secret_roll) on 2.0.101989's instruction bytes
around the roll, and changed ones, and what the runtime's two one-byte changes
(plugins/secretRingTone/native.cpp) make that code pick. The real build is checked by
test_build_scans.py.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_ringtone_secret_roll.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys
import pytest
from capstone import Cs, CS_ARCH_X86, CS_MODE_64

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import phxpatch  # noqa: E402

FN, NAMES = 0x1000, 0x2000
BEAT, SNOW = b"call_ringing_beat", b"call_ringing_snow_halation"

# movabs rcx; imul rcx, rax; movabs rdx; add rdx, rcx; ror rdx, 3; movabs rcx; cmp rdx, rcx
ROLL = bytes.fromhex("48b9d578e9263108ac1c 480fafc8 48bad178e9263108ac1c 4801ca 48c1ca03 48b9f0a7c64b37894100 4839ca")
JAE = bytes.fromhex("734c")
MASK = bytes.fromhex("48b90000000001000000")
AND = bytes.fromhex("4821c8")
# mov rcx, rax; shr rcx, 0x20; test rax, rax; lea r14, [rcx + rcx*8 + 0x11]
SPLIT = bytes.fromhex("4889c1 48c1e920 4885c0 4c8d74c911")
CMOVE = bytes.fromhex("480f44d8")


def lea(op, at, target):
    return op + (target - (at + 7)).to_bytes(4, "little", signed=True)


def code(roll=ROLL, jae=JAE, mask=MASK, op=AND, split=SPLIT, cmove=CMOVE, names=(NAMES, NAMES + len(BEAT)), head=b"", jmp=b"\xeb\x1c"):
    out = head + roll + jae + mask + op + split
    out += lea(b"\x48\x8d\x05", FN + len(out), names[0])
    out += lea(b"\x48\x8d\x1d", FN + len(out), names[1])
    return out + cmove + jmp + b"\x90" * 28 + b"\xc3", FN + len(head) + len(roll)


def near_code(jae=bytes.fromhex("0f834f000000"), split=bytes.fromhex("4889c1 48c1e920 4885c0 488d5cc911"), snow=b"\x48\x8d\x3d", cmove=bytes.fromhex("480f44f8")):
    """2.0.102180's: the name in rdi, the length in rbx, a near jae."""
    out = ROLL + jae + MASK + AND + split
    out += lea(b"\x48\x8d\x05", FN + len(out), NAMES)
    out += lea(snow, FN + len(out), NAMES + len(BEAT))
    at = FN + len(ROLL)
    out += cmove
    plain = at + len(jae) + int.from_bytes(jae[2:6] if jae[0] == 0x0f else jae[1:], "little")
    out += bytes([0xeb, plain - (FN + len(out) + 2)])
    return out + b"\x90" * (plain - FN - len(out)) + b"\xc3", at


def short_code(**kw):
    """Canary 2.0.102318's: the second one's registers, with a short jae."""
    return near_code(jae=bytes.fromhex("734a"), **kw)


class Img:
    def __init__(self, text):
        self.text, self.cs = text, Cs(CS_ARCH_X86, CS_MODE_64)
        self.data = bytearray(NAMES + 0x100)
        self.data[NAMES:NAMES + len(BEAT + SNOW)] = BEAT + SNOW

    def func_of(self, rva):
        return FN, FN + len(self.text)

    def disasm(self, b, e):
        return self.cs.disasm(self.text[b - FN:e - FN], b)

    def rva_to_off(self, rva):
        return rva


def find(text, refs=({(FN, 0)}, {(FN, 0)}), monkey=phxpatch):
    real = monkey.funcs_referencing
    monkey.funcs_referencing = lambda _img, name: refs[name == SNOW.decode()]
    try:
        return monkey._ringtone_secret_roll(Img(text))
    finally:
        monkey.funcs_referencing = real


def test_the_989_roll():
    text, jae = code()
    assert find(text) == jae


def test_the_102180_roll():
    text, jae = near_code()
    assert find(text) == jae


def test_the_canary_102318_roll():
    text, jae = short_code()
    assert text[jae - FN] == 0x73 and find(text) == jae


@pytest.mark.parametrize("change", [
    dict(split=bytes.fromhex("4889c1 48c1e920 4885c0 4c8d74c911")),   # the first form's length with the second's name
    dict(split=bytes.fromhex("4889c1 48c1e920 4885c0 488d5cc912")),
    dict(snow=b"\x48\x8d\x1d"),
    dict(cmove=bytes.fromhex("480f45f8")),
])
def test_another_short_roll_is_refused(change):
    with pytest.raises(phxpatch.PatchError):
        find(short_code(**change)[0])


@pytest.mark.parametrize("change", [
    dict(jae=bytes.fromhex("0f824f000000")),                          # jb
    dict(jae=bytes.fromhex("0f834f010000")[:3] + b"\1\0\0"),          # farther than one byte says: the runtime changes only that
    dict(split=bytes.fromhex("4889c1 48c1e920 4885c0 4c8d74c911")),   # the other form's length
    dict(snow=b"\x48\x8d\x1d"),                                       # the other form's name
    dict(cmove=bytes.fromhex("480f44d8")),
])
def test_another_near_roll_is_refused(change):
    with pytest.raises((phxpatch.PatchError, ValueError)) as e:
        find(near_code(**change)[0])
    assert e.type is phxpatch.PatchError or "0x00-0xff" in str(e.value) or "range(0, 256)" in str(e.value)


@pytest.mark.parametrize("change", [
    dict(roll=ROLL.replace(bytes.fromhex("f0a7c64b37894100"), bytes.fromhex("e04f8d976e128300"))),   # 1 in 500
    dict(roll=ROLL.replace(bytes.fromhex("48c1ca03"), bytes.fromhex("48c1ca02"))),                    # another rotate
    dict(jae=bytes.fromhex("724c")),                        # jb: secret the other way round
    dict(jae=bytes.fromhex("0f834c000000")),                # a near jae: its bytes are elsewhere
    dict(jae=bytes.fromhex("734b")),                        # the plain ring is not where the pick ends
    dict(mask=bytes.fromhex("48b90000000002000000")),       # another bit
    dict(op=bytes.fromhex("4809c8")),                       # or, not and
    dict(split=bytes.fromhex("4889c1 48c1e921 4885c0 4c8d74c911")),   # another shift
    dict(split=bytes.fromhex("4889c1 48c1e920 4885c0 4c8d74c912")),   # another length
    dict(cmove=bytes.fromhex("480f45d8")),                  # cmovne: the names swapped
    dict(names=(NAMES + len(BEAT), NAMES)),                 # the names swapped
    dict(jmp=b"\xeb\x1b"),
])
def test_another_roll_is_refused(change):
    with pytest.raises(phxpatch.PatchError):
        find(code(**change)[0])


def test_a_jump_into_the_roll_is_refused():
    text, jae = code(head=b"\x75\x00")
    assert find(text) == jae                                # (to its start: fine)
    for into in (jae, jae + 2, jae + 12):
        text, _ = code(head=bytes([0x75, into - FN - 2]))
        with pytest.raises(phxpatch.PatchError):
            find(text)


def test_not_exactly_one_function_or_roll():
    text, _ = code()
    with pytest.raises(phxpatch.PatchError):
        find(text, refs=({(FN, 0)}, {(0x9000, 0)}))
    with pytest.raises(phxpatch.PatchError):
        find(b"\x90" * 16 + b"\xc3")


def pick(text, jae, rand, secret):
    """Runs the code from the jae with rax = rand: the (name, length) it picks, None for the plain ring."""
    r = {"rax": rand, "rcx": 0, "rbx": 0, "r14": 0, "rdi": 0}
    zero, i = False, jae
    ins = {x.address: x for x in Img(text).disasm(FN, FN + len(text))}
    taken = not secret     # the jae: taken for the 999 in 1000
    while True:
        x = ins[i]
        i += x.size
        dst, _, src = x.op_str.partition(", ")
        if x.mnemonic == "jae":
            if taken:
                i = int(x.op_str, 16)
                if i != x.address + x.size:
                    return None
        elif x.mnemonic in ("movabs", "mov"):
            r[dst] = r[src] if src in r else int(src, 0)
        elif x.mnemonic == "and":
            r[dst] &= r[src]
        elif x.mnemonic == "or":
            r[dst] |= r[src]
        elif x.mnemonic == "shr":
            r[dst] >>= int(src, 0)
        elif x.mnemonic == "test":
            zero = r["rax"] == 0
        elif x.mnemonic == "lea" and "rip" in src:
            r[dst] = phxpatch.rip_target(x)
        elif x.mnemonic == "lea":
            assert src == "[rcx + rcx*8 + 0x11]"
            r[dst] = r["rcx"] * 9 + 0x11
        elif x.mnemonic == "cmove":
            r[dst] = r[src] if zero else r[dst]
        elif x.mnemonic == "jmp":
            return (r["rdi"], r["rbx"]) if r["rdi"] else (r["rbx"], r["r14"])
        else:
            raise AssertionError(x.mnemonic)


RANDOM = [0, 1, 0xffffffff, 1 << 32, (1 << 32) | 5, 0x1234567812345678, 0xfffffffeffffffff, (1 << 64) - 1]
NAME_OF = {NAMES: BEAT, NAMES + len(BEAT): SNOW}


def changed(text, jae, roll=None, op=None):
    t = bytearray(text)
    if roll is not None:
        t[jae - FN + (2 if t[jae - FN] == 0x0f else 1)] = roll
    if op is not None:
        t[jae - FN + (17 if t[jae - FN] == 0x0f else 13)] = op
    return bytes(t)


def named(p):
    """The picked name, checked to have its own length."""
    assert NAME_OF[p[0]] and len(NAME_OF[p[0]]) == p[1]
    return NAME_OF[p[0]]


@pytest.mark.parametrize("made", [code, near_code, short_code])
def test_what_the_runtimes_changes_pick(made):
    text, jae = made()
    for rand in RANDOM:
        phoenix = SNOW if rand >> 32 & 1 else BEAT
        assert pick(text, jae, rand, secret=False) is None and named(pick(text, jae, rand, secret=True)) == phoenix
        for secret in (False, True):
            always, snow = changed(text, jae, roll=0), changed(text, jae, roll=0, op=0x89)
            assert named(pick(always, jae, rand, secret)) == phoenix
            assert named(pick(snow, jae, rand, secret)) == SNOW
        # between the two writes: only the second one in
        half = changed(text, jae, op=0x89)
        assert pick(half, jae, rand, secret=False) is None and named(pick(half, jae, rand, secret=True)) == SNOW


def test_an_or_would_not_do():
    # why onlySnow is a mov: an or keeps the random number's other bits, and the length is wrong
    text, jae = code()
    ptr, size = pick(changed(text, jae, roll=0, op=0x09), jae, 0x1234567812345678, True)
    assert NAME_OF[ptr] == SNOW and size != len(SNOW)


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))

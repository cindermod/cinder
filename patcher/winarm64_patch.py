"""The byte edits of a Windows ARM64 Discord.exe (a win arm64 patch map): the ARM64 counterparts of
phxpatch.add_entry_loader (.vpload, which loads cindercore.dll) and phxpatch.patch_crash_reports_off.

entry_loader(img) and crash_reports_off(img) return the edits in update.build's build.json form
(byte edits by rva, strip_cert, append_section; docs/patch-maps.md); write_patched() writes the
patched file from the stock one without reading it whole (Discord.exe is 515 MB).

The entry loader. MSVC's ARM64 mainCRTStartup is

    pacibsp; stp x29, x30, [sp, #-16]!; mov x29, sp
    bl __security_init_cookie
    bl __scrt_common_main_seh
    ldp x29, x30, [sp], #16; autibsp; ret

(the PAC pair only with /guard:signret). The entry point stays where it is (ntdll calls it through
a Control Flow Guard check, and a new section isn't in the CFG table). Its two BLs become
`adrp x16, .vpload; blr x16`: a BL reaches +-128 MB, and .text alone is 287 MB, so the stub at the
start of the new (page-aligned) section is reached through x16. The stub does what the two BLs did,
with the load in between, as the x64 stub runs after the cookie is set:

    stp x29, x30, [sp, #-16]!; mov x29, sp
    adrp x16, cookie; add x16, x16, :lo12:cookie; blr x16
    adrp x0, name; add x0, x0, :lo12:name          ; L"cindercore.dll"
    mov x1, xzr; mov w2, #0x200                     ; LOAD_LIBRARY_SEARCH_APPLICATION_DIR
    adrp x16, iat; ldr x16, [x16, :lo12:iat]; blr x16   ; kernel32!LoadLibraryExW's IAT slot
    ldp x29, x30, [sp], #16
    adrp x16, main; add x16, x16, :lo12:main; br x16    ; returns to the entry's ldp

Everything is PC-relative, so the image still relocates. Only cindercore.dll is looked up in the app
folder (Discord.exe keeps DependentLoadFlags = System32); if it is missing, LoadLibraryExW fails
and Discord starts unmodded. The (already invalid) Authenticode certificate is cut off.

crash-reports-off: the crash-report gate's DSN-is-None checks (`cmn xN, #1; b.eq <no DSN>`,
mac_symbols.crash_gate_branches) become `b <no DSN>`, so Phoenix reports crash reports off and
never uploads a report listing cindercore.dll.
"""
import hashlib
import os
import struct

import buildinfo
import macho as M
import pe_arm64 as P

DLL = buildinfo.RUNTIME_DLL
LOAD_LIBRARY_SEARCH_APPLICATION_DIR = 0x200
SECTION = b".vpload\0"
CHARACTERISTICS = 0x60000060                    # code | initialized data | execute | read
MAX_IMPORT_DLLS = 4096
MAX_IMPORTS = 1 << 20

PACIBSP, AUTIBSP, RET = 0xD503237F, 0xD50323FF, 0xD65F03C0
STP_FP_LR, MOV_FP_SP, LDP_FP_LR = 0xA9BF7BFD, 0x910003FD, 0xA8C17BFD
BLR_X16, BR_X16, MOV_X1_XZR = 0xD63F0200, 0xD61F0200, 0xAA1F03E1


class PatchError(P.PeError):
    """The edit can't be made on this build: the reason is the message."""


# --- encoders (A64)

def adrp(rd, pc, target):
    imm = (target >> 12) - (pc >> 12)
    if not -(1 << 20) <= imm < (1 << 20):
        raise PatchError(f"adrp at {pc:#x}: {target:#x} is out of reach")
    return 0x90000000 | ((imm & 3) << 29) | (((imm >> 2) & 0x7FFFF) << 5) | rd


def add_lo12(rd, rn, target):
    return 0x91000000 | ((target & 0xFFF) << 10) | (rn << 5) | rd


def ldr_lo12(rt, rn, target):
    if target & 7:
        raise PatchError(f"ldr: {target:#x} is not 8-byte aligned")
    return 0xF9400000 | (((target & 0xFFF) >> 3) << 10) | (rn << 5) | rt


def movz_w(rd, imm16):
    return 0x52800000 | (imm16 << 5) | rd


def b(pc, target):
    d = target - pc
    if d % 4 or not -(1 << 27) <= d < (1 << 27):
        raise PatchError(f"b at {pc:#x}: {target:#x} is out of reach")
    return 0x14000000 | ((d >> 2) & 0x3FFFFFF)


def _sext(v, bits):
    return v - (1 << bits) if v & (1 << (bits - 1)) else v


def bl_target(pc, w):
    """The target of a BL word at pc, or None."""
    if w & 0xFC000000 != 0x94000000:
        return None
    return pc + 4 * _sext(w & 0x3FFFFFF, 26)


def beq_target(pc, w):
    """The target of a B.EQ word at pc, or None."""
    if w & 0xFF00001F != 0x54000000:
        return None
    return pc + 4 * _sext((w >> 5) & 0x7FFFF, 19)


def _word(img, rva):
    off = img.rva_to_off(rva)
    (w,) = P._unpack("<I", img.data, off, None, f"word at {rva:#x}")
    return w


def _up(v, a):
    return (v + a - 1) // a * a


# --- imports

def import_slots(img, dll):
    """{function name: IAT slot rva} of the by-name imports from dll (case-insensitive)."""
    d = img.data
    loc = img._dir_off(1, "import directory")
    if loc is None:
        return {}
    off, size = loc

    def cstr(rva, what, limit=256):
        o = img.rva_to_off(rva)
        end = d.find(b"\0", o, min(o + limit, len(d)))
        if end < 0:
            raise P.PeError(f"{what}: no NUL within {limit} bytes at {rva:#x}")
        return bytes(d[o:end])

    out = {}
    for k in range(min(size // 20, MAX_IMPORT_DLLS)):
        olt, _ts, _fc, name, iat = P._unpack("<IIIII", d, off + 20 * k, off + size, "import descriptor")
        if not name:
            break
        if cstr(name, "import dll name").lower() != dll.lower().encode():
            continue
        lookup = img.rva_to_off(olt or iat)
        for i in range(MAX_IMPORTS):
            (v,) = P._unpack("<Q", d, lookup + 8 * i, None, "import lookup table")
            if not v:
                break
            if not v >> 63:                              # by name: rva of {hint, name}
                out[cstr((v & 0x7FFFFFFF) + 2, "import name").decode("ascii", "replace")] = iat + 8 * i
        else:
            raise P.PeError(f"{dll}: more than {MAX_IMPORTS} imports")
    return out


# --- crash-reports-off

def crash_reports_off(img, sites=None):
    """[(rva, old, new, why)]: each DSN-is-None check (sites: default mac_symbols'
    crash_gate_branches) from b.eq to b, same target."""
    if sites is None:
        import mac_symbols
        sites = mac_symbols.crash_gate_branches(img)
    out = []
    for at in sites:
        w = _word(img, at)
        to = beq_target(at, w)
        if to is None:
            raise PatchError(f"crash gate: {at:#x} is not a b.eq ({w:#010x})")
        out.append((at, struct.pack("<I", w), struct.pack("<I", b(at, to)),
                    f"crash gate DSN check {at:#x} -> b {to:#x} (no DSN: crash reports off)"))
    return out


# --- the entry loader

def entry_shape(img):
    """(rva of the entry's `bl cookie`, cookie, main): the MSVC ARM64 mainCRTStartup, or PatchError."""
    opt = img.opt_off
    (entry,) = P._unpack("<I", img.data, opt + 16, None, "AddressOfEntryPoint")
    words = [_word(img, entry + 4 * k) for k in range(8)]
    pac = words[0] == PACIBSP
    w = words[1:] if pac else words
    want = [STP_FP_LR, MOV_FP_SP, None, None, LDP_FP_LR] + ([AUTIBSP, RET] if pac else [RET])
    at = entry + (4 if pac else 0) + 8
    cookie, main = bl_target(at, w[2]), bl_target(at + 4, w[3])
    if any(x is not None and x != y for x, y in zip(want, w)) or cookie is None or main is None:
        raise PatchError(f"entry loader: unexpected entry shape at {entry:#x}: "
                         + " ".join(f"{x:08x}" for x in words))
    return at, cookie, main


def stub(va, cookie, main, iat, dll=DLL):
    """The .vpload section's bytes (stub, int3-style padding, the DLL name) for a section at va."""
    name_at = 0x40
    words = [STP_FP_LR, MOV_FP_SP]
    pc = lambda: va + 4 * len(words)
    words += [adrp(16, pc(), cookie)]
    words += [add_lo12(16, 16, cookie), BLR_X16]
    words += [adrp(0, pc(), va + name_at)]
    words += [add_lo12(0, 0, va + name_at), MOV_X1_XZR, movz_w(2, LOAD_LIBRARY_SEARCH_APPLICATION_DIR)]
    words += [adrp(16, pc(), iat)]
    words += [ldr_lo12(16, 16, iat), BLR_X16, LDP_FP_LR]
    words += [adrp(16, pc(), main)]
    words += [add_lo12(16, 16, main), BR_X16]
    code = struct.pack(f"<{len(words)}I", *words)
    assert len(code) <= name_at
    return code + struct.pack("<I", 0xD4200000) * ((name_at - len(code)) // 4) + dll.encode("utf-16-le") + b"\0\0"


def entry_loader(img, dll=DLL):
    """The entry loader's edits in build.json form: strip_cert (when signed), the PE header's byte
    edits (their rvas are their offsets), the entry's two BLs and the append_section."""
    d = img.data
    pe = img.pe_off
    opt = img.opt_off
    nsec, optsz = struct.unpack_from("<H", d, pe + 6)[0], struct.unpack_from("<H", d, pe + 20)[0]
    salign, falign = struct.unpack_from("<II", d, opt + 32)
    (hdr_size,) = struct.unpack_from("<I", d, opt + 60)
    if not salign or salign % 0x1000 or not falign:
        raise PatchError(f"entry loader: SectionAlignment {salign:#x}, FileAlignment {falign:#x}")
    iat = import_slots(img, "kernel32.dll").get("LoadLibraryExW")
    if iat is None:
        raise PatchError("entry loader: no kernel32!LoadLibraryExW import")
    at, cookie, main = entry_shape(img)
    edits = []
    end = len(d)
    cert_off, cert_size = img.dirs[4]                   # a file offset, not an rva
    if cert_off:
        if cert_off + cert_size > len(d) or cert_off < max(ro + rs for _, _, ro, rs in img.pe_secs.values()):
            raise PatchError(f"entry loader: the certificate ({cert_size:#x} at {cert_off:#x}) isn't at the end")
        edits.append({"kind": "strip_cert", "offset": hex(cert_off), "size": cert_size, "file_size": len(d),
                      "blob_sha256": hashlib.sha256(d[cert_off:cert_off + cert_size]).hexdigest(),
                      "why": "drop the Authenticode certificate (and anything after it)"})
        end = cert_off
    va = _up(max(rva + max(vs, rs) for rva, vs, _, rs in img.pe_secs.values()), salign)
    raw_off = _up(end, falign)
    body = stub(va, cookie, main, iat, dll)
    raw_size = _up(len(body), falign)
    st = opt + optsz
    first_raw = min((ro for _, _, ro, rs in img.pe_secs.values() if rs), default=0)
    if not hdr_size or hdr_size > min(first_raw, len(d)) or optsz < 112 + 8 * 5:
        raise PatchError(f"entry loader: SizeOfHeaders {hdr_size:#x} / optional header {optsz:#x} don't fit")
    if st + 40 * (nsec + 1) > hdr_size:
        raise PatchError("entry loader: no room for another section header")
    old = bytes(d[:hdr_size])
    new = bytearray(old)
    struct.pack_into("<8sIIIIIIHHI", new, st + 40 * nsec, SECTION, len(body), va, raw_size, raw_off,
                     0, 0, 0, 0, CHARACTERISTICS)
    struct.pack_into("<H", new, pe + 6, nsec + 1)
    struct.pack_into("<I", new, opt + 56, _up(va + len(body), salign))     # SizeOfImage
    struct.pack_into("<I", new, opt + 64, 0)                                # CheckSum
    struct.pack_into("<II", new, opt + 112 + 8 * 4, 0, 0)                   # security directory
    i = 0
    while i < hdr_size:                       # header changes as byte edits, runs at most 8 bytes apart
        if new[i] == old[i]:
            i += 1
            continue
        j = k = i
        while k < hdr_size and k - j <= 8:
            if new[k] != old[k]:
                j = k
            k += 1
        edits.append({"rva": hex(i), "old": old[i:j + 1].hex(), "new": bytes(new[i:j + 1]).hex(),
                      "why": "PE header: .vpload section, SizeOfImage, CheckSum, security dir"})
        i = j + 1
    two = struct.pack("<II", adrp(16, at, va), BLR_X16)
    off = img.rva_to_off(at)
    edits.append({"rva": hex(at), "old": bytes(d[off:off + 8]).hex(), "new": two.hex(),
                  "why": f"entry bl cookie; bl main -> adrp x16, .vpload stub {va:#x}; blr x16 (loads {dll})"})
    edits.append({"kind": "append_section", "name": ".vpload", "rva": hex(va), "offset": hex(raw_off),
                  "raw_size": raw_size, "characteristics": hex(CHARACTERISTICS), "body": body.hex(),
                  "why": f"stub: security cookie, load {dll} from the app folder, then {main:#x}"})
    return edits


def edits(img, dll=DLL, crash_sites=None):
    """Every win arm64 edit of Discord.exe in build.json form ({"patch", "rva"/"kind", ...}), with
    each byte edit's file offset: crash-reports-off, then the entry loader."""
    out = [{"patch": "crash-reports-off", "rva": hex(rva), "old": old.hex(), "new": new.hex(), "why": why}
           for rva, old, new, why in crash_reports_off(img, crash_sites)]
    out += [{"patch": "entry-loader", **e} for e in entry_loader(img, dll)]
    hdr = struct.unpack_from("<I", img.data, img.opt_off + 60)[0]
    for e in out:
        if "kind" not in e:
            rva = int(e["rva"], 16)
            e["offset"] = hex(rva if rva < hdr else img.rva_to_off(rva))
    return out


def write_patched(src, dst, edits, chunk=1 << 24):
    """Write src with the edits (build.json form, byte edits with "offset") to dst, as
    mapapply.apply_file would, streaming: strip_cert, byte edits, append_section."""
    size = os.path.getsize(src)
    end = size
    for e in edits:
        if e.get("kind") == "strip_cert":
            if e["file_size"] != size:
                raise PatchError("strip_cert: the file isn't the one the edits were made from")
            end = min(end, int(e["offset"], 16))
    with open(src, "rb") as f, open(dst, "wb") as g:
        left = end
        while left:
            buf = f.read(min(chunk, left))
            if not buf:
                raise PatchError(f"{src}: shorter than {end:#x}")
            g.write(buf)
            left -= len(buf)
    with open(dst, "r+b") as g:
        for e in edits:
            if "kind" in e:
                continue
            off, old, new = int(e["offset"], 16), bytes.fromhex(e["old"]), bytes.fromhex(e["new"])
            g.seek(off)
            if g.read(len(old)) != old:
                raise PatchError(f"the old bytes at {off:#x} don't match")
            g.seek(off)
            g.write(new)
        for e in edits:
            if e.get("kind") == "append_section":
                off, body = int(e["offset"], 16), bytes.fromhex(e["body"])
                g.seek(0, 2)
                g.write(b"\0" * (off - g.tell()))
                g.write(body + b"\0" * (e["raw_size"] - len(body)))

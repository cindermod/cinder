"""Checks the Linux files of a release without running them: that they load wherever Phoenix runs, that
libcinder.so's debug data is beside it and not in it, and which version it was built as.

  python3 runtime/tools/check_linux_abi.py [runtime/out/libcinder.so]     (with libcinder.so.debug beside it)

libcinder.so is preloaded into Phoenix, so it must load on every system Phoenix runs on. Phoenix
2.0.101989 needs at most GLIBC_2.35 and GLIBCXX_3.4.30 (Ubuntu 22.04, whose libstdc++ is GCC 12's); a lib built on a
newer system binds some symbols to newer versions (glibc 2.44's cosh/sinh, 2.38's
__isoc23_strtol...) and then the dynamic loader refuses it, so Discord does not start at all.
tools/build_linux_release.sh builds it against that floor and runs this check, as do
install/make_manifest.py --collect and tools/release.py. Standard library only: a release is also put
together on Windows and macOS, without GNU objdump.
"""
import re, struct, sys

# Phoenix's own floor (objdump -T bin/discord-phoenix: GLIBC_2.35, GLIBCXX_3.4.30), which is
# Ubuntu 22.04's glibc and libstdc++ (CXXABI_1.3.13 there). Raise these only when Phoenix does.
FLOOR = {"GLIBC": (2, 35), "GLIBCXX": (3, 4, 30), "CXXABI": (1, 3, 13)}
# The libraries it may need: Phoenix needs each of them itself. With another one (a sanitizer build's libasan, a
# library that somebody links one day) it doesn't load where that isn't installed. What Cinder can do without, such as
# libcurl, it opens while it runs.
LIBRARIES = {"libstdc++.so.6", "libm.so.6", "libgcc_s.so.1", "libc.so.6", "ld-linux-x86-64.so.2"}
# The functions that libcinder.so gives to the whole program. It is preloaded, so its names come before everybody
# else's: these six of libc's on purpose (platform/linux/exit.cpp, first.cpp, relaunch.cpp and win32.cpp), anything else by mistake.
EXPORTS = {"_exit", "execvp", "flock", "posix_spawnp", "sigaction", "signal", "vp_init"}


def sections(data):
    """{name: (type, offset, size, link)} of an ELF64 file's sections, empty when it has no section table."""
    offset, = struct.unpack_from("<Q", data, 40)
    stride, count, names = struct.unpack_from("<HHH", data, 58)
    if not offset or not count:
        return {}
    if stride != 64 or names >= count or offset + count * stride > len(data):
        raise ValueError("invalid ELF section table")
    found = [struct.unpack_from("<IIQQQQII", data, offset + i * stride) for i in range(count)]
    start, size = found[names][4:6]
    text = data[start:start + size]
    return {text[name:text.find(b"\0", name)].decode("ascii", "replace"): (kind, at, length, link)
            for name, kind, _, _, at, length, link, _ in found}


def build_id(data):
    """The id that the linker gave this build, "" without one. A library and its debug file have the same."""
    _, at, size, _ = sections(data).get(".note.gnu.build-id", (0, 0, 0, 0))
    if size < 16 or at + size > len(data):
        return ""
    name, length, kind = struct.unpack_from("<III", data, at)
    return data[at + 16:at + 16 + length].hex() if (name, kind) == (4, 3) and length <= size - 16 else ""


def exports(data):
    """The names of the functions that a library offers. Without the weak ones: those are C++ templates."""
    found = sections(data)
    _, at, size, _ = found.get(".dynsym", (0, 0, 0, 0))
    _, start, length, _ = found.get(".dynstr", (0, 0, 0, 0))
    names = data[start:start + length]
    out = set()
    for name, info, _, section in struct.iter_unpack("<IBBH16x", data[at:at + size // 24 * 24]):
        if info == 0x12 and section:   # STB_GLOBAL, STT_FUNC, defined here
            out.add(names[name:names.find(b"\0", name)].decode("ascii", "replace"))
    return out


def built_as(data):
    """The version that a libcinder.so was built as, "1.2.3+1a2b3c4" as tools/version.py --full says it, or "": the
    text of js/cinder/version.js (embed_js.py), which every build has inside."""
    found = re.search(rb'export const version = "([^"]*)";\s*export const gitHash = "([^"]*)";', data)
    version, commit = (x.decode("ascii", "replace") for x in found.groups()) if found else ("", "")
    return f"{version}+{commit}" if commit else version


def check(data, key="libcinder.so"):
    """Check the release target and loader requirements of libcinder.so or cinder-scan (key) without running it.
    ValueError says what is wrong."""
    if len(data) < 64 or data[:7] != b"\x7fELF\x02\x01\x01":
        raise ValueError("expected a 64-bit little-endian ELF")
    kind, machine, version = struct.unpack_from("<HHI", data, 16)
    scanner = key == "cinder-scan"
    if machine != 62:
        raise ValueError(f"expected x86-64, got e_machine {machine}")
    if version != 1 or kind not in ((2, 3) if scanner else (3,)):
        raise ValueError("expected an executable or PIE" if scanner else "expected a shared library")
    phoff, = struct.unpack_from("<Q", data, 32)
    ehsize, stride, count = struct.unpack_from("<HHH", data, 52)
    if ehsize != 64 or stride != 56 or phoff < 64 or phoff + count * stride > len(data):
        raise ValueError("invalid ELF program header table")
    loads, dynamic, needed, stack = [], {}, [], None
    for i in range(count):
        typ, flags, offset, addr, _, size, _, _ = struct.unpack_from("<IIQQQQQQ", data, phoff + i * stride)
        if offset + size > len(data):
            raise ValueError("truncated ELF segment")
        if typ == 1:  # PT_LOAD
            loads.append((addr, offset, size, flags))
        elif typ == 3:  # PT_INTERP
            raise ValueError("expected a static scanner" if scanner else "expected a shared library")
        elif typ == 0x6474E551:  # PT_GNU_STACK
            stack = flags
        elif typ == 2:  # PT_DYNAMIC (also present in static PIE)
            if size % 16:
                raise ValueError("invalid dynamic table")
            for pos in range(offset, offset + size, 16):
                tag, value = struct.unpack_from("<QQ", data, pos)
                if tag == 0:
                    break
                if tag == 1:  # DT_NEEDED
                    needed.append(value)
                dynamic[tag] = value
    if not any(size and flags & 1 for _, _, size, flags in loads):
        raise ValueError("missing executable load segment")
    if scanner:
        if needed:
            raise ValueError("expected a static scanner")
        return

    # Check version names in the dynamic string table only, so strings in bundled JS cannot affect the result.
    start, length = dynamic.get(5, -1), dynamic.get(10, 0)  # DT_STRTAB, DT_STRSZ
    for addr, offset, size, _ in loads:
        if length and addr <= start and start + length <= addr + size:
            begin = offset + start - addr
            strings = data[begin:begin + length]
            break
    else:
        raise ValueError("missing dynamic string table")
    libraries = {strings[at:strings.find(b"\0", at)].decode("ascii", "replace") for at in needed}
    if libraries - LIBRARIES:
        raise ValueError(f"needs {', '.join(sorted(libraries - LIBRARIES))}, which not everybody has: Discord would start without Cinder there")
    if stack is None or stack & 1:
        raise ValueError("asks for a stack that code can run on, which newer systems refuse")
    # GLIBC_ABI_DT_RELR and the like: newer linkers can pack a library in a way that only a newer glibc reads
    odd = re.search(rb"(?:^|\0)(GLIBC_[A-Z]\w*)(?=\0)", strings)
    if odd:
        raise ValueError(f"needs {odd[1].decode()}, which Phoenix's oldest glibc doesn't have")
    versions = re.findall(rb"(?:^|\0)(GLIBC|GLIBCXX|CXXABI)_([0-9]+(?:\.[0-9]+)+)(?=\0)", strings)
    if not any(lib == b"GLIBC" for lib, _ in versions):
        raise ValueError("no GLIBC version requirements found")
    for lib, number in versions:
        if tuple(map(int, number.split(b"."))) > FLOOR[lib.decode()]:
            raise ValueError(f"{lib.decode()}_{number.decode()} exceeds Phoenix's ABI floor")
    if any(name.startswith((".debug_", ".zdebug_")) for name in sections(data)):
        raise ValueError("has its debug data inside, most of the download: only for local builds")
    found = exports(data)
    if EXPORTS - found:
        raise ValueError(f"doesn't export {', '.join(sorted(EXPORTS - found))}, which has to come before libc's or is looked up by name")
    if found - EXPORTS:
        some = sorted(found - EXPORTS)
        raise ValueError(f"exports {len(some)} functions that would come before those of Phoenix's libraries: {', '.join(some[:5])}")


def check_debug(library, debug):
    """ValueError unless debug is the debug data of exactly this library (both as bytes)."""
    if debug[:7] != b"\x7fELF\x02\x01\x01" or len(debug) < 64 or ".debug_info" not in sections(debug):
        raise ValueError("libcinder.so.debug has no debug data")
    if not build_id(library):
        raise ValueError("libcinder.so has no build id, so nobody can tell which debug data is its own")
    if build_id(library) != build_id(debug):
        raise ValueError("libcinder.so.debug is from another build of libcinder.so")


def main(argv):
    path = argv[1] if len(argv) > 1 else "runtime/out/libcinder.so"
    try:
        with open(path, "rb") as f:
            library = f.read()
        check(library)
        with open(path + ".debug", "rb") as f:
            check_debug(library, f.read())
    except (OSError, ValueError, struct.error) as e:
        print(f"{path}: {e}. Build releases with runtime/tools/build_linux_release.sh.", file=sys.stderr)
        return 1
    print(f"{path}: within Phoenix's floor (GLIBC_2.35, GLIBCXX_3.4.30, CXXABI_1.3.13), {len(library)} bytes, "
          f"debug data beside it, build id {build_id(library)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

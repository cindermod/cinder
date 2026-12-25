"""Per-OS adapters for the patch map pipeline (tools/mappipeline.py; docs/patch-maps.md).

An adapter knows one Discord platform's builds: how its .distro unpacks into a stock folder, which
file is the main executable, how the patcher scans it (into a folder with build.json, vp-symbols.json
and the patched files, as patcher/update.py writes for Windows), and how a map's edits are applied
and checked on its files. adapter(platform, arch) raises NotScannable, with the reason, for a target
the pipeline can't make maps for yet; fetch skips those.

"win" x64 and "linux" x64 are wired in, and "osx", "ios" and "android" arm64 (symbols-only, with
the mac arm64 finders; android through patcher/elf_arm64.py). "win" arm64 is wired in too, with
the mac arm64 finders through patcher/pe_arm64.py: symbols, fields and two edits, checked
statically only (no ARM64 runtime yet, no device check). A platform with more than one arch may have an adapter per arch
(ARCH_PLATFORMS); adapter() picks it.
"""
import hashlib
import json
import os
import re
import shutil
import struct
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATCHER = os.path.join(REPO, "patcher")
sys.path.insert(0, PATCHER)
import mapapply  # noqa: E402


class NotScannable(Exception):
    """The pipeline can't make maps for this platform or arch yet; str(e) says why."""


# What a package may unpack to. The largest of Discord's is 1.0 GB from 0.36, with a file of 0.6 GB.
MAX_UNPACKED = 4 << 30
MAX_RATIO = 20                   # times its own size
MAX_FILE = 2 << 30
MAX_FILES = 100_000
MAX_NAME = 1 << 12
MAX_LIST = 4 << 20                   # bytes of the list of files at the end of a zip; an app's is well under 1 MB


class _Limit:
    """Counts what comes out of a package of `packed` bytes, and stops it when it is too much. Its
    headers can say anything, so only what really comes counts."""

    def __init__(self, packed):
        self.most = self.left = min(MAX_UNPACKED, max(16 << 20, MAX_RATIO * packed))
        self.files = 0

    def took(self, data):
        self.left -= len(data)
        if self.left < 0:
            raise ValueError(f"the package unpacks to more than {self.most >> 20} MB: refused")
        return data

    def file(self, size):
        self.files += 1
        if self.files > MAX_FILES:
            raise ValueError(f"the package has more than {MAX_FILES} files: refused")
        if not 0 <= size <= MAX_FILE:
            raise ValueError(f"the package has a file of {size} bytes: refused")


class _Unbrotli:
    """A brotli file read as what is inside it, about a megabyte at a time: the tar (up to 1 GB) is
    never written to disk, which takes longer than unpacking it, nor held in memory."""

    def __init__(self, f, limit):
        import brotli
        self.f, self.d, self.have, self.limit = f, brotli.Decompressor(), bytearray(), limit
        if not hasattr(self.d, "can_accept_more_data"):
            raise RuntimeError("the Python package brotli is too old to unpack safely: 1.2 or newer is needed")

    def read(self, n):
        while len(self.have) < n and not self.d.is_finished():
            chunk = self.f.read(1 << 18) if self.d.can_accept_more_data() else b""
            got = self.limit.took(self.d.process(chunk, output_buffer_limit=1 << 20))
            if not chunk and not got and not self.d.is_finished():      # after the last chunk there is still more to come out
                raise ValueError("the package ends in the middle")
            self.have += got
        out = bytes(self.have[:n])
        del self.have[:n]
        return out


class _Part:
    """The next `size` bytes of src, as a file."""

    def __init__(self, src, size):
        self.src, self.left = src, size

    def read(self, n):
        n = min(n, self.left)
        got = self.src.read(n)
        if len(got) < n:
            raise ValueError("the package ends in the middle")
        self.left -= n
        return got


def _tar(src, limit):
    """(name, whether it is a regular file, its content) of each entry of the tar src. Its own small
    reader: Python's keeps whatever a header asks for in memory. Discord's packages have files and GNU
    long names; links, folders and devices are passed over, and any other kind of entry is refused."""
    long_name = None
    while any(head := src.read(512)):
        if len(head) < 512:
            raise ValueError("the package ends in the middle")
        try:
            size, checksum = int(head[124:136].strip(b" \0") or b"0", 8), int(head[148:156].strip(b" \0"), 8)
        except ValueError:
            raise ValueError("the package has a broken tar header") from None
        if checksum != sum(head) - sum(head[148:156]) + 8 * 32:
            raise ValueError("the package has a broken tar header")
        kind = head[156:157]
        limit.file(size)
        body = _Part(src, size)
        if kind in b"LK":
            if size > MAX_NAME:
                raise ValueError(f"the package has a name of {size} bytes: refused")
            text = body.read(size)
            if kind == b"L":
                long_name = text
        elif kind in b"\x00" b"0123456":
            name, prefix = head[:100], head[345:500] if head[257:263] == b"ustar\0" else b""
            name, prefix = (x.split(b"\0")[0] for x in (long_name or name, prefix))
            long_name = None
            yield (prefix + b"/" if prefix else b"").decode("utf-8", "surrogateescape") + \
                name.decode("utf-8", "surrogateescape"), kind in b"\x00" b"0", body
        else:
            raise ValueError(f"the package has a tar entry of a kind Discord's don't have ({kind!r}): refused")
        while body.left:
            body.read(1 << 20)
        src.read(-size % 512)


def unpack_distro(distro, dest, wants=None, keep=None):
    """Discord's .distro (brotli tar, app under files/) into dest, in Python only (no tar or 7z), on
    any host OS. Only regular files are written (links and devices are skipped), never outside
    dest, and with wants(rel) only the files it accepts (rel: the path under files/, "/"-separated).
    A package that unpacks to too much is refused as soon as it does (_Limit). dest must be new.
    Returns it. keep (ownfolder.Unpacked): the files stay open in it, so their space can be given back
    later."""
    os.makedirs(dest)                           # fails when there is one
    with open(distro, "rb") as src:
        limit = _Limit(os.fstat(src.fileno()).st_size)
        for name, regular, body in _tar(_Unbrotli(src, limit), limit):
            name = name.replace("\\", "/")
            while name.startswith("./"):
                name = name[2:]
            if not name.startswith("files/") or not regular:
                continue
            rel = name[len("files/"):]
            if not (parts := _place(rel)) or wants and not wants(rel):
                continue
            _write(os.path.join(dest, *parts), body, keep)
    return dest


def _write(path, src, keep):
    if keep is not None:
        out = keep.make(path)
        shutil.copyfileobj(src, out, 1 << 20)
        out.flush()
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "xb") as out:
        shutil.copyfileobj(src, out, 1 << 20)


def _place(rel):
    """The parts of rel, a name in a package, or None when it can't be a file inside the folder on every
    system: "..", drives, and names Windows reads as something else ("CON", "a. ")."""
    try:
        return mapapply._parts(rel)
    except mapapply.MapError:
        return None


class _Counted:
    """The file src, with what is read from it counted in limit."""

    def __init__(self, src, limit):
        self.src, self.limit = src, limit

    def read(self, n):
        return self.limit.took(self.src.read(n))


def unpack_zip(archive, dest, wants, keep=None):
    """The files wants(rel) accepts from a zip (an IPA or APK) into dest, in Python only: regular
    files only, never outside dest, which must be new, and not more than _Limit allows. Returns dest.
    keep: as for unpack_distro."""
    import zipfile
    os.makedirs(dest)                           # fails when there is one
    limit = _Limit(os.path.getsize(archive))
    with open(archive, "rb") as f:
        _check_list(f)
        z = zipfile.ZipFile(f)
        for zi in z.infolist():
            limit.file(zi.file_size)
            rel = zi.filename.replace("\\", "/")
            mode = (zi.external_attr >> 16) & 0o170000
            if zi.is_dir() or mode not in (0, 0o100000):    # links and the like
                continue
            if not (parts := _place(rel)) or not wants(rel):
                continue
            if zi.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):    # the ones read a bit at a time
                raise ValueError(f"{rel}: packed in a way apps aren't: refused")
            with z.open(zi) as fin:
                _write(os.path.join(dest, *parts), _Counted(fin, limit), keep)
    return dest


def _check_list(f):
    """Refuse a zip whose list of files is too long, before Python reads all of it into memory. f: the open zip."""
    size = f.seek(0, 2)
    f.seek(max(size - (1 << 16) - 22 - 20, 0))
    tail = f.read()
    end = len(tail) - 22 if tail[-22:-18] == b"PK\5\6" and tail[-2:] == b"\0\0" else tail.rfind(b"PK\5\6")     # as zipfile finds it
    if end < 0 or len(tail) - end < 22:
        raise ValueError("not a zip, or it ends in the middle")
    if tail[max(end - 20, 0):end].startswith(b"PK\6\7"):                # the form for more than 65535 files or 4 GB
        raise ValueError("the package is a zip64, which apps aren't: refused")
    if (length := struct.unpack_from("<I", tail, end + 12)[0]) > MAX_LIST:
        raise ValueError(f"the package has a list of files of {length >> 20} MB: refused")


class Platform:
    name = ""
    arches = ()                       # the arches the pipeline can scan
    not_scannable = {}                # arch -> why not (arches the feed has but the scan doesn't)

    def check(self, arch):
        """Raise NotScannable unless maps can be made for this arch."""
        if arch not in self.arches:
            raise NotScannable(self.not_scannable.get(arch) or f"{self.name} {arch}: no scan for this arch")

    def available(self):
        """(ok, why not): whether this host has what the scan needs (Python packages, a native
        helper). The pipeline skips the platform with the reason when it hasn't."""
        return True, ""

    FINDERS = None                    # the patcher/ files a scan depends on (None: all of them)

    def finders(self):
        """Which finders this host would scan with, as one string: a map made by others may be out
        of date (tools/allmaps.py makes it again). The same on every host: line endings don't count."""
        h = hashlib.sha256()
        for name in sorted(self.FINDERS or (n for n in os.listdir(PATCHER) if n.endswith(".py"))):
            with open(os.path.join(PATCHER, name), "rb") as f:
                h.update(name.encode() + b"\0" + f.read().replace(b"\r\n", b"\n"))
        return f"{self.name} patcher:{h.hexdigest()[:16]}"

    def wants(self, rel):
        """Whether the unpack keeps this file (rel: "/"-separated, under the app folder)."""
        return True

    def unpack(self, distro, dest, keep=None):
        return unpack_distro(distro, dest, self.wants, keep)

    def exe(self, stock):
        """The main executable (the one the symbols are in), relative to the stock folder."""
        raise NotImplementedError

    def channel_of(self, stock):
        """The channel the stock folder's files belong to, or None when they don't say. make_map
        refuses a map for another channel."""
        return None

    def read_sections(self, path):
        """The executable's section table for patchmap.rva_to_offset (default: PE or ELF)."""
        import patchmap
        return patchmap.read_sections(path)

    def scan(self, stock, work):
        """The patcher's scan of a stock folder into work/; returns the folder with build.json and
        vp-symbols.json. A symbols-only platform may leave build.json's edits empty and the files
        out of the folder: those files then keep their stock hash as the patched one."""
        raise NotScannable(f"{self.name}: the scan isn't wired into the pipeline yet")

    def apply_file(self, stock, edits):
        """The patched bytes of one file from its stock bytes and the map's edits for it."""
        return mapapply.apply_file(stock, edits)

    def verify(self, m, stock):
        """(problems, states) of the map against the stock folder: its file hashes and symbol heads
        (patchmap.verify)."""
        import patchmap
        return patchmap.verify(m, stock, self.exe(stock), self.read_sections)

    def old_bytes_ok(self, data, e):
        """Whether a byte edit's old bytes are at its file offset in the stock bytes."""
        off, old = int(e["offset"], 16), bytes.fromhex(e["old"])
        return data[off:off + len(old)] == old


class Win(Platform):
    name = "win"
    arches = ("x64",)
    # what update.build patches (the app exe is named after the channel), and the file that names it
    FILES = ("discord.exe", "discordptb.exe", "discordcanary.exe", "discord_media_core.dll", "discord_clips.exe",
             "discord-packaging.json")

    @property
    def FINDERS(self):
        import buildinfo
        return buildinfo.PATCHER_FILES          # what makes an installed build stale, too

    def exe(self, stock):
        """The app exe update.build patches: Discord.exe, DiscordPTB.exe or DiscordCanary.exe
        (buildinfo.app_exe: discord-packaging.json, else the channel of the install folder)."""
        import buildinfo
        return buildinfo.app_exe(stock)

    def available(self):
        import importlib.util
        lacking = [m for m in ("capstone", "pefile") if importlib.util.find_spec(m) is None]
        return (False, f"win: the scan needs {', '.join(lacking)} (patcher/requirements-scan.txt)") if lacking else (True, "")

    def wants(self, rel):
        return rel.rsplit("/", 1)[-1].lower() in self.FILES

    def scan(self, stock, work):
        """patcher/update.py's build of a stock phoenix-<build> folder (maps off, a placeholder
        runtime: maps never carry it)."""
        import update                                   # needs patcher/requirements-scan.txt
        name = os.path.basename(os.path.normpath(stock))
        if not name.startswith("phoenix-"):
            raise ValueError(f"{stock}: the stock folder must be Discord's phoenix-<build> folder")
        runtime = os.path.join(work, "cindercore-placeholder.dll")
        with open(runtime, "wb") as f:
            f.write(b"placeholder: the map only records the entry loader that loads cindercore.dll\n")
        rc = update.build(source=os.path.dirname(os.path.normpath(stock)), out=work, version=name,
                          force=True, runtime=runtime, use_maps=False)
        folder = os.path.join(work, name)
        if rc != 0:
            raise RuntimeError(f"the scan of {name} failed (see {folder}*/build*.json)")
        return folder


SOURCE_MARK = b"cinder-scan-source:"      # scanner/src/main.rs
OTHER_SOURCE = "was built from other source than this checkout's"


def scanner_source(repo):
    """The checksum of scanner/'s source in this checkout, as scanner/build.rs puts it into cinder-scan, or None
    when it isn't there (a copy without scanner/)."""
    top = os.path.join(repo, "scanner")
    files = ["Cargo.lock"]
    for folder, _, names in os.walk(os.path.join(top, "src")):
        rel = os.path.relpath(folder, top).replace(os.sep, "/")
        files += [f"{rel}/{n}" for n in names if n.endswith(".rs")]
    if len(files) == 1:
        return None
    h = hashlib.sha256()
    try:
        for name in sorted(files):
            with open(os.path.join(top, *name.split("/")), "rb") as f:
                data = f.read().replace(b"\r\n", b"\n")
            h.update(f"{name}\0{len(data)}\0".encode() + data)
    except OSError:
        return None
    return h.hexdigest()


def built_from(program):
    """The checksum of the source that a cinder-scan was built from, or None: it is from before they had one."""
    with open(program, "rb") as f:
        return source_in(f.read())


def source_in(data):
    """built_from for a cinder-scan that has been read already."""
    found = re.search(re.escape(SOURCE_MARK) + rb"([0-9a-f]{64})", data)
    return found[1].decode() if found else None


class Linux(Platform):
    """Linux x64: the Phoenix binary is never patched (the runtime is preloaded), so a map is its
    symbols and fields only, with no edits. The scan is the Rust cinder-scan when this host has it,
    else patcher/phxpatch.py's Linux finders (the _lx_* ones; numpy, capstone and pefile); both
    write the same map for a build (scanner/tests/golden.sh). build.json's "scanner" says which one
    ran, and the pipeline copies it into the map's checks."""
    name = "linux"
    arches = ("x64",)
    not_scannable = {"arm64": "linux arm64: no arm64 finders or runtime (and Discord ships no linux arm64 build)"}
    EXE = "bin/discord-phoenix"
    PY_MODULES = ("numpy", "capstone", "pefile")          # what phxpatch imports
    SCAN_TIMEOUT = 3600

    def exe(self, stock):
        return self.EXE

    def wants(self, rel):
        return rel == self.EXE          # exact: a case variant never lands on it on a case-blind host

    def native(self):
        """(path or None, why not): the cinder-scan helper, from $CINDER_SCAN, else PATH, else
        scanner/target/release in this checkout. As patcher/linux.py's scanner_binary does, a
        $CINDER_SCAN that isn't a file is passed over (checks.scanner says what ran). So is a cinder-scan
        that was built from other source than this checkout's: it has other finders than the ones that the
        map would be noted for (mapbehind.finders)."""
        exe = "cinder-scan.exe" if os.name == "nt" else "cinder-scan"
        env = os.environ.get("CINDER_SCAN", "").strip()
        places = [os.path.abspath(env) if env and os.path.isfile(env) else None, shutil.which(exe),
                  os.path.join(REPO, "scanner", "target", "release", exe)]
        source, other = scanner_source(REPO), []
        for path in places:
            if path and os.path.isfile(path):
                if source is None or built_from(path) == source:
                    return path, ""
                other.append(f"{path} {OTHER_SOURCE}")
        named = f"CINDER_SCAN={env} is not a file, " if env and not places[0] else ""
        return None, named + (", ".join(dict.fromkeys(other)) or f"no {exe} on PATH or in scanner/target/release")

    def python_ok(self):
        import importlib.util
        lacking = [m for m in self.PY_MODULES if importlib.util.find_spec(m) is None]
        return not lacking, f"the Python finders need {', '.join(lacking)} (patcher/requirements-scan.txt)"

    def scanner(self):
        """("cinder-scan", path), ("python", None), or raise NotScannable with why neither is here."""
        path, why = self.native()
        if path:
            return "cinder-scan", path
        ok, why_py = self.python_ok()
        if ok:
            return "python", None
        raise NotScannable(f"linux: needs cinder-scan ({why}; build it with cargo in scanner/), or {why_py}")

    def available(self):
        try:
            self.scanner()
        except NotScannable as e:
            return False, str(e)
        return True, ""

    def finders(self):
        """cinder-scan by its own sha256, else the Python finders."""
        kind, helper = self.scanner()
        if kind != "cinder-scan":
            return super().finders()
        import patchmap
        return f"cinder-scan sha256:{patchmap.sha256_file(helper)[:16]}"

    def scan_cmd(self, helper):
        """The helper's command line before its arguments (tests swap in a stand-in)."""
        return [helper]

    def scan_native(self, helper, binary, sha, work):
        """cinder-scan scan: (names, symbols, fields, errors)."""
        import subprocess
        out, errs = os.path.join(work, "cinder-scan-map.json"), os.path.join(work, "cinder-scan-errors.json")
        r = subprocess.run(self.scan_cmd(helper) + ["scan", binary, "--out", out, "--errors", errs,
                                                    "--sha256", sha, "--progress"],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=self.SCAN_TIMEOUT)
        if r.returncode != 0:
            tail = r.stderr.decode("utf-8", "replace").strip().splitlines()[-5:]
            raise RuntimeError(f"cinder-scan exited with {r.returncode}: {' / '.join(tail)}")
        names = None
        for line in r.stdout.decode("utf-8", "replace").splitlines():
            line = line.strip()
            if line.startswith("{"):
                ev = json.loads(line)
                if "names" in ev:
                    names = ev["names"]
                    break
        if names is None:
            raise RuntimeError("cinder-scan printed no symbol names (--progress)")
        with open(out, encoding="utf-8") as f:
            m = json.load(f)
        with open(errs, encoding="utf-8") as f:
            errors = [tuple(e) for e in json.load(f)]
        return names, m["symbols"], m["fields"], errors

    def scan_python(self, binary):
        """patcher/phxpatch.py's Linux scan, as patcher/linux.py runs it: (names, symbols, fields,
        errors)."""
        import phxpatch
        img = phxpatch.open_image(binary)
        names = phxpatch.symbol_names(img)
        syms, errors = phxpatch.symbols(img)
        fields, ferrors = phxpatch.linux_fields(img)
        return names, syms, fields, [tuple(e) for e in errors + ferrors]

    def scanner_id(self, kind, helper):
        """What made the map, for its checks: the helper's sha256, or a hash over every patcher module,
        the finders included. (Not the hash linux.py keys its scan cache by: that one covers only the
        modules of the Linux app.)"""
        import patchmap
        if kind == "cinder-scan":
            return f"cinder-scan sha256:{patchmap.sha256_file(helper)}"
        import buildinfo
        names = sorted(n for n in os.listdir(PATCHER) if n.endswith(".py"))
        return f"python phxpatch patcher:{buildinfo.patcher_hash(PATCHER, names)}"

    def scan(self, stock, work):
        """The binary's symbols and fields into work/<phoenix-build>/ (build.json with no edits and
        vp-symbols.json; the binary isn't copied, so its patched hash stays its stock one). A
        required symbol not found, or a field finder that failed, fails the scan as a required
        symbol does on Windows; an optional symbol not found goes to the map's "missing"."""
        import patchmap
        import cinder_symbols
        name = os.path.basename(os.path.normpath(stock))
        if not name.startswith("phoenix-"):
            raise ValueError(f"{stock}: the stock folder must be named phoenix-<build>")
        binary = os.path.join(stock, *self.EXE.split("/"))
        if not os.path.isfile(binary):
            raise ValueError(f"{stock}: no {self.EXE}")
        kind, helper = self.scanner()
        sha = patchmap.sha256_file(binary)
        if kind == "cinder-scan":
            names, syms, fields, errors = self.scan_native(helper, binary, sha, work)
        else:
            names, syms, fields, errors = self.scan_python(binary)
        required = set(cinder_symbols.required("l"))
        optional = {n for n in names if cinder_symbols.is_declared(n) and n not in required}
        why = {}
        for n, e in errors:
            why.setdefault(n, e)
        hard, warnings = [], []
        for n in names:
            if n in syms:
                continue
            e = why.get(n, "not in this Discord build")
            (warnings if n in optional else hard).append({"patch": f"symbol:{n}", "error": e})
        hard += [{"patch": n, "error": e} for n, e in errors if n not in names]   # "fields"
        folder = os.path.join(work, name)
        os.makedirs(folder, exist_ok=True)
        info = {"version": name, "status": "failed" if hard else "ok", "scanner": self.scanner_id(kind, helper),
                "sources": {self.EXE: sha}, "edits": [], "errors": hard, "warnings": warnings}
        with open(os.path.join(folder, "build.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(info, f, indent=2)
        vp = {"version": f"linux-{sha[:12]}",
              "symbols": {n: {"rva": int(s["rva"]), "head": s["head"]} for n, s in syms.items()},
              "fields": fields}
        with open(os.path.join(folder, "vp-symbols.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(vp, f, indent=2)
        if hard:
            raise RuntimeError(f"the scan of {name} failed: " + "; ".join(f"{e['patch']}: {e['error']}" for e in hard))
        return folder

    def patch(self, img, syms, names, stock, folder, exe):
        """(edits, errors, symbols, names): the byte edits of exe in build.json form, with the
        patched file written to folder/exe when there are any; errors in build.json form. Default:
        none (a symbols-only map, the file keeps its stock hash as the patched one)."""
        return [], [], syms, names

    def verify(self, m, stock):
        """patchmap.verify for the file hashes; the symbol heads are checked against the binary as
        the scanners read it: each PT_LOAD at its address and .rela.dyn's R_X86_64_RELATIVE
        relocations applied for a load base of 0 (phxpatch.ElfImage), so a head in the GOT or
        .data.rel.ro matches as scanned."""
        import patchmap
        problems, states = patchmap.verify({**m, "symbols": {}}, stock)
        exe = self.exe(stock)
        path = os.path.join(stock, *exe.split("/"))
        if not m.get("symbols"):
            return problems, states
        if not os.path.isfile(path):
            return problems + [f"{exe}: missing, symbols not checked"], states
        try:
            img = LoadedElf(path)
        except ValueError as e:
            return problems + [f"{e}, symbols not checked"], states
        wants = {n: (int(s["rva"], 0) if isinstance(s["rva"], str) else int(s["rva"]), bytes.fromhex(s["head"]))
                 for n, s in m["symbols"].items()}
        got = img.read_many([(rva, len(h)) for rva, h in wants.values()])
        for (n, (rva, want)), have in zip(wants.items(), got):
            if have is None:
                problems.append(f"symbol {n}: rva {hex(rva)} is not in {exe}")
            elif have != want:
                problems.append(f"symbol {n}: bytes at {hex(rva)} are {have.hex()}, the map says {want.hex()}")
        return problems, states


class LoadedElf:
    """An x86-64 ELF read as phxpatch.ElfImage maps it (PT_LOAD segments at their addresses, zero
    past each one's file bytes, R_X86_64_RELATIVE relocations from .rela.dyn applied at load base
    0), for a few short reads. Plain Python: no numpy, any host."""

    def __init__(self, path):
        import struct
        self.path = path
        with open(path, "rb") as f:
            hdr = f.read(64)
            # ELFCLASS64, ELFDATA2LSB, and all of e_machine (EM_X86_64 = 62): a big-endian file or
            # another machine whose low byte is 0x3e is refused, not read with the wrong layout.
            if (len(hdr) < 64 or hdr[:6] != b"\x7fELF\x02\x01" or
                    struct.unpack_from("<H", hdr, 18)[0] != 62):
                raise ValueError(f"{path}: not an x86-64 ELF64")
            try:
                phoff, shoff = struct.unpack_from("<QQ", hdr, 0x20)
                phentsize, phnum, shentsize, shnum, shstrndx = struct.unpack_from("<HHHHH", hdr, 0x36)
                self.loads = []
                for i in range(phnum):
                    f.seek(phoff + i * phentsize)
                    p_type, _, p_off, p_vaddr, _, p_filesz, p_memsz, _ = struct.unpack("<IIQQQQQQ", f.read(56))
                    if p_type == 1:
                        self.loads.append((p_vaddr, p_memsz, p_off, p_filesz))
                self.rela = None
                if shoff and shnum:
                    f.seek(shoff)
                    raw = f.read(shentsize * shnum)
                    shdrs = [struct.unpack_from("<IIQQQQIIQQ", raw, i * shentsize) for i in range(shnum)]
                    f.seek(shdrs[shstrndx][4])
                    strtab = f.read(shdrs[shstrndx][5])
                    for h in shdrs:
                        end = strtab.find(b"\0", h[0])
                        if strtab[h[0]:end] == b".rela.dyn":
                            self.rela = (h[4], h[5])
            except struct.error:
                raise ValueError(f"{path}: cut short") from None

    def _raw(self, f, va, n):
        """n bytes at va as mapped before relocation, or None when va isn't in a segment."""
        for v, memsz, off, filesz in self.loads:
            if v <= va < v + memsz:
                out = bytearray(n)
                k = max(0, min(n, filesz - (va - v)))
                if k:
                    f.seek(off + va - v)
                    out[:k] = f.read(k)
                return out
        return None

    def read_many(self, wants):
        """[bytes or None] for each (va, n), relocations applied."""
        import struct
        with open(self.path, "rb") as f:
            got = [self._raw(f, va, n) for va, n in wants]
            if self.rela:
                near = {}                       # each reloc offset that could touch a read -> reads
                for i, (va, n) in enumerate(wants):
                    if got[i] is not None:
                        for o in range(va - 7, va + n):
                            near.setdefault(o, []).append(i)
                f.seek(self.rela[0])
                left = self.rela[1] - self.rela[1] % 24
                while left > 0:
                    chunk = f.read(min(left, 24 << 16))
                    if not chunk:
                        break
                    left -= len(chunk)
                    for r_off, r_info, r_add in struct.iter_unpack("<QQQ", chunk[:len(chunk) - len(chunk) % 24]):
                        if r_off in near and r_info & 0xFFFFFFFF == 8:      # R_X86_64_RELATIVE
                            val = (r_add & 0xFFFFFFFFFFFFFFFF).to_bytes(8, "little")
                            for i in near[r_off]:
                                va, n = wants[i]
                                for k in range(8):
                                    if 0 <= r_off + k - va < n:
                                        got[i][r_off + k - va] = val[k]
        return [None if g is None else bytes(g) for g in got]


def macho_sections(path):
    """[(rva, vmsize, fileoff, filesize)] of a thin arm64 Mach-O's file-backed segments, rva from
    the __TEXT segment's vmaddr (as macho.MachOImage counts), for patchmap.rva_to_offset."""
    with open(path, "rb") as f:
        head = f.read(32)
        if len(head) < 32:
            raise ValueError(f"{path}: not a Mach-O")
        magic, cpu, _sub, _ftype, ncmds, sizeofcmds = struct.unpack_from("<6I", head, 0)
        if magic != 0xFEEDFACF or cpu != 0x0100000C:
            raise ValueError(f"{path}: expected a thin 64-bit arm64 Mach-O")
        cmds = f.read(sizeofcmds)
    segs, off = [], 0
    for _ in range(ncmds):
        if off + 8 > len(cmds):
            raise ValueError(f"{path}: truncated load commands")
        cmd, size = struct.unpack_from("<2I", cmds, off)
        if cmd == 0x19:                                    # LC_SEGMENT_64
            name = cmds[off + 8:off + 24].rstrip(b"\0").decode("ascii", "replace")
            segs.append((name,) + struct.unpack_from("<4Q", cmds, off + 24))
        if size < 8:
            raise ValueError(f"{path}: bad load command size")
        off += size
    base = next((va for name, va, *_ in segs if name == "__TEXT"), None)
    if base is None:
        raise ValueError(f"{path}: no __TEXT segment")
    return [(va - base, vs, fo, fs) for name, va, vs, fo, fs in segs if fs]


class Arm64Symbols(Platform):
    """A symbols-only arm64 target scanned by the mac finders (patcher/mac_symbols.py and
    mac_ui_symbols.py: the shared native_anchors rules plus arm64 locators). The binary is never
    patched by a map, so the map has no edits and the binary's patched hash is its stock one. The
    stock folder is named phoenix-<build>; image(path) opens the binary for the finders."""
    arches = ("arm64",)
    EXE = ""
    REQUIRED_KEY = None                  # cinder_symbols platform letter, or None: all optional
    PY_MODULES = ("numpy", "capstone")
    FINDERS = ("mac_symbols.py", "mac_ui_symbols.py", "macho.py", "native_anchors.py", "cinder_symbols.py")

    @property
    def tag(self):
        """vp-symbols.json's version prefix."""
        return self.name

    def exe(self, stock):
        return self.EXE

    def wants(self, rel):
        return rel == self.EXE

    def available(self):
        import importlib.util
        lacking = [m for m in self.PY_MODULES if importlib.util.find_spec(m) is None]
        if lacking:
            return False, f"{self.name}: the arm64 finders need {', '.join(lacking)} (patcher/requirements-scan.txt)"
        return True, ""

    def image(self, path):
        import macho
        return macho.MachOImage(path)

    def app_build(self, stock):
        """The app's own build number, if the stock folder has it (recorded in build.json)."""
        return None

    def find(self, img):
        """(symbols {name: rva}, fields, problems, names looked for) from both mac finders. Where mac_symbols has
        a symbol (from an anchor rule, say), that one is taken. The log says when mac_ui_symbols' own finder
        disagrees: when it finds another function, or refuses."""
        import mac_symbols
        import mac_ui_symbols
        m, problems = mac_symbols.build_map_image(img, "")
        syms = {n: s["rva"] for n, s in m["symbols"].items()}
        fields = dict(m.get("fields") or {})
        refused = []
        for n, rva in mac_ui_symbols.build(img, refused).items():
            if syms.setdefault(n, rva) != rva:
                print(f"note: {n}: {syms[n]:#x} is taken, its own Mac finder says {rva:#x}", file=sys.stderr, flush=True)
        for p in refused:
            n, _, why = str(p).partition(": ")
            if n in syms:
                print(f"note: {n}: {syms[n]:#x} is taken, its own Mac finder refuses: {why}", file=sys.stderr, flush=True)
        problems += refused
        try:
            fields.update(mac_ui_symbols.fields(img))
        except Exception as e:                          # the UI's fields are all optional
            problems.append(f"fields: {e}")
        names = mac_symbols.symbol_names() + [n for n in mac_ui_symbols.SYMBOLS if n not in mac_symbols.symbol_names()]
        return syms, fields, problems, names

    def scan(self, stock, work):
        """build.json (no edits; missing symbols as warnings, required ones as errors) and
        vp-symbols.json into work/phoenix-<build>/."""
        import patchmap
        name = os.path.basename(os.path.normpath(stock))
        if not name.startswith("phoenix-"):
            raise ValueError(f"{stock}: the stock folder must be named phoenix-<build>")
        exe = self.exe(stock)
        binary = os.path.join(stock, *exe.split("/"))
        if not os.path.isfile(binary):
            raise ValueError(f"{stock}: no {exe}")
        sha = patchmap.sha256_file(binary)
        img = self.image(binary)
        try:
            return self._scan_image(img, stock, work, name, exe, sha)
        finally:
            if hasattr(img, "close"):                   # pe_arm64 maps the file: unmap it
                img.close()

    def _scan_image(self, img, stock, work, name, exe, sha):
        import buildinfo
        import cinder_symbols
        # Before the scan: the files may change while it runs. The Mac launcher compares it (buildinfo.map_finders).
        mac = f" finders:{buildinfo.mac_finders_hash(PATCHER)}" if self.name == "osx" else ""
        syms, fields, problems, names = self.find(img)
        folder = os.path.join(work, name)
        os.makedirs(folder, exist_ok=True)
        edits, edit_errors, syms, names = self.patch(img, syms, names, stock, folder, exe)
        why = {}
        for p in problems:
            n, _, rest = str(p).partition(": ")
            why.setdefault(n, rest or str(p))
        required = set(cinder_symbols.required(self.REQUIRED_KEY)) if self.REQUIRED_KEY else set()
        hard, warnings = [], []
        for n in names:
            if n not in syms and not n.startswith("crash_reports_gate_branch_"):
                (hard if n in required else warnings).append(
                    {"patch": f"symbol:{n}", "error": why.get(n, "not in this Discord build")})
        hard += [{"patch": f"symbol:{n}", "error": "required, not looked for"} for n in sorted(required - set(names) - set(syms))]
        hard += edit_errors
        patcher_files = sorted(n for n in os.listdir(PATCHER) if n.endswith(".py"))
        info = {"version": name, "status": "failed" if hard else "ok",
                "scanner": f"python mac finders patcher:{buildinfo.patcher_hash(PATCHER, patcher_files)}{mac}",
                "sources": {exe: sha}, "edits": edits, "errors": hard, "warnings": warnings}
        if self.app_build(stock):
            info["app_build"] = self.app_build(stock)
        heads = {}
        for n, rva in syms.items():
            off = img.rva_to_off(int(rva))
            heads[n] = {"rva": int(rva), "head": bytes(img.data[off:off + 16]).hex()}
        with open(os.path.join(folder, "build.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(info, f, indent=2)
        vp = {"version": f"{self.tag}-{sha[:12]}", "symbols": heads, "fields": fields}
        with open(os.path.join(folder, "vp-symbols.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(vp, f, indent=2)
        if hard:
            raise RuntimeError(f"the scan of {name} failed: " + "; ".join(f"{e['patch']}: {e['error']}" for e in hard))
        return folder

    def patch(self, img, syms, names, stock, folder, exe):
        """(edits, errors, symbols, names): the byte edits of exe in build.json form, with the
        patched file written to folder/exe when there are any; errors in build.json form. Default:
        none (a symbols-only map, the file keeps its stock hash as the patched one)."""
        return [], [], syms, names


class MachOSymbols(Arm64Symbols):
    def read_sections(self, path):
        return macho_sections(path)


class Osx(MachOSymbols):
    """macOS arm64: the app is patched on the Mac itself (Info.plist and an ad-hoc signature), so
    a map is the executable's symbols and fields only."""
    name = "osx"
    not_scannable = {"x64": "osx x64: patcher/macho.py and the runtime are arm64-only"}
    APPS = {"stable": "Discord", "ptb": "Discord PTB", "canary": "Discord Canary"}   # the app and its executable
    EXE = "Discord.app/Contents/MacOS/Discord"
    REQUIRED_KEY = "m"

    def wants(self, rel):
        return any(rel in (f"{a}.app/Contents/MacOS/{a}", f"{a}.app/Contents/Info.plist") for a in self.APPS.values())

    def exe(self, stock):
        found = [rel for rel in (f"{a}.app/Contents/MacOS/{a}" for a in self.APPS.values())
                 if os.path.isfile(os.path.join(stock, *rel.split("/")))]
        if len(found) > 1:
            raise ValueError(f"{stock}: more than one Discord app: {', '.join(found)}")
        return found[0] if found else self.EXE

    def channel_of(self, stock):
        rel = self.exe(stock)
        if not os.path.isfile(os.path.join(stock, *rel.split("/"))):
            return None
        return next(c for c, a in self.APPS.items() if rel == f"{a}.app/Contents/MacOS/{a}")


class Ios(MachOSymbols):
    """iOS arm64: Phoenix is the PhoenixFatClient framework inside the app's IPA, unpacked
    with its Payload/ folder. There is no iOS runtime yet, so every symbol is optional."""
    name = "ios"
    EXE = "Payload/Discord.app/Frameworks/PhoenixFatClient.framework/PhoenixFatClient"
    PLIST = "Payload/Discord.app/Info.plist"

    def wants(self, rel):
        return rel in (self.EXE, self.PLIST)

    def unpack(self, ipa, dest, keep=None):
        """The app's IPA (a zip, readable program file needed) into dest: the framework binary and the app's Info.plist."""
        return unpack_zip(ipa, dest, self.wants, keep)

    def app_build(self, stock):
        import plistlib
        try:
            with open(os.path.join(stock, *self.PLIST.split("/")), "rb") as f:
                return str(plistlib.load(f).get("CFBundleVersion") or "") or None
        except (OSError, ValueError):
            return None


class Android(Arm64Symbols):
    """Android arm64: Phoenix's Rust core is lib/arm64-v8a/libapp.so in the arm64 split APK
    (config.arm64_v8a.apk). The mac arm64 finders run on it through patcher/elf_arm64.py; the map
    is symbols-only, and every symbol is optional (there is no Android runtime yet). The stock
    folder is named phoenix-<versionCode>. Android has no desktop .distro feed."""
    name = "android"
    FINDERS = Arm64Symbols.FINDERS + ("elf_arm64.py",)
    EXE = "lib/arm64-v8a/libapp.so"

    def unpack(self, apk, dest, keep=None):
        """An APK (a zip) into dest: just libapp.so."""
        return unpack_zip(apk, dest, self.wants, keep)

    def image(self, path):
        import elf_arm64
        return elf_arm64.ElfArm64Image(path)

    def exe(self, stock):
        rel = "lib/arm64-v8a/libapp.so"
        if not os.path.isfile(os.path.join(stock, rel)):
            raise FileNotFoundError(f"{stock}: expected a regular file at {rel} in the extracted APK")
        return rel

    def read_sections(self, path):
        with open(path, "rb") as f:
            header = f.read(64)
            size = os.fstat(f.fileno()).st_size
        if (len(header) != 64 or header[:7] != b"\x7fELF\x02\x01\x01" or
                struct.unpack_from("<HHI", header, 16) != (3, 183, 1)):  # ET_DYN, EM_AARCH64, EV_CURRENT
            raise ValueError(f"{path}: expected a little-endian ELF64 AArch64 shared object")
        phoff, = struct.unpack_from("<Q", header, 32)
        ehsize, stride, count = struct.unpack_from("<HHH", header, 52)
        if ehsize != 64 or phoff < ehsize or stride != 56 or not count or phoff + stride * count > size:
            raise ValueError(f"{path}: invalid ELF program header table")
        sections = super().read_sections(path)
        if not sections or any(fs > ms or off + fs > size for _, ms, off, fs in sections):
            raise ValueError(f"{path}: missing or invalid PT_LOAD segments")
        return sections


class WinArm64(Arm64Symbols):
    """Windows ARM64: the same Phoenix as win x64, built for AArch64 (the feed's arch "arm64",
    IMAGE_FILE_MACHINE_ARM64). The mac arm64 finders run on Discord.exe through
    patcher/pe_arm64.py; patcher/winarm64_patch.py makes its edits, as update.build does on x64:
    crash-reports-off (the crash gate's DSN checks, which then leave the symbols) and the entry
    loader (.vpload, loads cindercore.dll). Every symbol is optional until the ARM64 runtime has run on
    a device. The stock folder is Discord's phoenix-<build> folder, as on x64."""
    name = "win"
    EXES = ("Discord.exe", "DiscordPTB.exe", "DiscordCanary.exe")

    @property
    def tag(self):
        return "win-arm64"

    def wants(self, rel):
        return rel in self.EXES

    def exe(self, stock):
        """The channel's executable in the stock folder (Discord.exe on stable)."""
        for rel in self.EXES:
            if os.path.isfile(os.path.join(stock, rel)):
                return rel
        return self.EXES[0]

    def image(self, path):
        import pe_arm64
        return pe_arm64.PeArm64Image(path)

    def find(self, img):
        """The mac finders, then patcher/winarm64_symbols' locators for what they missed and its
        fields (rest_opts_size)."""
        import winarm64_symbols
        syms, fields, problems, names = super().find(img)
        winarm64_symbols.find(img, syms, problems)
        fields.update(winarm64_symbols.fields(img, syms, problems))
        return syms, fields, problems, names + [n for n in winarm64_symbols.LOCATORS if n not in names]

    def patch(self, img, syms, names, stock, folder, exe):
        import winarm64_patch
        gate = sorted({n for n in list(names) + list(syms) if n.startswith("crash_reports_gate_branch")})
        sites = [int(syms[n]) for n in gate if n in syms]
        errors = []
        try:
            if not sites:
                raise winarm64_patch.PatchError(f"crash gate not found ({'; '.join(n for n in gate) or 'not looked for'})")
            edits = winarm64_patch.edits(img, crash_sites=sites)
        except winarm64_patch.M.MachOError as e:      # PatchError, PeError
            return [], [{"patch": "edits", "error": str(e)}], syms, names
        winarm64_patch.write_patched(os.path.join(stock, *exe.split("/")), os.path.join(folder, *exe.split("/")), edits)
        for e in edits:
            e["file"] = exe
            if "kind" not in e:
                e.pop("offset")                         # a byte edit's: patchmap works it out from the rva
        syms = {n: v for n, v in syms.items() if n not in gate}   # edited: the runtime leaves them
        return edits, errors, syms, [n for n in names if n not in gate]

    def read_sections(self, path):
        import patchmap
        with open(path, "rb") as f:
            head = f.read(0x400)
        try:
            (pe,) = struct.unpack_from("<I", head, 0x3C)
            (machine,) = struct.unpack_from("<H", head, pe + 4)
        except struct.error:
            raise ValueError(f"{path}: not a PE file") from None
        if head[:2] != b"MZ" or head[pe:pe + 4] != b"PE\0\0" or machine != 0xAA64:
            raise ValueError(f"{path}: expected an ARM64 PE (machine 0xaa64)")
        return patchmap.read_sections(path)


PLATFORMS = {p.name: p for p in (Win(), Linux(), Osx(), Ios(), Android())}
ARCH_PLATFORMS = {("win", "arm64"): WinArm64()}    # (platform, arch) -> its adapter, where not PLATFORMS'


def adapter(platform, arch, need_scan=True):
    """The adapter for a target; raises NotScannable (with the reason) when it can't be scanned,
    or (need_scan) when this host lacks what its scan needs."""
    p = ARCH_PLATFORMS.get((platform, arch)) or PLATFORMS.get(platform)
    if p is None:
        raise NotScannable(f"{platform}: no adapter for this platform")
    p.check(arch)
    if need_scan:
        ok, why = p.available()
        if not ok:
            raise NotScannable(why)
    return p

"""Per-OS adapters for the patch map pipeline (tools/mappipeline.py; docs/patch-maps.md).

An adapter knows one Discord platform's builds: how its .distro unpacks into a stock folder, which
file is the main executable, how the patcher scans it (into a folder with build.json, vp-symbols.json
and the patched files, as patcher/update.py writes for Windows), and how a map's edits are applied
and checked on its files. adapter(platform, arch) raises NotScannable, with the reason, for a target
the pipeline can't make maps for yet; fetch skips those.

Only "win" x64 is wired in. "linux" and "osx" are stubs for whoever ports their scan.
"""
import os
import shutil
import struct
import sys
import tarfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "patcher"))
import mapapply  # noqa: E402


class NotScannable(Exception):
    """The pipeline can't make maps for this platform or arch yet; str(e) says why."""


def unpack_distro(distro, dest, wants=None):
    """Discord's .distro (brotli tar, app under files/) into dest, in Python only (no tar or 7z), on
    any host OS. Only regular files are written (links and devices are skipped), never outside
    dest, and with wants(rel) only the files it accepts (rel: the path under files/, "/"-separated).
    Returns dest."""
    import brotli
    tar_path = distro + ".tar"
    d = brotli.Decompressor()
    with open(distro, "rb") as src, open(tar_path, "wb") as dst:
        while chunk := src.read(1 << 20):
            dst.write(d.process(chunk))
    tmp = dest + ".partial"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    try:
        with tarfile.open(tar_path) as t:
            for mem in t:
                name = mem.name.replace("\\", "/")
                while name.startswith("./"):
                    name = name[2:]
                if not name.startswith("files/") or not mem.isfile():
                    continue
                rel = name[len("files/"):]
                parts = rel.split("/")
                if not rel or ".." in parts or "" in parts or ":" in rel:   # never outside dest
                    continue
                if wants and not wants(rel):
                    continue
                path = os.path.join(tmp, *parts)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with t.extractfile(mem) as fin, open(path, "wb") as fout:
                    shutil.copyfileobj(fin, fout, 1 << 20)
    finally:
        os.remove(tar_path)
    shutil.rmtree(dest, ignore_errors=True)
    os.replace(tmp, dest)
    return dest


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

    def wants(self, rel):
        """Whether the unpack keeps this file (rel: "/"-separated, under the app folder)."""
        return True

    def unpack(self, distro, dest):
        return unpack_distro(distro, dest, self.wants)

    def exe(self, stock):
        """The main executable (the one the symbols are in), relative to the stock folder."""
        raise NotImplementedError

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

    def old_bytes_ok(self, data, e):
        """Whether a byte edit's old bytes are at its file offset in the stock bytes."""
        off, old = int(e["offset"], 16), bytes.fromhex(e["old"])
        return data[off:off + len(old)] == old


class Win(Platform):
    name = "win"
    arches = ("x64",)
    not_scannable = {"arm64": "win arm64: no ARM64 finders/runtime yet"}
    FILES = ("discord.exe", "discord_media_core.dll", "discord_clips.exe")   # what update.build patches

    def exe(self, stock):
        return "Discord.exe"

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
        runtime = os.path.join(work, "vpcore-placeholder.dll")
        with open(runtime, "wb") as f:
            f.write(b"placeholder: the map only records the entry loader that loads vpcore.dll\n")
        rc = update.build(source=os.path.dirname(os.path.normpath(stock)), out=work, version=name,
                          force=True, runtime=runtime, use_maps=False)
        folder = os.path.join(work, name)
        if rc != 0:
            raise RuntimeError(f"the scan of {name} failed (see {folder}*/build*.json)")
        return folder


class Linux(Platform):
    """Stub: Ray ports the Linux scan (cinder-scan, patcher/linux.py)."""
    name = "linux"
    not_scannable = {"x64": "linux x64: the Linux scan (cinder-scan) isn't wired into the pipeline yet"}

    def available(self):
        if shutil.which("cinder-scan") is None:
            return False, "linux: needs the cinder-scan helper on PATH"
        return True, ""


class Osx(Platform):
    """Stub: The reviewer ports the macOS scan (patcher/macho.py, mac_symbols.py). Its maps will be
    symbols and fields only (no edits; the app is patched on the Mac), so it will need
    read_sections for Mach-O (file-backed segments: vmaddr minus the __TEXT base, fileoff, filesize)."""
    name = "osx"
    not_scannable = {"arm64": "osx arm64: the macOS scan isn't wired into the pipeline yet",
                     "x64": "osx x64: patcher/macho.py and the runtime are arm64-only"}

    def exe(self, stock):
        return "Discord.app/Contents/MacOS/Discord"


class Android(Platform):
    """Read an extracted arm64 shared library. Android has no desktop .distro feed."""
    name = "android"
    not_scannable = {"arm64": "android arm64: no arm64 finders yet"}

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

    def scan(self, stock, work):
        self.check("arm64")


PLATFORMS = {p.name: p for p in (Win(), Linux(), Osx(), Android())}


def adapter(platform, arch, need_scan=True):
    """The adapter for a target; raises NotScannable (with the reason) when it can't be scanned,
    or (need_scan) when this host lacks what its scan needs."""
    p = PLATFORMS.get(platform)
    if p is None:
        raise NotScannable(f"{platform}: no adapter for this platform")
    p.check(arch)
    if need_scan:
        ok, why = p.available()
        if not ok:
            raise NotScannable(why)
    return p

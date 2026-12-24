"""Downloads a Phoenix build that install/compat.json lists, from Discord's own servers, checks its
size and sha256, and unpacks it: the first step of checking a new Discord build
(docs/discord-updates.md, "Checking a build").

    python3 tools/fetch_phoenix.py <os-arch> [version] <dest> [--only PATH]...

<os-arch> is a compat.json key (linux-x86_64, windows-x86_64, macos-arm64); version defaults to its
pin. The package (a brotli-compressed tar) is unpacked into <dest> with its files/ folder as the
root; --only keeps just the paths given and what is under them (Discord.exe, or
Discord.app/Contents/MacOS/Discord and Discord.app/Contents/Info.plist for a check), to save disk.
The download is kept as <dest>.distro until it has been checked and unpacked. Only
https://*.dl2.discordapp.net/distro/phoenix/ and https://dl.discordapp.net/distro/phoenix/ URLs are
fetched, as install.sh does. Needs Python's
brotli module, the brotli command or node to unpack.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMPAT = os.path.join(REPO, "install", "compat.json")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import discord_manifests as dm  # noqa: E402


def entry(osarch, version=None):
    """(version, {"url", "sha256", "size", ...}) from compat.json."""
    with open(COMPAT, encoding="utf-8") as f:
        c = json.load(f)
    if osarch not in c or osarch.startswith("_"):
        raise SystemExit(f"{osarch}: not in compat.json ({', '.join(k for k in c if not k.startswith('_'))})")
    version = version or c[osarch]["pin"]
    b = c[osarch]["builds"].get(version)
    if not b or not b.get("url"):
        raise SystemExit(f"{osarch} {version}: compat.json has no download for it")
    return version, b


def allowed(url):
    return dm.allowed(url, dm.PACKAGE_URL)


def other_server(url):
    """The same package on the other of Discord's two package servers (as install.sh's other_server)."""
    host, _, path = url.removeprefix("https://").partition("/")
    return f"https://{path.split('/')[2]}.dl2.discordapp.net/{path}" if host == "dl.discordapp.net" else f"https://dl.discordapp.net/{path}"


def fetch(url, path, size, sha256):
    """download, from Discord's other package server when this one can't be reached (some networks block one)."""
    try:
        download(url, path, size, sha256)
    except (OSError, SystemExit) as e:
        if not allowed(url):
            raise
        print(f"{e}; trying {other_server(url)}", file=sys.stderr)
        download(other_server(url), path, size, sha256)


def download(url, path, size, sha256):
    if not allowed(url):
        raise SystemExit(f"{url}: not one of Discord's Phoenix download URLs")
    h, n = hashlib.sha256(), 0
    req = urllib.request.Request(url, headers={"User-Agent": "cinder-fetch-phoenix"})
    try:
        with dm._open(req) as r, open(path, "wb") as f:      # a redirect too only goes to Discord's package servers
            while n <= size and (chunk := r.read(min(1 << 20, size + 1 - n))):
                h.update(chunk)
                n += len(chunk)
                f.write(chunk)
    except dm.Refused as e:
        raise SystemExit(str(e)) from None
    if n != size or h.hexdigest() != sha256:
        os.remove(path)
        raise SystemExit(f"{url}: got {n} bytes, sha256 {h.hexdigest()}; compat.json says {size} bytes, {sha256}")


def decoder(path):
    """A process writing the decompressed package to its stdout, or None for Python's module."""
    try:
        import brotli  # noqa: F401
        return None
    except ImportError:
        pass
    if shutil.which("brotli"):
        return subprocess.Popen(["brotli", "-dc", path], stdout=subprocess.PIPE)
    if shutil.which("node"):
        js = "process.stdin.pipe(require('zlib').createBrotliDecompress()).pipe(process.stdout)"
        return subprocess.Popen(["node", "-e", js], stdin=open(path, "rb"), stdout=subprocess.PIPE)
    raise SystemExit("unpacking needs Python's brotli module, the brotli command or node")


class _Brotli:
    """A file object decompressing a brotli file with Python's module."""
    def __init__(self, path):
        import brotli
        self.f, self.d, self.buf, self.pos = open(path, "rb"), brotli.Decompressor(), b"", 0

    def read(self, n=-1):
        while n < 0 or len(self.buf) - self.pos < n:
            chunk = self.f.read(1 << 20)
            if not chunk:
                break
            self.buf, self.pos = self.buf[self.pos:] + self.d.process(chunk), 0
        end = len(self.buf) if n < 0 else min(len(self.buf), self.pos + n)
        out, self.pos = self.buf[self.pos:end], end
        return out


def unpack(pkg, dest, only=()):
    """files/ of the package into dest; with `only`, just those paths (and what is under them)."""
    proc = decoder(pkg)
    stream = proc.stdout if proc else _Brotli(pkg)
    os.makedirs(dest, exist_ok=True)
    n = 0
    with tarfile.open(fileobj=stream, mode="r|") as t:
        for m in t:
            parts = m.name.split("/")
            if parts[0] != "files" or len(parts) < 2 or not parts[1]:
                continue
            rel = "/".join(parts[1:])
            if only and not any(rel == o or rel.startswith(o.rstrip("/") + "/") for o in only):
                continue
            m.name = rel
            if hasattr(tarfile, "data_filter"):
                t.extract(m, dest, filter="data")   # no absolute paths, no "..", no links out
            else:
                if os.path.isabs(rel) or ".." in parts or m.issym() or m.islnk():
                    continue
                t.extract(m, dest)
            n += 1
    if proc:
        proc.stdout.close()
        if proc.wait() != 0:
            raise SystemExit(f"{pkg}: the brotli decoder failed")
    if not n:
        raise SystemExit(f"{pkg}: nothing unpacked" + (f" (--only {' '.join(only)})" if only else ""))
    return n


def main(argv):
    only, args, i = [], [], 0
    while i < len(argv):
        if argv[i] == "--only" and i + 1 < len(argv):
            only.append(argv[i + 1])
            i += 2
        else:
            args.append(argv[i])
            i += 1
    if len(args) not in (2, 3):
        print(__doc__.strip().split("\n\n")[1], file=sys.stderr)
        return 2
    osarch, dest = args[0], args[-1]
    version, b = entry(osarch, args[1] if len(args) == 3 else None)
    pkg = dest.rstrip("/") + ".distro"
    print(f"{osarch} {version}: {b['url']} ({b['size']} bytes)")
    fetch(b["url"], pkg, b["size"], b["sha256"])
    n = unpack(pkg, dest, only)
    os.remove(pkg)
    print(f"{n} files in {dest}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

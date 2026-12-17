"""Run Discord's native Phoenix client on Linux with Cinder loaded.

Nothing in the Phoenix install is modified. Cinder is loaded with LD_PRELOAD:
libcinder.so's constructor checks CINDER_TARGET against /proc/self/exe, so the
helper processes Phoenix spawns stay unmodded, and removes itself from the
environment they inherit.

The access gate is not patched here: use a build from Vendicated's
DiscordPhoenixPatcher (https://discord-phoenix-patcher.vendicated.workers.dev/),
which ships with it already open.

Steps:
  1. hash the Phoenix binary; reuse the symbol map from the cache if this
     binary and this patcher were seen before, otherwise scan it (phxpatch)
  2. copy libcinder.so and write vp-symbols.json next to it, in
     $CINDER_DATA_DIR/runtime (default ~/.local/share/cinder/runtime)
  3. exec the binary with LD_PRELOAD=<runtime>/libcinder.so

Usage:
  python3 linux.py [--phoenix PATH] [--runtime SO] [--scan-only] [--rescan] [-- ARGS...]
  python3 linux.py --install [--phoenix PATH]
      ~/.local/bin/cinder, the Discord menu entry and discord:// links; also sets up the
      Python packages the scan needs in $CINDER_DATA_DIR/venv

PATH is the Phoenix folder (the one with discord-packaging.json) or any executable in it. Without
--phoenix: $CINDER_PHOENIX, then the install chosen last time, then a search of the usual places
(~/Applications, ~/.local/share, ~/.local/opt, ~/opt, /opt).

The installed `cinder` launcher is a shell script: it execs Phoenix directly while the binary
and the runtime are unchanged (stamp file), and runs this script only after one of them changed.
"""
import argparse, hashlib, json, os, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DEFAULT_RUNTIME = os.path.join(REPO, "runtime", "out", "libcinder.so")


def data_dir():
    d = os.environ.get("CINDER_DATA_DIR")
    if d:
        return d
    xdg = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(xdg, "cinder")


def is_elf(path):
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"\x7fELF"
    except OSError:
        return False


def phoenix_root(path):
    """The install folder holding discord-packaging.json, from the folder or a file inside it."""
    p = os.path.realpath(os.path.expanduser(path))
    for _ in range(4):
        if os.path.isfile(os.path.join(p, "discord-packaging.json")):
            return p
        p = os.path.dirname(p)
    return None


def phoenix_binary(path):
    """The Phoenix ELF for a folder or file. Layouts seen: bin/DiscordDevelopment (packaging
    version 1, Dec 2026) and bin/discord-phoenix behind a DiscordDevelopment shell wrapper
    (version 2); an AppImage-extracted tree has usr/bin/discord-phoenix."""
    path = os.path.realpath(os.path.expanduser(path))
    if os.path.isfile(path) and is_elf(path):
        return path
    root = phoenix_root(path) or (path if os.path.isdir(path) else os.path.dirname(path))
    names = []
    try:
        pkg = json.load(open(os.path.join(root, "discord-packaging.json")))
        names.append(pkg.get("runtime_executable") or "")
    except (OSError, ValueError):
        pass
    names += ["bin/discord-phoenix", "bin/DiscordDevelopment", "usr/bin/discord-phoenix", "DiscordDevelopment"]
    for n in names:
        c = os.path.join(root, n) if n else ""
        if c and os.path.isfile(c) and is_elf(c):
            return os.path.realpath(c)
    return None


def find_phoenix():
    """Phoenix installs in the usual places, newest first."""
    home = os.path.expanduser("~")
    bases = [os.path.join(home, d) for d in ("Applications", ".local/share", ".local/opt", "opt")] + ["/opt"]
    found = []
    for b in bases:
        try:
            entries = os.listdir(b)
        except OSError:
            continue
        for e in entries:
            d = os.path.join(b, e)
            if os.path.isfile(os.path.join(d, "discord-packaging.json")):
                exe = phoenix_binary(d)
                if exe:
                    found.append(exe)
    return sorted(found, key=lambda p: os.path.getmtime(p), reverse=True)


def choose_phoenix(arg, root):
    """--phoenix, $CINDER_PHOENIX, the last install (linux.json), then a search."""
    conf = os.path.join(root, "linux.json")
    for cand in (arg, os.environ.get("CINDER_PHOENIX")):
        if cand:
            exe = phoenix_binary(cand)
            if not exe:
                sys.exit(f"cinder: no Phoenix executable in {cand}")
            return exe
    try:
        exe = phoenix_binary(json.load(open(conf))["phoenix"])
        if exe:
            return exe
    except (OSError, ValueError, KeyError, TypeError):
        pass
    found = find_phoenix()
    if not found:
        sys.exit("cinder: no Phoenix install found; pass --phoenix PATH (a folder with "
                 "discord-packaging.json, e.g. from https://discord-phoenix-patcher.vendicated.workers.dev/)")
    return found[0]


def ensure_scan_python(root):
    """A Python that can import the scanner's packages: this one, or a venv in the data dir."""
    try:
        import numpy, capstone, pefile, elftools   # noqa: F401
        return sys.executable
    except ImportError:
        pass
    venv = os.path.join(root, "venv")
    py = os.path.join(venv, "bin", "python")
    if not os.path.isfile(py):
        print(f"cinder: setting up the scanner's Python packages in {venv}", file=sys.stderr)
        import subprocess
        if subprocess.call([sys.executable, "-m", "venv", venv]) != 0:
            sys.exit("cinder: could not create a venv (on Debian/Ubuntu: apt install python3-venv)")
    import subprocess
    if subprocess.call([py, "-c", "import numpy, capstone, pefile, elftools"], stderr=subprocess.DEVNULL) != 0:
        if subprocess.call([py, "-m", "pip", "install", "--disable-pip-version-check", "numpy", "capstone", "pefile", "pyelftools"]) != 0:
            sys.exit("cinder: installing numpy capstone pefile pyelftools failed")
    return py


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def patcher_hash():
    h = hashlib.sha256()
    for name in ("phxpatch.py", "linux.py"):
        with open(os.path.join(HERE, name), "rb") as f:
            h.update(f.read())
    return h.hexdigest()


def symbol_map(phoenix, cache_path, rescan=False):
    """{"version", "symbols"} for this binary, from the cache or a fresh scan."""
    exe_sha = sha256_file(phoenix)
    try:
        cache = json.load(open(cache_path))
    except (OSError, ValueError):
        cache = {}
    hit = cache.get(exe_sha)
    if hit and hit.get("patcher") == patcher_hash() and not rescan:
        return hit["map"], hit["errors"]

    sys.path.insert(0, HERE)
    import phxpatch   # numpy, capstone, pyelftools: only needed for a scan
    print(f"cinder: scanning {phoenix} (once per Discord update)...", file=sys.stderr)
    img = phxpatch.open_image(phoenix)
    syms, errors = phxpatch.symbols(img, lambda i, n, name: print(f"  {i + 1}/{n} {name}", file=sys.stderr))
    # No version string ships with the Linux build: the binary's hash names it. It is never the
    # Windows baseline, so the runtime keeps its fixed-offset parts off.
    fields, ferrors = phxpatch.linux_fields(img)
    m = {"version": f"linux-{exe_sha[:12]}", "symbols": syms, "fields": fields}
    errors = [list(e) for e in errors + ferrors]
    cache = {k: v for k, v in cache.items() if k != exe_sha}
    cache = dict(list(cache.items())[-2:])
    cache[exe_sha] = {"patcher": patcher_hash(), "map": m, "errors": errors}
    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    json.dump(cache, open(cache_path, "w"))
    return m, errors


def stamp(phoenix, runtime):
    """What the shell launcher compares before its fast path: `stat -Lc '%s %Y %i'` of both."""
    def one(p):
        st = os.stat(p)
        return f"{st.st_size} {int(st.st_mtime)} {st.st_ino}"
    return f"{one(phoenix)}|{one(runtime)}"


LAUNCHER = """#!/bin/sh
# Discord (Phoenix) with Cinder preloaded. Written by {script} --install.
# Fast path: Phoenix and the runtime are unchanged since the last scan, so exec straight away.
bin={phoenix!r}
so={runtime!r}
rt={rt!r}
want="$(stat -Lc '%s %Y %i' "$bin" 2>/dev/null)|$(stat -Lc '%s %Y %i' "$so" 2>/dev/null)"
if [ "$want" != "$(cat "$rt/stamp" 2>/dev/null)" ] || [ ! -f "$rt/libcinder.so" ]; then
   if ! {python!r} {script!r} --phoenix "$bin" --runtime "$so" --scan-only >>"$rt/../launcher.log" 2>&1; then
      notify-send -a Cinder "Cinder could not start" "Starting Discord without it. See $rt/../launcher.log" 2>/dev/null
      exec "$bin" "$@"
   fi
fi
LD_PRELOAD="$rt/libcinder.so${{LD_PRELOAD:+:$LD_PRELOAD}}" CINDER_TARGET={real!r} CINDER_LAUNCHER={launcher!r} \\
   exec "$bin" "$@"
"""

DESKTOP = """[Desktop Entry]
Type=Application
Name=Discord
Comment=Discord with Cinder
Exec="{launcher}" %U
TryExec={launcher}
Icon=com.discord.libdiscord
Categories=Network;InstantMessaging;
StartupWMClass=com.discord.libdiscord
MimeType=x-scheme-handler/discord;
Terminal=false
"""


def install(phoenix, runtime, python):
    root = data_dir()
    rt = os.path.join(root, "runtime")
    bindir = os.path.expanduser("~/.local/bin")
    apps = os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "applications")
    os.makedirs(bindir, exist_ok=True)
    os.makedirs(apps, exist_ok=True)
    launcher = os.path.join(bindir, "cinder")
    with open(launcher + ".new", "w") as f:
        f.write(LAUNCHER.format(script=os.path.abspath(__file__), phoenix=phoenix, runtime=os.path.abspath(runtime),
                                rt=rt, python=python, real=os.path.realpath(phoenix), launcher=launcher))
    os.chmod(launcher + ".new", 0o755)
    os.replace(launcher + ".new", launcher)
    for name in ("com.discord.libdiscord.desktop", "com.discord.libdiscord.url-handler.desktop"):
        body = DESKTOP.format(launcher=launcher)
        if "url-handler" in name:
            body = body.replace("Name=Discord\n", "Name=Discord URL Handler\nNoDisplay=true\n").replace("%U", "%u") + "X-Discord-Phoenix-Url-Handler=true\n"
        with open(os.path.join(apps, name), "w") as f:
            f.write(body)
    os.system(f"update-desktop-database {apps!r} >/dev/null 2>&1")
    with open(os.path.join(root, "linux.json"), "w") as f:
        json.dump({"phoenix": phoenix}, f)
    print(f"cinder: installed {launcher} and the Discord menu entry for {phoenix}")
    if os.path.dirname(launcher) not in os.environ.get("PATH", "").split(":"):
        print(f"cinder: note: {bindir} is not on PATH; the menu entry works regardless", file=sys.stderr)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--phoenix", help="the Phoenix folder or an executable in it (default: see above)")
    ap.add_argument("--runtime", default=DEFAULT_RUNTIME, help="libcinder.so to load (default: %(default)s)")
    ap.add_argument("--scan-only", action="store_true", help="write the symbol map, don't start Discord")
    ap.add_argument("--rescan", action="store_true", help="ignore the symbol cache")
    ap.add_argument("--install", action="store_true", help="install the `cinder` launcher and menu entry")
    ap.add_argument("args", nargs="*", help="passed to Phoenix (after --)")
    a = ap.parse_args()

    root = data_dir()
    phoenix = choose_phoenix(a.phoenix, root)
    if not os.path.isfile(a.runtime):
        sys.exit(f"cinder: missing {a.runtime} (run runtime/build.sh)")
    rt = os.path.join(root, "runtime")
    os.makedirs(rt, exist_ok=True)
    if a.install:
        py = ensure_scan_python(root)
        install(phoenix, a.runtime, py)
        if py != sys.executable:   # scan with the venv that has the packages
            os.execv(py, [py, os.path.abspath(__file__), "--phoenix", phoenix, "--runtime", a.runtime, "--scan-only"])
    m, errors = symbol_map(phoenix, os.path.join(root, "symbols-cache.json"), a.rescan)
    for name, err in errors:
        print(f"cinder: [{name}] not found, feature off: {err}", file=sys.stderr)
    # Copy, don't link: rebuilding the runtime while Discord runs must not swap the loaded file.
    so = os.path.join(rt, "libcinder.so")
    tmp = so + ".new"
    shutil.copy2(a.runtime, tmp)
    os.replace(tmp, so)
    json.dump(m, open(os.path.join(rt, "vp-symbols.json"), "w"), indent=2)
    with open(os.path.join(rt, "stamp"), "w") as f:
        f.write(stamp(phoenix, a.runtime))
    print(f"cinder: {len(m['symbols'])} symbols, runtime in {rt}", file=sys.stderr)
    if a.scan_only or a.install:
        return 0

    env = dict(os.environ)
    env["LD_PRELOAD"] = ":".join(p for p in [so, env.get("LD_PRELOAD", "")] if p)
    env["CINDER_TARGET"] = phoenix
    env.setdefault("CINDER_DATA_DIR", root)
    os.execve(phoenix, [phoenix] + a.args, env)


if __name__ == "__main__":
    sys.exit(main())

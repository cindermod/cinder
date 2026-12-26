"""The page people see at https://cinder.inimi.dev/dl/, and at /dl/linux/ for Linux: the newest version, its files
with size and SHA-256, the one-line command for each system, and older versions.

  python install/dl_page.py TREE [--older DIR]     write (or renew) TREE/index.html
  python install/dl_page.py --none OUT             the page for /dl/linux/ before the first Linux release

make_manifest.py writes the page with every release (tools/release.py --older DIR adds the older versions). It
has to be finished before the release is tested and signed: SHA256SUMS lists it, and the signing checks that.

Everything on the page comes from TREE/manifest.json and the files next to it. DIR is a copy of the
tree that is online now: each version keeps its manifest as <version>/manifest.json, and the older
versions are read from those. The page needs no script and nothing from the website but its icon, so
a website deployment can't break it.
"""
import argparse, datetime, html, json, os, re, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "patcher"))
from buildinfo import sha256_file  # noqa: E402

BASE = "https://cinder.inimi.dev/dl"      # Windows and macOS
LINUX_BASE = BASE + "/linux"              # Linux has releases of its own (docs/maintaining.md, "Two addresses")
VERSION_RE = re.compile(r"\d+\.\d+\.\d+")
SIGNATURES = ("manifest.json.sig", "manifest.txt.sig")
KEY_RE = re.compile(r"^release_key *= *'ssh-ed25519 ", re.M)    # install.sh checks signatures: there will be some
NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
PROJECT = "https://github.com/cindermod/cinder"
# (heading, os-arch, script, command, how to open a terminal, what is said when it has no files)
SYSTEMS = (
    ("Windows", "x64", "windows-x86_64", "install.ps1", f"irm {BASE}/install.ps1 | iex", "Open PowerShell and run:", ""),
    ("Linux", "x86-64", "linux-x86_64", "install.sh", f"curl -fsSL {LINUX_BASE}/install.sh | sh", "Open a terminal and run:", ""),
    ("macOS", "Apple silicon", "macos-arm64", "install.sh", f"curl -fsSL {BASE}/install.sh | sh", "Open Terminal and run:",
     " It comes when Cinder works with the version of Discord that Macs get now."),
)
# os -> the files its one-line installer can't do without
NEEDED = {"windows": {"app", "runtime"}, "linux": {"bundle"}, "macos": {"installer"}}
# role -> (what it is, whether people download it themselves)
ROLES = {
    "gui-installer": ("Installer with a window, if you already have Discord's new app", True),
    "setup": ("Installer for Debian and Ubuntu", True),
    "installer": ("Installer app", True),
    "app": ("Used by the installer", False),
    "runtime": ("Used by the installer", False),
    "bundle": ("Used by the installer", False),
    "script": ("The script behind the command", False),
}

STYLE = """
:root{color-scheme:dark;font:100%/1.55 ui-sans-serif,system-ui,sans-serif;color:#fff7eb;background:#0c0e25}
*{box-sizing:border-box}body,h1,h2,h3,ul,p{margin:0;padding:0}body{overflow-wrap:anywhere}
a{color:#ffb078;text-underline-offset:.24em}a:hover{color:#fff}
:focus-visible{outline:3px solid #ffdc87;outline-offset:4px;border-radius:6px}
p,li,small{color:#c3c6e2}ul{list-style:none}strong{color:#fff7eb}
header{background:#0b102b}nav,main,footer div{width:min(91%,1056px);margin-inline:auto}
nav,footer div{display:flex;flex-wrap:wrap;align-items:center;gap:0 28px}nav{min-height:72px}
nav a,footer a{display:inline-flex;align-items:center;min-height:44px;color:#c3c6e2;font-weight:610;text-decoration:none}
nav .brand{margin-right:auto;gap:8px;color:#fff7eb;font-size:1.4rem;font-weight:850;letter-spacing:-.05em}
.brand img{image-rendering:pixelated}
main{padding-block:clamp(36px,6vw,80px) 90px}
h1,h2,h3{letter-spacing:-.04em;line-height:1.13}h1{font-size:clamp(2.4rem,5vw,4.4rem);margin-bottom:18px}
h2{font-size:1.8rem}h2 small{font-size:1rem;font-weight:500;letter-spacing:0;margin-left:8px}
.lead{font-size:1.16rem;max-width:62ch}
section{margin-top:28px;padding:clamp(18px,3vw,30px);border:1px solid #323655;border-radius:18px;background:#161a36}
section>p{margin-top:12px;max-width:70ch}
pre{margin:12px 0 0;padding:14px 16px;border-radius:10px;background:#10132b;white-space:pre-wrap}
code{color:#99eed5;font:.95rem/1.5 ui-monospace,monospace;user-select:all}
.files li{padding:14px 0;border-top:1px solid #323655}.files{margin-top:20px}
.files a{font-weight:650}.files span{margin-left:10px;color:#c3c6e2;font-size:.92rem}
.files code{display:block;margin-top:4px;font-size:.82rem;color:#c3c6e2}
summary{padding:12px 0;width:fit-content;color:#ffb078;cursor:pointer}
footer{border-top:1px solid #323655;padding:28px 0 50px}footer p{flex-basis:100%;font-size:.88rem}
"""


def fail(msg):
    raise ValueError(f"download page: {msg}")


def for_linux(m):
    """Whether this is a release for Linux alone. (The scripts are in every release.)"""
    return {f["os"] for f in m["files"]} - {"any"} == {"linux"}


def address(m):
    """Where people get this release."""
    return LINUX_BASE if for_linux(m) else BASE


def read_manifest(path):
    """A manifest.json, with everything the page puts into links checked."""
    with open(path, encoding="utf-8") as f:
        m = json.load(f)
    version = m.get("version") if isinstance(m, dict) else None
    if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
        fail(f"{path} has no version X.Y.Z")
    try:
        datetime.datetime.strptime(m.get("released") or "", "%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
        fail(f"{path}: released is not a UTC time")
    for f in m["files"]:
        name = f["name"]
        if not NAME_RE.fullmatch(name) or f["url"] not in (name, f"{version}/{name}"):
            fail(f"{path}: {name!r} has the address {f['url']!r}")
        if not re.fullmatch(r"[0-9a-f]{64}", f["sha256"]) or not isinstance(f["size"], int):
            fail(f"{path}: {name} needs its size and SHA-256")
    return m


def check_files(tree, m):
    """Every file of the manifest is in the tree, whole and unchanged. SHA256SUMS is made from what is there, so it
    can't tell."""
    for f in m["files"]:
        path = os.path.join(tree, *f["url"].split("/"))
        if not os.path.isfile(path):
            fail(f"{f['url']} is missing in {tree}")
        if os.path.getsize(path) != f["size"] or sha256_file(path) != f["sha256"]:
            fail(f"{f['url']} is not the file {tree}'s manifest is about")


def older_manifests(folders, newest):
    """The manifests of the versions below newest's in these trees, the newest of them first. newest: a manifest."""
    key = lambda v: tuple(map(int, v.split(".")))  # noqa: E731
    found = {}
    for folder in folders:
        if not os.path.isdir(folder):
            fail(f"{folder}: there is no such folder. The first release at an address has no older ones: leave out --older")
        for v in os.listdir(folder):
            path = os.path.join(folder, v, "manifest.json")
            if VERSION_RE.fullmatch(v) and key(v) < key(newest["version"]) and os.path.isfile(path):
                m = read_manifest(path)
                if for_linux(m) != for_linux(newest):       # its files are at the other address
                    kinds = "Windows and macOS", "Linux"
                    fail(f"{path} is of a release for {kinds[for_linux(m)]}, and this one is for {kinds[for_linux(newest)]}. "
                         "Copy what is online at this release's own address into a new folder")
                if m["version"] != v:
                    fail(f"{path} is for version {m['version']}")
                found[v] = m
    return [found[v] for v in sorted(found, key=key, reverse=True)]


def size(n):
    return f"{n / 1e6:.1f} MB" if n >= 1e6 else f"{max(n, 1000) / 1e3:.0f} kB"


def file_rows(files):
    e = html.escape
    rows = []
    for f in sorted(files, key=lambda f: not ROLES.get(f["role"], ("", False))[1]):
        what = ROLES.get(f["role"], ("", False))[0]
        rows.append(f'<li><a href="{e(f["url"])}">{e(f["name"])}</a><span>{size(f["size"])}{" · " + what if what else ""}</span>'
                    f'<code>{f["sha256"]}</code></li>')
    return '<ul class="files">' + "\n".join(rows) + "</ul>"


def day(m):
    d = datetime.datetime.strptime(m["released"], "%Y-%m-%dT%H:%M:%SZ")
    return f"{d.day} {d:%B %Y}"


def discord_line(m, key):
    """Which Discord versions this release knows, from the manifest's compat list."""
    entry = m.get("discord", {}).get(key, {})
    known = [v for v, b in entry.get("builds", {}).items() if b["status"] in ("ok", "partial")]
    if not known:
        return ""
    known.sort(key=lambda v: [int(n) for n in re.findall(r"\d+", v)], reverse=True)
    rest = (" With any other version, Cinder needs a patch map for it, or asks you what to do." if key.startswith("windows-")
            else " With any other version, Cinder stays off until an update supports it."
            if entry.get("unlisted", "pause") == "pause" else "")
    return f"<p>For Discord {html.escape(', '.join(known))}.{rest}</p>"


def system_section(m, extra, title, arch, key, script, command, how, why_not):
    mine = [f for f in m["files"] + extra if f"{f['os']}-{f['arch']}" == key]
    head = f"<h2>{title}<small>{arch}</small></h2>"
    if not NEEDED[key.split("-")[0]] <= {f["role"] for f in mine}:   # the command would stop
        alone = [f for f in mine if f["role"] == "gui-installer"]    # has all of Cinder in it
        if not alone:
            return f"<section>{head}<p>Not available yet.{why_not}</p></section>"
        return f"<section>{head}{discord_line(m, key)}{file_rows(alone)}</section>"
    mine += [f for f in m["files"] if f["name"] == script]
    return (f"<section>{head}{discord_line(m, key)}<p>{how}</p><pre><code>{html.escape(command)}</code></pre>"
            f"{file_rows(mine)}</section>")


def page(m=None, older=(), signatures=(), extra=()):
    """The page as text. m: the newest manifest, None when nothing is out yet."""
    if m is None:
        title, body = "No download for Linux yet", (
            '<h1>No download for Linux yet</h1><p class="lead">Cinder for Linux is in testing. The first version will be here. '
            f'Until then you can <a href="{PROJECT}/blob/main/docs/development.md">build it from source</a>. '
            'Other systems have <a href="/dl/">a page of their own</a>.</p>')
    else:
        v, linux = m["version"], for_linux(m)
        name = "Cinder for Linux" if linux else "Cinder"
        title = f"Download Cinder {v}" + (" for Linux" if linux else "")
        parts = [f'<h1>Download {name}</h1><p class="lead"><strong>Version {v}</strong>, {day(m)}. '
                 'You need access to Phoenix, Discord’s new desktop app. '
                 '<a href="/install">How to install it</a></p>']
        there = {f["os"] for f in m["files"]}
        for s in SYSTEMS:
            os_ = s[2].split("-")[0]
            if os_ == "linux" and os_ not in there:
                parts.append(f'<section><h2>{s[0]}<small>{s[1]}</small></h2><p>Cinder for Linux has '
                             '<a href="/dl/linux/">a page of its own</a>.</p></section>')
            elif os_ == "linux" or not linux:
                parts.append(system_section(m, list(extra), *s))
        signed = "".join(f', <a href="{s}">{s}</a>' for s in signatures)
        parts.append('<section><h2>Check a download</h2><p>The long number under each file is its SHA-256. The installers '
                     'compare it by themselves. To compare it by hand:</p>'
                     + ("" if linux else '<pre><code>Get-FileHash FILE</code></pre><p>in PowerShell, or on Linux:</p>')
                     + '<pre><code>sha256sum FILE</code></pre>'
                     f'<p>All of them: <a href="SHA256SUMS">SHA256SUMS</a>, <a href="manifest.json">manifest.json</a>{signed}</p></section>')
        if older:
            items = "".join(f"<details><summary>Cinder {o['version']}, {day(o)}</summary>"
                            f"{file_rows([f for f in o['files'] if f['role'] != 'script'])}</details>" for o in older)
            parts.append("<section><h2>Older versions</h2><p>Bugs in these stay as they are. Take the newest version unless "
                         f"you have a reason not to.</p>{items}</section>")
        body = "\n".join(parts)
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0b102b">
<title>{title}</title>
<link rel="icon" href="/static/spark.svg">
<style>{STYLE}</style>
</head>
<body>
<header><nav aria-label="Primary"><a class="brand" href="/"><img width="28" height="28" src="/static/spark.svg" alt="">Cinder</a>
<a href="/library">Plugins</a><a href="/install">Install</a><a href="/security">Security</a><a href="{PROJECT}">Source</a></nav></header>
<main>
{body}
</main>
<footer><div><p>An independent community project based on Vencord. Discord prohibits client modifications. Using one can put
your account at risk.</p></div></footer>
</body>
</html>
"""


def write_sums(tree):
    """TREE/SHA256SUMS: every file in the tree but itself and the signatures, which come later."""
    sums = []
    for root, _, names in os.walk(tree):
        for n in names:
            path = os.path.join(root, n)
            rel = os.path.relpath(path, tree).replace(os.sep, "/")
            if rel not in ("SHA256SUMS",) + SIGNATURES:
                sums.append(f"{sha256_file(path)}  {rel}")
    with open(os.path.join(tree, "SHA256SUMS"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(sorted(sums, key=lambda s: s[66:])) + "\n")


def write_page(tree, text):
    with open(os.path.join(tree, "index.html"), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    write_sums(tree)


def write(tree, older=None):
    """Writes tree/index.html, the version's own copy of its manifest, and SHA256SUMS."""
    m = read_manifest(os.path.join(tree, "manifest.json"))
    check_files(tree, m)
    v = m["version"]
    os.makedirs(os.path.join(tree, v), exist_ok=True)
    if any(os.path.exists(os.path.join(tree, s)) for s in SIGNATURES):
        fail(f"{tree} is signed already; a new page would no longer be what was tested")
    shutil.copyfile(os.path.join(tree, "manifest.json"), os.path.join(tree, v, "manifest.json"))
    with open(os.path.join(tree, "install.sh"), encoding="utf-8") as f:
        signatures = SIGNATURES if KEY_RE.search(f.read()) else ()
    extra = []
    deb = f"cinder-setup_{v}_all.deb"      # not in the manifest: the installers have no use for it
    if os.path.isfile(os.path.join(tree, deb)):
        path = os.path.join(tree, deb)
        extra = [{"name": deb, "os": "linux", "arch": "x86_64", "role": "setup", "size": os.path.getsize(path),
                  "sha256": sha256_file(path), "url": deb}]
    write_page(tree, page(m, older_manifests([tree] + ([older] if older else []), m), signatures, extra))
    return m


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("tree", metavar="TREE", help="the /dl tree (with --none: a new or empty folder)")
    ap.add_argument("--older", metavar="DIR", help="a copy of the tree that is online now, for the older versions")
    ap.add_argument("--none", action="store_true", help="the page for /dl/linux/ before the first Linux release")
    a = ap.parse_args(argv)
    try:
        if a.none:
            if a.older:
                ap.error("--none and --older don't go together")
            os.makedirs(a.tree, exist_ok=True)
            if os.listdir(a.tree):
                fail(f"{a.tree} is not empty")
            write_page(a.tree, page())
        else:
            write(a.tree, a.older)
    except (OSError, ValueError, KeyError, TypeError) as e:
        raise SystemExit(str(e) if isinstance(e, (OSError, ValueError)) else f"download page: broken manifest ({e!r})")
    print(os.path.join(a.tree, "index.html"))
    return 0


if __name__ == "__main__":
    sys.exit(main())

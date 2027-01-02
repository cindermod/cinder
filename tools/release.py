#!/usr/bin/env python3
"""Prepares a Cinder release: the GitHub release assets, their SHA256SUMS, release notes and the
/dl tree the one-line installers read. Publishes nothing by itself.

    python tools/release.py [--linux] --dist DIST [--asset PATH[=NAME] ...] [--out OUT] [--dl-out DIR]
    python tools/release.py --dist DIST --draft --signed DL --tested CODE     # also: a DRAFT GitHub release
    python tools/release.py --publish v1.1.0-linux       # publishes the draft for Linux, never as GitHub's latest release

DIST is what `python install/make_manifest.py --collect DIST` gathered on a build machine; --asset
adds a prebuilt file from another machine (PATH=NAME renames it, e.g.
`--asset CinderInstaller.zip=CinderInstaller-macos-arm64.zip`). Only the names in docs/install.md's
"What each system gets today" table are accepted, and libcinder.so.debug, the Linux runtime's debug data:
it goes to the GitHub release only, to read the addresses in crash reports (docs/building.md).

One run makes one release: the one for Windows and macOS (https://cinder.inimi.dev/dl, tag v<version>), or with
--linux the one for Linux (https://cinder.inimi.dev/dl/linux, tag v<version>-linux). It takes the files of its systems
from DIST and names the others. docs/maintaining.md, "Two addresses", says why there are two.

OUT (default: a new temp folder) gets:

    OUT/dl/        install/make_manifest.py's release folder: install.sh, install.ps1,
                   index.html, manifest.json, manifest.txt, SHA256SUMS, <version>/<asset>. This is what
                   https://cinder.inimi.dev/dl (or /dl/linux) serves.
    OUT/assets/    the GitHub release assets (the same bytes as dl/<version>/) and SHA256SUMS
    OUT/notes.md   release notes from the commit titles since the previous tag of the same kind, or the text of --notes FILE

The same notes go into manifest.json for the update notice: with --notes FILE that text, else the first commit
titles that fit. The manifest is signed, so read them before the signing.

--dry-run (the default) prints the plan and touches no network, except with --maps ADDRESS, which reads
the patch maps from there. --dl-out DIR copies OUT/dl to DIR
(new or empty), ready for rsync; it does not rsync. --draft creates a DRAFT release on GitHub
(token from GITHUB_TOKEN, never printed), uploads the assets and downloads each one back to check
its size and SHA-256. It needs the /dl folder that was tested and signed (install/sign_release.py), makes
the same release again and stops when a byte differs. Its manifests and signatures become assets too:
CinderInstaller.exe finds a newer release through them. The version is from tools/version.py.

Publishing is a step of its own. The draft for Windows and macOS is published on GitHub. The one for Linux is published
with --publish TAG: the button there would make it GitHub's latest release, and CinderInstaller.exe and the download
links read that one. Afterwards --publish looks which release is the latest, and puts it right when it is one for
Linux. Run it again at any time for that look alone.

A draft also needs published patch maps that aren't behind this commit's finders (tools/mapbehind.py):
--new-maps DIR has the maps made again from this commit, to compare with. A draft always reads the maps
from the address that every Cinder uses. A dry run looks at maps only with --maps WHERE, which can be
another address or a folder. It says what would stop a draft, and still ends with exit code 0.

A draft also stops when it would take a system away: one that can be installed from the release that is online at the
same address and has no files in this one. Everybody there would be offered an update that fails.
--allow-missing doesn't cover that, only --drop SYSTEM. A dry run compares with --older DIR.

Standard library only.
"""
import argparse, hashlib, http.client, io, json, os, plistlib, re, shutil, struct, subprocess, sys, tarfile
from pathlib import Path
import stat, tempfile, time, unicodedata, urllib.error, urllib.parse, urllib.request, zipfile, zlib
from xml.parsers.expat import ExpatError

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "install"))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(REPO, "runtime", "tools"))
sys.path.append(os.path.join(REPO, "patcher"))
import check_linux_abi  # noqa: E402
import dl_page  # noqa: E402
import linux_discord  # noqa: E402
import make_manifest  # noqa: E402
import mapbehind  # noqa: E402
import mapplatforms  # noqa: E402
import net  # noqa: E402
import sign_release  # noqa: E402
import update_levels  # noqa: E402
from installer_runtime import QJS_MARK, has_probes, runtime_evidence  # noqa: E402
import version as cinder_version  # noqa: E402

DOCS = os.path.join(REPO, "docs", "install.md")
DOCS_TABLE = "## What each system gets today"
GITHUB_REPO = "cindermod/cinder"
RELEASED_RE = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ")   # as make_manifest.py writes it
API = "https://api.github.com"
# The signed list, as /dl has it: one list for both places, so they can't say different things.
SIGNED_ERRORS = (ValueError, KeyError, OSError, subprocess.SubprocessError, tarfile.TarError)   # what checking the signed folder can raise
SIGNED_ASSETS = [name + end for name in sign_release.SIGNED for end in ("", ".sig")]


# ---- asset names ----------------------------------------------------------------------------

def asset_names(docs_path=DOCS):
    """The release asset names, in the order docs/install.md's "What each system gets today" table
    lists them. Only that table counts (other sections mention names too)."""
    text = open(docs_path, encoding="utf-8").read()
    start = text.find(DOCS_TABLE)
    if start < 0:
        raise SystemExit(f"{docs_path}: no '{DOCS_TABLE}' section")
    end = text.find("\n## ", start + len(DOCS_TABLE))
    section = text[start:end if end > 0 else len(text)]
    names = []
    for row in section.splitlines():
        if not row.startswith("|"):
            continue
        for name in re.findall(r"`([^`]+)`", row):
            if make_manifest.ASSET_RE.fullmatch(name) and name not in names:
                make_manifest.classify(name)   # raises if the installers would not take it
                names.append(name)
    if not names:
        raise SystemExit(f"{docs_path}: no asset names in '{DOCS_TABLE}'")
    return names


def sha256_file(path):
    return make_manifest.sha256_file(path)


def gather(dist, extra, names):
    """{name: path} from DIST and --asset PATH[=NAME]. Raises SystemExit on a name docs/install.md
    does not list or on two different files under one name."""
    found = {}

    def add(name, path):
        if name not in names and name != make_manifest.DEBUG_FILE:
            raise SystemExit(f"{path}: {name} is not a release asset name (docs/install.md lists: {', '.join(names)})")
        if name in found and sha256_file(found[name]) != sha256_file(path):
            raise SystemExit(f"two different files for {name}: {found[name]} and {path}")
        found[name] = path

    if dist:
        if not os.path.isdir(dist):
            raise SystemExit(f"{dist}: not a folder")
        for n in sorted(os.listdir(dist)):
            if os.path.isfile(os.path.join(dist, n)):
                add(n, os.path.join(dist, n))
    for spec in extra or []:
        path, _, name = spec.partition("=")
        if not os.path.isfile(path):
            raise SystemExit(f"{path}: no such file")
        add(name or os.path.basename(path), path)
    return found


# ---- checks on what is inside the assets ----------------------------------------------------

def pe_rcdata(path, res_id):
    """The bytes of RT_RCDATA resource res_id (its first language) in a PE file; b"" when it has none.
    installer/build.py puts version.txt there as RCDATA 2."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:2] != b"MZ":
        return b""
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe:pe + 4] != b"PE\0\0":
        return b""
    nsec, = struct.unpack_from("<H", data, pe + 6)
    opt_size, = struct.unpack_from("<H", data, pe + 20)
    opt = pe + 24
    magic, = struct.unpack_from("<H", data, opt)
    rsrc_rva, _ = struct.unpack_from("<II", data, opt + (96 if magic == 0x10B else 112) + 2 * 8)
    if not rsrc_rva:
        return b""
    sections = [struct.unpack_from("<IIII", data, opt + opt_size + 40 * i + 8) for i in range(nsec)]

    def offset(rva):
        for vsize, va, rawsize, rawptr in sections:
            if va <= rva < va + max(vsize, rawsize):
                return rva - va + rawptr
        raise ValueError(f"RVA {rva:#x} is in no section")

    base = offset(rsrc_rva)

    def entries(d):
        named, ids = struct.unpack_from("<HH", data, d + 12)
        return [struct.unpack_from("<II", data, d + 16 + 8 * i) for i in range(named + ids)]

    def subdir(d, want):
        for name, target in entries(d):
            if name == want and target & 0x80000000:
                return base + (target & 0x7FFFFFFF)
        return None

    d = subdir(base, 10)   # RT_RCDATA
    d = d and subdir(d, res_id)
    langs = entries(d) if d else []
    if not langs or langs[0][1] & 0x80000000:
        return b""
    rva, size = struct.unpack_from("<II", data, base + langs[0][1])
    o = offset(rva)
    return data[o:o + size]


def embedded_version(path, name):
    """The version an asset says it was built as (X.Y.Z+hash), "" when it should say but does not,
    None for assets that carry no version (the runtime, SHA256SUMS)."""
    try:
        if name.startswith("cinder-windows-"):
            with zipfile.ZipFile(path) as z:
                return z.read("VERSION").decode().strip() if "VERSION" in z.namelist() else ""
        if name.startswith("CinderInstaller-windows-"):
            return pe_rcdata(path, 2).decode("utf-8", "replace").strip()
        if name.startswith("cinder-linux-"):
            with tarfile.open(path, "r:gz") as t:
                names = t.getnames()
                return t.extractfile("VERSION").read().decode().strip() if "VERSION" in names else ""
        if name.startswith("CinderInstaller-macos-"):
            with zipfile.ZipFile(path) as z:
                key = MAC_INSTALLER + "Info.plist"
                if key not in z.namelist():
                    return ""
                info = plistlib.loads(z.read(key))
                return str(info.get("CFBundleShortVersionString", "")) if isinstance(info, dict) else ""
    except (OSError, ValueError, struct.error, tarfile.TarError, zipfile.BadZipFile, plistlib.InvalidFileException, ExpatError) as e:
        return f"unreadable ({e.__class__.__name__})"
    return None


def version_problem(name, v, version, head):
    """What is wrong with the version v that name says it is, None when it is version+<a prefix of head>, built from a
    clean tree."""
    if not v:
        return (f"{name} does not say which Cinder build it is (build it again; make_manifest.py --collect "
                "of this checkout records it)")
    number, _, commit = v.partition("+")
    if number != version:
        return f"{name} says it is Cinder {v}, the release is {version}"
    if commit.endswith("-dirty"):
        return f"{name} was built from uncommitted changes ({v})"
    if not commit:
        return f"{name} says {v} without the commit it was built from"
    if not head or not head.startswith(commit):
        return f"{name} was built from commit {commit}, the release is commit {(head or '?')[:12]}"
    return None


def version_warnings(found, version, head):
    """What is wrong with the versions the assets say they are."""
    said = [(name, embedded_version(path, name)) for name, path in sorted(found.items())]
    return [w for w in (version_problem(name, v, version, head) for name, v in said if v is not None) if w]


def linux_program_warnings(found, version, head):
    """What is wrong with the two programs in the Linux bundle: its VERSION is written when the bundle is put together,
    so a libcinder.so or cinder-scan of an older build would go out under this release's number."""
    name = "cinder-linux-x86_64.tar.gz"
    if name not in found:
        return []
    try:
        with tarfile.open(found[name], "r:gz") as t:
            library, scanner = ((t.extractfile(n) or io.BytesIO()).read() for n in ("libcinder.so", "cinder-scan"))
    except (OSError, EOFError, KeyError, tarfile.TarError, zlib.error) as e:
        return [f"{name}: could not read its programs ({e.__class__.__name__}: {e})"]
    out = [version_problem(f"{name} libcinder.so", check_linux_abi.built_as(library), version, head)]
    source = mapplatforms.scanner_source(REPO)
    if not source or mapplatforms.source_in(scanner) != source:
        out.append(f"{name} cinder-scan was built from other source than scanner/ of this commit (build it again: scanner/build_release.sh)")
    return [w for w in out if w]


def committed(paths, head):
    """{path: its bytes in the commit head, None when it isn't there}. ValueError when git can't tell."""
    r = subprocess.run(["git", "-C", REPO, "cat-file", "--batch"], input="".join(f"{head}:{p}\n" for p in paths).encode(), capture_output=True)
    out, stream = {}, io.BytesIO(r.stdout)
    for path in paths:
        said = stream.readline().split()
        if r.returncode or not said:
            raise ValueError(f"git can't read commit {head}")
        if said[-1] == b"missing":
            out[path] = None
            continue
        data = stream.read(int(said[2]))
        stream.read(1)
        out[path] = data if said[1] == b"blob" else None
    return out


def linux_source_warnings(found, head):
    """Which files that the Linux bundle has from the repository aren't the release commit's, byte for byte."""
    name = "cinder-linux-x86_64.tar.gz"
    if name not in found:
        return []
    sources = {n: os.path.relpath(path, make_manifest.REPO).replace(os.sep, "/") for n, path in make_manifest.linux_patcher().items()}
    sources |= {n: n for n in ("LICENSE", "THIRD_PARTY_NOTICES.md")}
    try:
        there = committed(list(sources.values()), head or "HEAD")
        with tarfile.open(found[name], "r:gz") as t:
            other = [n for n, source in sources.items() if (t.extractfile(n) or io.BytesIO()).read() != there[source]]
    except (OSError, EOFError, KeyError, ValueError, tarfile.TarError, zlib.error) as e:
        return [f"{name}: could not compare its files with the commit ({e.__class__.__name__}: {e})"]
    return [f"{name}: not the files of commit {(head or 'HEAD')[:12]}: {', '.join(sorted(other))} (collect it again from this commit)"] if other else []


# ---- the QuickJS each runtime was built with ---------------------------------------------------
# core/js.cpp carries "CINDER-QUICKJS-COMMIT:<commit>" (runtime/tools/qjs_stamp.py header). A build
# that reused QuickJS objects of an older submodule commit would ship the old engine silently.

QJS_SUBMODULE = "runtime/third_party/quickjs"


def runtime_binaries(path, name):
    """The Cinder runtime binaries in an asset, as (where, bytes): the standalone and
    installer copies of cindercore.dll (stamp only off Windows), the
    libcinder.so in the Linux bundle, the libcinder.dylib in the macOS installer. [] for the rest."""
    if name.startswith("CinderInstaller-windows-"):
        return [(f"{name} cindercore.dll", runtime_evidence(pe_rcdata(path, 1), pe_rcdata(path, 3)))]
    if name.startswith("cindercore-"):
        with open(path, "rb") as f:
            return [(name, f.read())]
    if name.startswith("cinder-linux-"):
        with tarfile.open(path, "r:gz") as t:
            return [(f"{name} {m.name}", t.extractfile(m).read()) for m in t.getmembers()
                    if m.isfile() and os.path.basename(m.name) == "libcinder.so"]
    if name.startswith("CinderInstaller-macos-"):
        with zipfile.ZipFile(path) as z:
            return [(f"{name} {n}", z.read(n)) for n in z.namelist() if n.endswith("/libcinder.dylib")]
    return []


def quickjs_commit(data):
    """The QuickJS commit a runtime binary says it was built with, None when it says none."""
    m = QJS_MARK.search(data)
    return m.group(1).decode() if m else None


def submodule_quickjs(head="HEAD"):
    """The QuickJS commit the release commit pins (the submodule's gitlink), None when unknown."""
    try:
        c = _git("rev-parse", f"{head}:{QJS_SUBMODULE}").strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return c if re.fullmatch(r"[0-9a-f]{40}", c) else None


def quickjs_warnings(found, expected):
    """What is wrong with the QuickJS the runtimes were built with: each must say the submodule's
    commit, without local changes."""
    out = []
    for name, path in sorted(found.items()):
        try:
            binaries = runtime_binaries(path, name)
        except (OSError, ValueError, struct.error, tarfile.TarError, zipfile.BadZipFile) as e:
            out.append(f"{name}: could not read its runtime to check QuickJS ({e.__class__.__name__}: {e})")
            continue
        for where, data in binaries:
            c = quickjs_commit(data)
            if c is None or c == "unknown":
                out.append(f"{where} does not say which QuickJS it was built with (build it again)")
            elif c.endswith("-dirty"):
                out.append(f"{where} was built with local changes in QuickJS ({c[:12]}-dirty)")
            elif not expected:
                out.append(f"{where} was built with QuickJS {c[:12]}, and the submodule's commit could not be read")
            elif c != expected:
                out.append(f"{where} was built with QuickJS {c[:12]}, the submodule is {expected[:12]} "
                           "(stale objects: build it again)")
    return out


def debug_warnings(found, debug):
    """What is wrong with the Linux runtime's debug file: without the one of exactly this build nobody can read
    the addresses in this release's crash reports."""
    name = "cinder-linux-x86_64.tar.gz"
    if name not in found:
        return [f"{make_manifest.DEBUG_FILE} is there without {name}"] if debug else []
    if not debug:
        return [f"{make_manifest.DEBUG_FILE} is missing: --collect puts it beside {name}"]
    try:
        with open(debug, "rb") as f:
            data = f.read()
        for _, library in runtime_binaries(found[name], name):
            check_linux_abi.check_debug(library, data)
    except (OSError, ValueError, struct.error, tarfile.TarError) as e:
        return [f"{name}: {e}"]
    return []


def refuse_probes(found):
    """ValueError when a runtime in the release has the research probes. (A Windows installer is read on Windows only;
    installer/build.py refuses such a runtime itself.)"""
    for name, path in sorted(found.items()):
        try:
            binaries = runtime_binaries(path, name)
        except (OSError, ValueError, struct.error, tarfile.TarError, zipfile.BadZipFile):
            continue   # quickjs_warnings says so
        for where, data in binaries:
            if has_probes(data):
                raise ValueError(f"{where} was built with the research probes (runtime\\build.cmd probes): build it without them")


# ---- release notes --------------------------------------------------------------------------

TITLE_RE = re.compile(r"^(?P<type>[a-z]+)(?:\((?P<scope>[^()]*)\))?(?P<bang>!)?: (?P<subject>.+)$")
GROUPS = [("breaking", "Changes that need attention"), ("feat", "New"), ("plugin", "Plugins"), ("fix", "Fixed")]


def _git(*args):
    return subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", check=True).stdout


def previous_tag(head="HEAD", linux=False):
    """The newest v<version> tag reachable from head (v<version>-linux for Linux), or None."""
    which = ["--match", "v[0-9]*-linux"] if linux else ["--match", "v[0-9]*", "--exclude", "*-linux"]
    r = subprocess.run(["git", "-C", REPO, "describe", "--tags", "--abbrev=0", *which, head],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    return r.stdout.strip() or None if r.returncode == 0 else None


def commit_messages(since, head="HEAD"):
    """Full messages of the non-merge commits in since..head, oldest first."""
    out = _git("log", "--no-merges", "--reverse", "--format=%B%x00", f"{since}..{head}")
    return [m.strip() for m in out.split("\0") if m.strip()]


def _subject(s):
    s = s.strip().rstrip(".")
    return s[:1].upper() + s[1:]


def group_commits(messages):
    """{group: [line]} plus a count of the commits left out (docs, tests, chores, ...)."""
    groups = {k: [] for k, _ in GROUPS}
    other = 0
    for msg in messages:
        title, _, body = msg.partition("\n")
        if title.startswith('Revert "'):
            groups["fix"].append(f"Reverted {title[len('Revert '):]}")
            continue
        m = TITLE_RE.match(title)
        if not m:
            other += 1
            continue
        kind, scope, subject = m["type"], (m["scope"] or "").strip(), _subject(m["subject"])
        if m["bang"] or re.search(r"^BREAKING[ -]CHANGE:", body, re.M):
            groups["breaking"].append(f"{subject} ({scope})" if scope else subject)
        if kind == "feat":
            groups["feat"].append(f"{subject} ({scope})" if scope else subject)
        elif kind in ("plugin", "plugins"):
            groups["plugin"].append(f"**{scope}**: {subject}" if scope else subject)
        elif kind in ("fix", "perf", "revert"):
            groups["fix"].append(f"{subject} ({scope})" if scope else subject)
        elif not m["bang"]:
            other += 1
    return groups, other


def release_notes(version, messages, prev, names, linux=False):
    groups, other = group_commits(messages)
    what = " for Linux" if linux else ""
    lines = [f"Cinder {version}{what}.", ""]
    lines.append(f"Changes since {prev}." if prev else f"The first Cinder release{what}; the changes below are everything so far.")
    for key, heading in GROUPS:
        if groups[key]:
            lines += ["", f"### {heading}", ""]
            lines += [f"- {x}" for x in groups[key]]
    if other:
        lines += ["", f"Also {other} other change{'s' if other != 1 else ''} (docs, tests, build and tidying)."]
    lines += ["", "### Install", "",
              "```", *([f"curl -fsSL {dl_page.LINUX_BASE}/install.sh | sh      # Linux (x86-64)"] if linux else
                       [f"curl -fsSL {dl_page.BASE}/install.sh | sh      # macOS (Apple silicon)",
                        f"irm {dl_page.BASE}/install.ps1 | iex          # Windows (x64)"]), "```", "",
              "Or download a file below: " + ", ".join(f"`{n}`" for n in names) + ".",
              "`manifest.json` and `manifest.txt` are signed. They have the checksum of every file."]
    return "\n".join(lines) + "\n"


def update_notes(messages, limit=make_manifest.NOTES_MAX):
    """The short plain-text changelog manifest.json carries as `notes` (the update notice and the
    Updater page show it, launcher/updater.py): release_notes' groups without markdown, cut at a
    whole line to fit `limit`. None when no commit says anything a user would notice."""
    groups, _ = group_commits(messages)
    lines = []
    for key, heading in GROUPS:
        if groups[key]:
            lines += ([""] if lines else []) + [f"{heading}:"] + [f"- {x.replace('**', '')}" for x in groups[key]]
    out, more = [], "- ... (the full list is on the release page)"
    for i, line in enumerate(lines):
        if len("\n".join(out + [line] + ([more] if i < len(lines) - 1 else []))) > limit:
            out.append(more)
            break
        out.append(line)
    return "\n".join(out) or None


MARKDOWN = re.compile(r"^```|\*\*|\]\(|<!--")     # the Updater page shows these as they are. It knows only headings (# New)
UNFINISHED = re.compile(r"\bTODO\b|\bFIXME\b|\(draft\)", re.I)


def read_notes(path):
    """The text of --notes FILE, for manifest.json and the release page alike. ValueError when it isn't fit to go out:
    it is never cut or corrected, as it gets signed."""
    try:
        text = Path(path).read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError) as e:
        raise ValueError(f"--notes {path}: " + ("not UTF-8" if isinstance(e, UnicodeDecodeError) else str(e.strerror))) from e
    text = text.replace("\r\n", "\n").strip()
    if not text:
        raise ValueError(f"--notes {path}: the file is empty")
    if len(text) > make_manifest.NOTES_MAX:
        raise ValueError(f"--notes {path}: {len(text)} characters, at most {make_manifest.NOTES_MAX}. Nothing is cut off: make it shorter")
    for n, line in enumerate(text.split("\n"), 1):
        # Cc: control characters. Cf: invisible ones, such as a byte order mark or those that turn the reading direction.
        odd = next((c for c in line if unicodedata.category(c) in ("Cc", "Cf") or c in "\u2028\u2029"), None)
        if odd:
            raise ValueError(f"--notes {path}: line {n} has the control character U+{ord(odd):04X}")
        for rule, what in ((UNFINISHED, "looks unfinished"), (MARKDOWN, "has Markdown, which the Updater page doesn't know")):
            found = rule.search(line)
            if found:
                raise ValueError(f"--notes {path}: line {n} {what} ({found[0].strip()})")
    return text


# ---- the local part: out folder, assets, sums, notes, /dl tree -------------------------------

check_linux_elf = check_linux_abi.check


def check_linux_bundle(path, name):
    """Match make_manifest.collect's Linux payload without unpacking or running it."""
    required = ("libcinder.so", "cinder-scan", "VERSION", "LICENSE", "THIRD_PARTY_NOTICES.md", *make_manifest.linux_patcher())
    try:
        with tarfile.open(path, "r:gz") as archive:
            members = {}
            for entry in archive:
                key = entry.name
                while key.startswith("./"):
                    key = key[2:]
                if key not in required:
                    raise SystemExit(f"{name}: {entry.name!r} doesn't belong in it (make_manifest.py --collect puts no such file there)")
                if key in members:
                    raise SystemExit(f"{name}: duplicate {key}")
                members[key] = entry
            for key in required:
                entry = members.get(key)
                if not entry or not entry.isfile() or not entry.size:
                    raise SystemExit(f"{name}: missing or invalid {key}")
            for key in ("libcinder.so", "cinder-scan"):
                with archive.extractfile(members[key]) as file:
                    try:
                        check_linux_elf(file.read(), key)
                    except ValueError as e:
                        raise SystemExit(f"{name}: {key}: {e}") from e
    except (OSError, EOFError, tarfile.TarError, zlib.error) as e:
        raise SystemExit(f"{name}: cannot read Linux archive ({e})") from e


MAC_INSTALLER = "Cinder Installer.app/Contents/"


def check_mac_bundle(path, name):
    """Check the ZIP made by installer/mac/build.sh without launching or extracting any apps."""
    app = MAC_INSTALLER + "Resources/Cinder.app/Contents/"
    link = app + "Helpers/Cinder Link.app/Contents/"
    bundles = ((MAC_INSTALLER, "CinderInstaller", "dev.inimi.cinder.installer"),
               (app, "Cinder", "dev.inimi.cinder"),
               (link, "CinderLink", "dev.inimi.cinder.link"))
    cpu = 0x0100000c if name.endswith("-arm64.zip") else 0x01000007  # arm64 / x86-64
    try:
        with zipfile.ZipFile(path) as archive:
            members = {}
            for entry in archive.infolist():
                members.setdefault(entry.filename, []).append(entry)

            def read(key, executable=False):
                entries = members.get(key, [])
                if len(entries) != 1:
                    raise SystemExit(f"{name}: {'duplicate' if entries else 'missing'} {key}")
                entry = entries[0]
                mode = entry.external_attr >> 16
                if not entry.file_size or entry.is_dir() or stat.S_IFMT(mode) not in (0, stat.S_IFREG):
                    raise SystemExit(f"{name}: invalid {key}")
                if executable and not mode & stat.S_IXUSR:
                    raise SystemExit(f"{name}: {key} is not executable")
                return archive.read(entry)

            def binary(key, kind=2):  # MH_EXECUTE or MH_DYLIB, thin 64-bit little-endian Mach-O
                data = read(key, executable=kind == 2)
                if len(data) >= 32:
                    magic, arch, _, filetype, commands, size = struct.unpack_from("<6I", data)
                    if (magic, arch, filetype) == (0xfeedfacf, cpu, kind) and 0 < 8 * commands <= size <= len(data) - 32:
                        return
                raise SystemExit(f"{name}: wrong architecture, type or incomplete Mach-O in {key}")

            build = None
            for folder, executable, identifier in bundles:
                binary(folder + "MacOS/" + executable)
                key = folder + "Info.plist"
                try:
                    info = plistlib.loads(read(key))
                except (ValueError, ExpatError, plistlib.InvalidFileException) as exc:
                    raise SystemExit(f"{name}: unreadable {key}") from exc
                if (not isinstance(info, dict) or info.get("CFBundleExecutable") != executable
                        or info.get("CFBundleIdentifier") != identifier):
                    raise SystemExit(f"{name}: incorrect bundle identity in {key}")
                if build is None:
                    build = info.get("CFBundleShortVersionString")
                if (not isinstance(build, str) or not build or info.get("CFBundleVersion") != build
                        or info.get("CFBundleShortVersionString") != build):
                    raise SystemExit(f"{name}: missing or mismatched build in {key}")
            binary(app + "MacOS/CinderUI")
            binary(app + "Resources/libcinder.dylib", kind=6)
    except (OSError, EOFError, RuntimeError, zipfile.BadZipFile, zlib.error) as exc:
        raise SystemExit(f"{name}: cannot read macOS archive ({exc})") from exc


def check_bundle(path, name):
    if name.startswith("cinder-linux-"):
        check_linux_bundle(path, name)
    elif name.startswith("CinderInstaller-macos-"):
        check_mac_bundle(path, name)


def build(args):
    linux, every = getattr(args, "linux", False), asset_names()
    names = [n for n in every if (make_manifest.classify(n)[0] == "linux") == linux]
    if args.version:
        version, source = args.version, "--version"
    elif os.environ.get("CINDER_VERSION", "").strip():
        version, source = cinder_version.version(), "CINDER_VERSION"
    else:
        try:
            version, source = cinder_version.compute(), "git"   # one history walk (tens of seconds on Windows)
        except (OSError, subprocess.CalledProcessError):
            version, source = "0.0.0", "none"
    if args.build:
        build_id = args.build
    elif args.version:
        build_id = args.version
    else:
        h = cinder_version.build_hash()
        build_id = f"{version}+{h}" if h else version
    tag = f"v{version}" + ("-linux" if linux else "")
    found = gather(args.dist, args.asset, every)
    mine = [*names, make_manifest.DEBUG_FILE] if linux else names
    others = sorted(n for n in found if n not in mine)      # (one folder can have the files of both releases)
    for name in others:
        del found[name]
    debug = found.pop(make_manifest.DEBUG_FILE, None)
    if not found:
        if others:
            raise SystemExit(f"no assets for this release, only {', '.join(others)}: " +
                             ("leave out --linux for them" if linux else "add --linux for them"))
        raise SystemExit("no assets: give --dist DIST (from make_manifest.py --collect) and/or --asset PATH")
    for name, path in found.items():
        check_bundle(path, name)
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix=f"cinder-release-{version}-"))
    if os.path.isdir(out) and os.listdir(out):
        raise SystemExit(f"{out} is not empty; give an empty or new folder")
    stage, dl, assets = (os.path.join(out, d) for d in ("stage", "dl", "assets"))
    os.makedirs(stage)
    for name, path in found.items():
        staged = shutil.copy2(path, os.path.join(stage, name))
        # A concurrent build can replace the source after the early check.
        check_bundle(staged, name)
    try:
        head = _git("rev-parse", "HEAD").strip()
        prev = previous_tag(linux=linux)
        since = prev or cinder_version.BASE_COMMIT
        messages = commit_messages(since)
    except (OSError, subprocess.CalledProcessError):
        head, prev, since, messages = None, None, None, []
    # notes / notes_url: what the update notice and the Updater page show of this release.
    own = getattr(args, "notes_text", None)
    short = own or update_notes(messages)
    manifest = make_manifest.make(stage, dl, args.compat, version=version, build=build_id, now=args.released,
                                  min_updater=getattr(args, "min_updater", None), notes=short,
                                  notes_url=f"https://github.com/{GITHUB_REPO}/releases/tag/{tag}",
                                  older=getattr(args, "older", None), urgent=getattr(args, "urgent", False))
    shutil.rmtree(stage)
    os.makedirs(assets)
    rows = []
    for name in names:   # docs order
        if name not in found:
            continue
        src = os.path.join(dl, version, name)
        dst = os.path.join(assets, name)
        shutil.copy2(src, dst)
        rows.append({"name": name, "path": dst, "size": os.path.getsize(dst), "sha256": sha256_file(dst)})
    download = [r["name"] for r in rows]
    if debug:
        debug = shutil.copy2(debug, os.path.join(assets, make_manifest.DEBUG_FILE))
        rows.append({"name": make_manifest.DEBUG_FILE, "path": debug, "size": os.path.getsize(debug), "sha256": sha256_file(debug)})
    with open(os.path.join(assets, "SHA256SUMS"), "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(f"{r['sha256']}  {r['name']}\n" for r in rows))
    sums = os.path.join(assets, "SHA256SUMS")
    rows.append({"name": "SHA256SUMS", "path": sums, "size": os.path.getsize(sums), "sha256": sha256_file(sums)})

    # Check the exact copies to be published. A concurrent build can replace the source files.
    found = {name: os.path.join(assets, name) for name in found}
    refuse_probes(found)
    notes = own + "\n" if own else release_notes(version, messages, prev, download + ["SHA256SUMS"], linux)
    with open(os.path.join(out, "notes.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(notes)
    return {
        "version": version, "build": build_id, "tag": tag, "title": f"Cinder {version}" + (" for Linux" if linux else ""),
        "base": dl_page.LINUX_BASE if linux else dl_page.BASE, "linux": linux, "others": others, "head": head, "prev": prev, "since": since,
        "commits": len(messages), "names": names, "assets": rows, "missing": [n for n in names if n not in found],
        "warnings": version_warnings(found, version, head) + linux_program_warnings(found, version, head)
                    + linux_source_warnings(found, head) + quickjs_warnings(found, submodule_quickjs(head or "HEAD"))
                    + debug_warnings(found, debug) + pin_problem(manifest) + notes_warnings(notes),
        "out": out, "dl": dl, "notes": notes, "manifest": manifest,
        "manifest_missing": [k for k in manifest["missing"] if k.startswith("linux-") == linux], "dirty": build_id.endswith("-dirty"), "version_source": source,
        "notice": notice_line(own, short, messages),
    }


MOST_NOTES = 125000     # characters: GitHub takes no longer text for a release


def notes_warnings(notes):
    return [f"the release notes have {len(notes)} characters, and GitHub takes {MOST_NOTES}: give a text of your own with --notes"] \
        if len(notes) > MOST_NOTES else []


def notice_line(own, short, messages):
    """What the update notice says, for the plan: the text of --notes, or which part of the commit titles."""
    if own:
        return f"the text of --notes, {len(own)} characters, the same as on the release page"
    every = sum(len(v) for v in group_commits(messages)[0].values())
    if not short:
        return "nothing: no commit title says anything a user would notice"
    # (one title can be too long by itself: then only the line about the full list is there)
    taken = sum(line.startswith("- ") and not line.startswith("- ... (") for line in short.split("\n"))
    return (f"the first {taken} of the {every} changes below, oldest first in each group ({len(short)} characters)" if taken < every
            else f"all {every} changes below") + ". --notes FILE gives it a text of its own"


def use_signed_options(args):
    """Makes the draft with the signed folder's own time and --min-updater. ValueError unless it is the tested
    folder, signed with Cinder's key."""
    sign_release.check(Path(REPO), Path(args.signed), args.tested)
    m = json.loads((Path(args.signed) / "manifest.json").read_bytes().decode("utf-8"))
    if dl_page.for_linux(m) != args.linux:
        raise ValueError("the signed folder is the release for Linux: add --linux" if dl_page.for_linux(m) else
                         "the signed folder is not a release for Linux: leave out --linux")
    if getattr(args, "urgent", False) and m.get("urgent") is not True:
        raise ValueError("--urgent requires a release signed as urgent")
    args.urgent = m.get("urgent") is True
    for name in ("released", "min_updater"):
        if getattr(args, name) not in (None, m.get(name)):
            raise ValueError(f"--{name.replace('_', '-')} is not what the signed release has")
        setattr(args, name, m.get(name))
    if getattr(args, "notes_text", None) not in (None, m.get("notes")):
        raise ValueError("--notes is not the text that the signed release has")


def add_signed(plan, signed, tested):
    """Puts the signed folder's manifests and signatures among the assets. ValueError unless the release just
    made is that folder, byte by byte, and the folder is still the tested and signed one."""
    sums = [(Path(folder) / sign_release.SUMS).read_bytes() for folder in (plan["dl"], signed)]
    if sums[0] != sums[1]:
        raise ValueError("the release made from --dist is not the signed one: other files, another commit, "
                         "or another --older or --notes than its dry run had")
    sign_release.check(Path(REPO), Path(signed), tested)     # again: making the release took a while
    for name in SIGNED_ASSETS:
        dst = os.path.join(plan["out"], "assets", name)
        shutil.copy2(os.path.join(signed, name), dst)
        plan["assets"].append({"name": name, "path": dst, "size": os.path.getsize(dst), "sha256": sha256_file(dst)})


def copy_dl(plan, dest):
    dest = os.path.abspath(dest)
    if os.path.isdir(dest) and os.listdir(dest):
        raise SystemExit(f"--dl-out {dest} is not empty; give an empty or new folder")
    shutil.copytree(plan["dl"], dest, dirs_exist_ok=True)
    return dest


def print_plan(plan, args, out=sys.stdout):
    p = lambda s="": print(s, file=out)  # noqa: E731
    p(f"{plan['title']} (build {plan['build']}), tag {plan['tag']}, for {plan['base']}")
    p(f"  commit      {plan['head'] or 'unknown'}")
    p(f"  notes from  {plan['prev'] or 'no earlier tag of this kind: everything since ' + str(plan['since'])} ({plan['commits']} commits)")
    p(f"  out         {plan['out']}")
    p()
    p("GitHub release assets (names from docs/install.md):")
    for r in plan["assets"][:-1]:
        p(f"  {r['name']:<38} {r['size']:>10} bytes  sha256 {r['sha256']}")
    for n in plan["missing"]:
        p(f"  {n:<38} MISSING (not in --dist / --asset)")
    r = plan["assets"][-1]
    p(f"  {r['name']:<38} {r['size']:>10} bytes  sha256 {r['sha256']}  (sums of the files above)")
    if plan["others"]:
        p(f"  Left out, they go into the other release ({'without' if plan['linux'] else 'with'} --linux): {', '.join(plan['others'])}")
    p()
    p(f"/dl tree (install.sh / install.ps1 read it): {plan['dl']}")
    p("  index.html, install.sh, install.ps1, manifest.json, manifest.txt, SHA256SUMS, "
      f"{plan['version']}/ ({sum(r['name'] in plan['names'] for r in plan['assets'])} files)")
    if plan["manifest_missing"]:
        p(f"  the installers say 'not available yet' on: {', '.join(plan['manifest_missing'])}")
    if args.dl_out:
        p(f"  copied to {os.path.abspath(args.dl_out)} (rsync it to the server by hand)")
    if plan["warnings"]:
        p()
        p("Warnings:")
        for w in plan["warnings"]:
            p(f"  {w}")
    p()
    p(f"Update notice (notes in manifest.json, which gets signed): {plan['notice']}")
    p()
    p(f"Release notes ({os.path.join(plan['out'], 'notes.md')}):")
    for line in plan["notes"].splitlines():
        p("  | " + line)
    p()
    if args.draft:
        p(f"--draft: creating a DRAFT release {plan['tag']} on {args.repo}")
    else:
        p("Dry run: nothing was sent anywhere. With --draft this would:")
        p(f"  1. check: clean tree, version from the commit titles, commit {(plan['head'] or '?')[:12]} on {args.repo}'s")
        p(f"     main, no tag or release {plan['tag']} yet, every asset present and built from this commit")
        p("     and the signed folder (--signed) byte by byte the release made here")
        p(f"  2. create a DRAFT release {plan['tag']} (target {(plan['head'] or '?')[:12]}, the notes above)")
        p(f"  3. upload {len(plan['assets'])} assets and the signed folder's {', '.join(SIGNED_ASSETS)}, then download each one back and check its size and sha256")
        p("  Publishing the draft (which creates the tag) is done by hand.")


# ---- GitHub ----------------------------------------------------------------------------------

class GitHubError(Exception):
    pass


NET_ERRORS = (OSError, http.client.HTTPException, ValueError)   # URLError and timeouts are OSErrors


class GitHub:
    """A small REST client. The token goes only into the Authorization header, only to the API
    host (and uploads.github.com for the real API), and is not passed on to redirects (asset
    downloads redirect to a signed storage URL)."""

    def __init__(self, repo, token, api=None):
        self.repo, self._token, self.api = repo, token, (api or API).rstrip("/")

    def scrub(self, text):
        """text with the token taken out (also as repr shows it, and any Bearer header value)."""
        text = str(text)
        for form in {self._token, repr(self._token)[1:-1], repr(self._token.encode())[2:-1]}:
            if form:
                text = text.replace(form, "[token]")
        return re.sub(r"Bearer\s+\S+", "Bearer [token]", text)

    def error(self, text):
        return GitHubError(self.scrub(text))

    def token_ok_for(self, url):
        if url.startswith(self.api + "/"):
            return True
        return self.api == API and url.startswith("https://uploads.github.com/")

    def request(self, method, url, body=None, headers=None, accept="application/vnd.github+json", raw=False):
        if not url.startswith("http"):
            url = self.api + url
        where = f"{method} {urllib.parse.urlsplit(url).path}"
        if not self.token_ok_for(url):
            parts = urllib.parse.urlsplit(url)
            raise self.error(f"{where}: not sending the token to {parts.scheme}://{parts.netloc}")
        data, hdrs = None, {"Accept": accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "cinder-release"}
        if isinstance(body, (dict, list)):
            data = json.dumps(body).encode()
            hdrs["Content-Type"] = "application/json"
        elif body is not None:
            data = body
        hdrs.update(headers or {})
        req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
        req.add_unredirected_header("Authorization", f"Bearer {self._token}")
        try:
            resp = urllib.request.urlopen(req, timeout=600, context=net.context())   # (as in discord_manifests.py)
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode() or "{}").get("message", "")
            except NET_ERRORS + (AttributeError,):
                msg = ""
            hint = " (the token may lack a permission: it needs Contents and Workflows, both read and write)" \
                if method != "GET" and e.code in (403, 404) else ""      # GitHub says "Not Found" for that too
            raise self.error(f"{where}: HTTP {e.code} {msg}".strip() + hint) from None
        except urllib.error.URLError as e:
            raise self.error(f"{where}: {e.reason}") from None
        except NET_ERRORS as e:
            raise self.error(f"{where}: {e.__class__.__name__}: {e}") from None
        if raw:
            return resp
        try:
            with resp:
                text = resp.read().decode()
            return json.loads(text) if text else None
        except NET_ERRORS as e:
            raise self.error(f"{where}: reading the answer: {e.__class__.__name__}: {e}") from None

    def status(self, url):
        """The HTTP status of a GET (200 when it worked)."""
        try:
            self.request("GET", url)
            return 200
        except GitHubError as e:
            m = re.search(r": HTTP (\d+)", str(e))
            if m:
                return int(m.group(1))
            raise


def _run_git(*args):
    """(returncode, stdout) of a git command in REPO; (None, error) when git cannot run."""
    try:
        r = subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
        return r.returncode, r.stdout
    except OSError as e:
        return None, str(e)


def tree_changes(exclude=()):
    """Paths git status reports as changed or untracked, skipping the given folders (everything in
    them) and files (just that file) when they are inside the repo: --dist, --out, --dl-out and the
    --asset files. None when git status cannot run."""
    rc, out = _run_git("status", "--porcelain", "--untracked-files=all")
    if rc != 0:
        return None
    skip = []
    for e in exclude:
        if not e:
            continue
        try:
            rel = os.path.relpath(os.path.abspath(e), REPO)
        except ValueError:   # another drive
            continue
        if rel != os.curdir and not rel.startswith(os.pardir) and not os.path.isabs(rel):
            rel = rel.replace(os.sep, "/").rstrip("/")
            skip.append(rel if os.path.isfile(e) else rel + "/")
    changed = []
    for line in out.splitlines():
        path = line[3:].split(" -> ")[-1].strip().strip('"')
        if not any(path == s if not s.endswith("/") else (path.rstrip("/") + "/").startswith(s) for s in skip):
            changed.append(path)
    return changed


def override_problems(args):
    """Version overrides are for dry runs: a draft's version and tag come from the commit."""
    problems = []
    if args.version or args.build:
        problems.append("--version / --build are for dry runs; a draft takes its version from the commit titles")
    for k in ("CINDER_VERSION", "CINDER_BUILD_HASH"):
        if os.environ.get(k, "").strip():
            problems.append(f"{k} is set; unset it, a draft takes its version from the commit titles")
    return problems


PIN_DAYS = 5   # a release whose Discord ends sooner would need the next one at once
PIN_DAYS_OF = {"1.2.0": 3}   # releases that may go out with fewer days left: this one only, every other has PIN_DAYS


def pin_problem(manifest, now=None):
    """Why the Linux Discord this release names isn't fit to go out (empty: it is): a build stops connecting 14 days
    after Discord made it."""
    if "linux-x86_64" in manifest.get("missing", ()):   # (this release has no Linux part)
        return []
    entry = manifest["discord"].get("linux-x86_64") or {}
    pin = entry.get("pin")
    if pin is None:
        return []
    left = entry["builds"][pin]["built"] + linux_discord.LIFE - (time.time() if now is None else now)
    days = PIN_DAYS_OF.get(manifest.get("version"), PIN_DAYS)
    if left >= days * 86400:
        return []
    how = f"stops connecting in {left / 86400:.1f} days" if left > 0 else f"stopped connecting {-left / 86400:.1f} days ago"
    return [f"the Linux pin in install/compat.json, Discord {pin}, {how}: test a newer build and pin that (at least {days} days left)"]


def local_problems(plan, args):
    """Reasons not to make the draft that need no network (empty: go ahead)."""
    problems = override_problems(args)
    if plan["version_source"] != "git":
        problems.append(f"the version {plan['version']} comes from {plan['version_source']}, not from "
                        "tools/version.py's history walk")
    if plan["version"] == "0.0.0":
        problems.append("the version is 0.0.0 (tools/version.py could not read the history)")
    assets = [a.partition("=")[0] for a in (args.asset or [])]
    changes = tree_changes([plan["out"], args.dl_out, args.dist] + assets)   # inputs and outputs, not sources
    if changes is None:
        problems.append("could not run git status, so the tree may not be clean")
    elif changes or plan["dirty"]:
        shown = ", ".join(changes[:5]) + (f" and {len(changes) - 5} more" if len(changes) > 5 else "")
        problems.append(f"the tree has uncommitted changes ({shown or 'build id says -dirty'}); "
                        "the version and tag would not match a commit")
    rc, _ = _run_git("rev-parse", "-q", "--verify", f"refs/tags/{plan['tag']}")
    if rc is None or rc > 1:
        problems.append(f"could not check for a local tag {plan['tag']}")
    elif rc == 0:
        problems.append(f"the tag {plan['tag']} already exists here")
    if plan["missing"] and not args.allow_missing:
        problems.append(f"missing assets: {', '.join(plan['missing'])} (or --allow-missing)")
    problems += plan["warnings"]
    if not plan["head"]:
        problems.append("no git commit to tag")
    return problems


def packed_windows_files(plan):
    """Fingerprint the staged installer, including the actual compressed runtime."""
    path = next((a["path"] for a in plan["assets"] if a["name"] == "CinderInstaller-windows-x86_64.exe"), None)
    if not path:
        raise ValueError("missing Windows x64 installer")
    hashes = {}
    runtime_evidence(pe_rcdata(path, 1), pe_rcdata(path, 3), hashes)
    return hashes, hashlib.sha256(pe_rcdata(path, 5)).hexdigest()


def runtime_delivery_problems(plan, previous):
    """Check a Windows x64 runtime-only update against the previous client release."""
    if not previous:
        return ["runtime delivery needs the previous Windows release"]
    old = previous.get("version")
    base = str(previous.get("build", "")).removeprefix(f"{old}+")
    parse = sign_release.updater.parse_version
    current, target = parse(old), parse(plan["version"])
    if current is None or not str(previous.get("build", "")).startswith(f"{old}+") or not re.fullmatch("[0-9a-f]{7,40}", base):
        return ["cannot identify the previous Windows source commit"]
    if not plan["head"] or target is None or target <= current:
        return ["runtime delivery needs a newer release and its source commit"]
    new = plan["manifest"]
    minimum = parse(new.get("min_updater"))
    if new.get("min_updater") and (minimum is None or minimum > current):
        return ["the previous updater cannot install this release"]
    try:
        before, after = (sign_release.updater.assets(m, ("windows", "x86_64")) for m in (previous, new))
        paths = update_levels.changed(base, plan["head"])
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as e:
        return [f"cannot verify runtime delivery: {e}"]
    if update_levels.plan(paths)["level"] != "L2":
        return ["expected a runtime change without changes requiring a full client build"]
    for role, key in (("app", "content_sha256"), ("app", "list_sha256"), ("script", "sha256")):
        digest = before[role].get(key)
        if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest) or digest != after[role].get(key):
            return [f"cannot reuse the installed {role}: changed or missing {key}"]
    if before["runtime"]["sha256"] == after["runtime"]["sha256"]:
        return ["the Windows runtime is unchanged"]
    try:
        packed, script_hash = packed_windows_files(plan)
    except (OSError, ValueError, struct.error) as e:
        return [f"cannot verify installer contents: {e}"]
    if script_hash != after["script"]["sha256"]:
        return ["the installer and update contain different install scripts"]
    if packed.pop(make_manifest.RUNTIME_DLL, None) != after["runtime"]["sha256"]:
        return ["the installer and update contain different Windows runtimes"]
    if (packed.pop(make_manifest.APP_LIST, None) != after["app"]["list_sha256"]
            or make_manifest.app_content_id(packed) != after["app"]["content_sha256"]):
        return ["the installer and update contain different Windows app files"]
    return []


def online_problems(plan, args, where):
    """What this release would do wrong when it takes the place of the one that is online: at this address, or in this
    copy of it (--older)."""
    try:
        online = sign_release.online_manifest(where)
    except ValueError as e:
        return [str(e)]
    delivery = runtime_delivery_problems(plan, online) if getattr(args, "check_runtime_only", False) else []
    if not online:
        if delivery:
            return delivery
        print(f"\nThere is no release at {where} yet, so this one takes nothing away.")
        return []
    out = delivery + sign_release.left_out(plan["manifest"], online, args.drop or ())
    new, old = (sign_release.updater.parse_version(x["version"]) or (0,) for x in (plan, online))
    builds = sorted((plan["build"], online["build"]), key=len)      # (the same one again is fine; git can write its commit longer by then)
    if new <= old and not builds[1].startswith(builds[0]):
        out.append(f"Cinder {online['version']} is online: an installed Cinder never takes {plan['version']}. The number has to be "
                   "higher (docs/maintaining.md, \"Setting the version\")")
    return out


def map_report(plan, args):
    """[(level, map, why)]: how the published patch maps are behind this commit's finders. For a draft always
    the ones users get: another place can be up to date while theirs is behind."""
    where = mapbehind.mapapply.DEFAULT_MAP_BASE if args.draft else args.maps
    return mapbehind.check(where, args.new_maps or [], [r["name"] for r in plan["assets"]], plan["version"])


def map_problems(rows, args):
    """The rows of map_report that stop a draft."""
    stop = {mapbehind.MUST} | (set() if args.allow_ptb_behind else {mapbehind.PTB})
    return [f"patch map {name}: {why}" + (" (or --allow-ptb-behind)" if level == mapbehind.PTB else "")
            for level, name, why in rows if level in stop]


def print_maps(rows, args, out=None):
    out = out or sys.stdout
    print("Patch maps that are behind this commit's finders:" if rows else
          "Patch maps: the published ones are up to date with this commit's finders.", file=out)
    stop = map_problems(rows, args)
    for row in rows:
        print(f"  {'STOPS A DRAFT' if map_problems([row], args) else 'only a note  '}  {row[1]}: {row[2]}", file=out)
    if stop:
        print("  docs/maintaining.md, \"Before a release\", says what to do."
              + ("" if args.draft else " This is a dry run, so it ends with exit code 0 all the same."), file=out)


def github_repo_of(url):
    """owner/name of a github.com remote URL (https, ssh:// or git@github.com:owner/name), else None."""
    url = url.strip()
    if "://" in url:
        parts = urllib.parse.urlsplit(url)
        if parts.scheme not in ("https", "ssh", "git+ssh", "ssh+git"):
            return None
        host, path = (parts.hostname or "").lower(), parts.path
    else:
        m = re.fullmatch(r"(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(?!/)(.+)", url)   # scp-like
        if not m:
            return None
        host, path = m[1].lower(), m[2]
    if host != "github.com":
        return None
    path = path.strip("/")
    if path.endswith(".git"):
        path = path[:-len(".git")]
    return path if re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", path) else None


def origin_is(url, repo):
    """Whether a remote URL is exactly github.com/<repo> (GitHub names ignore case)."""
    found = github_repo_of(url)
    return found is not None and found.lower() == repo.lower()


RELEASE_BRANCH = "main"   # GitHub's default branch is develop: new work goes there first


def fetch_release_branch(args):
    """RELEASE_BRANCH, after fetching it and the tags from origin (so the notes start at the newest
    tag and the branch check sees what GitHub has). Raises GitHubError."""
    branch = RELEASE_BRANCH
    rc, url = _run_git("remote", "get-url", "origin")
    if rc != 0 or not origin_is(url, args.repo):
        raise GitHubError(f"the git remote 'origin' is not github.com/{args.repo} ({url.strip() or 'none'})")
    rc, _ = _run_git("fetch", "-q", "--tags", "origin", f"+refs/heads/{branch}:refs/remotes/origin/{branch}")
    if rc != 0:
        raise GitHubError(f"git fetch --tags origin {branch} failed")
    return branch


def remote_problems(plan, args, gh, branch):
    """Reasons not to make the draft that GitHub (and origin/<branch>) tell. Raises GitHubError."""
    problems = []
    if not plan["head"]:
        return problems
    if gh.status(f"/repos/{args.repo}/commits/{plan['head']}") != 200:
        problems.append(f"commit {plan['head'][:12]} is not on GitHub yet: push it first")
    rc, _ = _run_git("merge-base", "--is-ancestor", plan["head"], f"refs/remotes/origin/{branch}")
    if rc == 1:
        problems.append(f"commit {plan['head'][:12]} is not on {branch}: release from {branch}")
    elif rc != 0:
        problems.append(f"could not check that commit {plan['head'][:12]} is on origin/{branch}")
    code = gh.status(f"/repos/{args.repo}/git/ref/tags/{urllib.parse.quote(plan['tag'])}")
    if code == 200:
        problems.append(f"{args.repo} already has a tag {plan['tag']}")
    elif code != 404:
        problems.append(f"could not check {args.repo} for a tag {plan['tag']} (HTTP {code})")
    for rel in every_release(gh, args.repo):
        if rel.get("tag_name") == plan["tag"]:
            kind = "a draft" if rel.get("draft") else "a release"
            problems.append(f"{args.repo} already has {kind} for {plan['tag']}: {rel.get('html_url')}")
    return problems


def every_release(gh, repo):
    """All releases of the repo, the drafts too (every page)."""
    out, page = [], 1
    while True:
        rels = gh.request("GET", f"/repos/{repo}/releases?per_page=100&page={page}") or []
        out += rels
        if len(rels) < 100:
            return out
        page += 1


def upload_and_verify(gh, release, row, out=sys.stdout):
    """Uploads one asset and checks it: size and digest from the API, then a download of the asset
    hashed here. Returns None when it matches, else what is wrong."""
    url = re.sub(r"\{[^}]*\}$", "", release["upload_url"]) + "?name=" + urllib.parse.quote(row["name"])
    with open(row["path"], "rb") as f:
        asset = gh.request("POST", url, body=f, headers={"Content-Type": "application/octet-stream",
                                                         "Content-Length": str(row["size"])})
    if asset.get("size") != row["size"]:
        return f"GitHub has {asset.get('size')} bytes, the file is {row['size']}"
    digest = asset.get("digest")
    if digest and digest != f"sha256:{row['sha256']}":
        return f"GitHub's digest is {digest}, the file's sha256 is {row['sha256']}"
    h, n = hashlib.sha256(), 0
    try:
        with gh.request("GET", asset["url"], accept="application/octet-stream", raw=True) as resp:
            for chunk in iter(lambda: resp.read(1 << 20), b""):
                h.update(chunk)
                n += len(chunk)
    except NET_ERRORS as e:
        raise gh.error(f"downloading it back: {e.__class__.__name__}: {e}") from None
    if n != row["size"] or h.hexdigest() != row["sha256"]:
        return f"downloaded back {n} bytes with sha256 {h.hexdigest()}, expected {row['size']} / {row['sha256']}"
    print(f"  {row['name']:<38} uploaded, {n} bytes, sha256 matches", file=out)
    return None


def make_draft(plan, args, gh, out=sys.stdout):
    """Creates the draft release and uploads every asset. Returns (release, [problems])."""
    release = gh.request("POST", f"/repos/{args.repo}/releases", body={  # nothing exists on GitHub before this
        "tag_name": plan["tag"], "target_commitish": plan["head"], "name": plan["title"],
        "body": plan["notes"], "draft": True, "prerelease": False, **({"make_latest": "false"} if plan["linux"] else {})})
    if not release.get("draft"):
        raise GitHubError("GitHub did not make the release a draft; stopping before any upload")
    print(f"draft release created: {release.get('html_url')}", file=out)
    bad = []
    for row in plan["assets"]:
        try:
            why = upload_and_verify(gh, release, row, out)
        except (GitHubError,) + NET_ERRORS as e:   # keep going: the draft exists now, so say what it holds
            why = gh.scrub(e if isinstance(e, GitHubError) else f"{e.__class__.__name__}: {e}")
        if why:
            bad.append(f"{row['name']}: {why}")
            print(f"  {row['name']:<38} FAILED: {why}", file=out)
    return release, bad


WINDOWS_TAG, LINUX_TAG = re.compile(r"v\d+\.\d+\.\d+"), re.compile(r"v\d+\.\d+\.\d+-linux")
LATEST_LOOKS, LATEST_WAIT = 3, 5      # how often, and the seconds in between: GitHub can take a moment to change it


def not_whole(gh, release):
    """What is wrong with the files of a draft, compared with its SHA256SUMS. (An upload can fail or be cut off.)"""
    there = {a["name"]: a for a in release.get("assets") or [] if a.get("state") == "uploaded"}
    if "SHA256SUMS" not in there:
        return ["SHA256SUMS is not there"]
    try:
        with gh.request("GET", there["SHA256SUMS"]["url"], accept="application/octet-stream", raw=True) as resp:
            lines = resp.read().decode().splitlines()
    except NET_ERRORS as e:
        raise gh.error(f"reading the draft's SHA256SUMS: {e.__class__.__name__}: {e}") from None
    sums = {name: digest for digest, _, name in (line.partition("  ") for line in lines)}
    wrong = [f"{name} is not there" for name in [*sums, *SIGNED_ASSETS] if name not in there]
    if not any(name.startswith("cinder-linux-") for name in sums):
        wrong.append("SHA256SUMS names no file for Linux")
    return wrong + [f"{name} is not the file that SHA256SUMS names" for name, a in there.items()
                    if name in sums and a.get("digest") not in (None, "sha256:" + sums[name])]


def publish_linux(tag, repo, gh, out=None, sleep=time.sleep):
    """Publishes the draft for Linux with this tag, or looks after one that is out already. GitHubError when the draft isn't
    whole, or when a release for Linux is GitHub's latest one in the end or could become it."""
    say = lambda s: print(s, file=out or sys.stdout)  # noqa: E731
    path = f"/repos/{repo}/releases"
    latest = lambda: (gh.request("GET", f"{path}/latest") or {}).get("tag_name")  # noqa: E731
    releases = every_release(gh, repo)
    mine = [r for r in releases if r.get("tag_name") == tag]
    if len(mine) != 1:
        raise GitHubError(f"{repo} has {len(mine) or 'no'} releases with the tag {tag}, and it has to be one. Nothing was published")
    windows = {r["tag_name"]: r for r in releases
               if WINDOWS_TAG.fullmatch(r.get("tag_name") or "") and not r.get("draft") and not r.get("prerelease")}
    if not windows:
        raise GitHubError(f"{repo} has no release for Windows, so this one would become the latest. Nothing was published")
    before = latest()
    stays = before if before in windows else max(windows, key=lambda t: [int(x) for x in t[1:].split(".")])
    if mine[0].get("draft"):
        if wrong := not_whole(gh, mine[0]):
            raise GitHubError(f"the draft for {tag} is not complete: {'; '.join(wrong)}. Nothing was published. Delete the draft and make it again")
        done = gh.request("PATCH", f"{path}/{mine[0]['id']}", body={"draft": False, "make_latest": "false"})
        if done.get("draft"):
            raise GitHubError(f"GitHub did not publish {tag}")
        say(f"{tag} is published: {done.get('html_url')}")
    else:
        say(f"{tag} was published already: {mine[0].get('html_url')}")
    # The release is out now. Whatever GitHub answers from here on, the last word has to be what is left to do.
    now, failed = None, None
    for look in range(LATEST_LOOKS + 1):        # (the last one only looks)
        if 0 < look < LATEST_LOOKS:
            sleep(LATEST_WAIT)
        now = None
        try:
            now = latest()
            if now != stays and look < LATEST_LOOKS:
                say(f"GitHub's latest release is {now}. Making it {stays} again.")
                gh.request("PATCH", f"{path}/{windows[stays]['id']}", body={"make_latest": "true"})
        except GitHubError as e:
            failed = e
            say(f"That didn't work: {e}")
    if now != stays:
        raise GitHubError(f"{tag} is published, but GitHub's latest release is {now or 'unknown'}, and it has to be {stays}: CinderInstaller.exe "
                          f'and the download links read it. Edit {stays} on GitHub now and tick "Set as the latest release". Then run '
                          f"--publish {tag} once more: it only looks" + (f" ({failed})" if failed else ""))
    say(f"GitHub's latest release is {stays}, as it has to be.")


# ---- main ------------------------------------------------------------------------------------

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter,
                                 epilog=__doc__.split("\n", 2)[2])
    ap.add_argument("--linux", action="store_true", help=f"the release for Linux, for {dl_page.LINUX_BASE} (default: the one for "
                                                         f"Windows and macOS, for {dl_page.BASE})")
    ap.add_argument("--dist", help="folder from `make_manifest.py --collect`")
    ap.add_argument("--asset", action="append", metavar="PATH[=NAME]", help="a prebuilt file to add (repeatable)")
    ap.add_argument("--out", help="new or empty folder for everything this writes (default: a new temp folder)")
    ap.add_argument("--compat", default=os.path.join(REPO, "install", "compat.json"), help="default: install/compat.json")
    ap.add_argument("--version", help="Cinder version (default: tools/version.py)")
    ap.add_argument("--build", help="full build id (default: tools/version.py --full)")
    ap.add_argument("--min-updater", metavar="X.Y.Z",
                    help="installed launchers older than this only report the release (docs/updater.md)")
    ap.add_argument("--older", metavar="DIR", help="a copy of the tree that is online now at the same address: the download page lists its "
                                                   "versions, and a dry run says whether this release can take its place")
    ap.add_argument("--check-runtime-only", action="store_true", help="require a Windows x64 runtime-only update from the previous release")
    ap.add_argument("--urgent", action="store_true", help="label this update as urgent without changing update settings")
    ap.add_argument("--notes", metavar="FILE",
                    help="the release's text (plain, UTF-8) for the update notice and the release page. Default: the commit titles")
    ap.add_argument("--released", metavar="YYYY-MM-DDTHH:MM:SSZ",
                    help="the time in the manifest (UTC, default: now); the same one again gives the same files")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="print the plan, no network except with --maps ADDRESS (the default)")
    mode.add_argument("--draft", action="store_true", help="create a DRAFT GitHub release and upload the assets")
    ap.add_argument("--signed", metavar="DIR", help="for --draft: the /dl folder that was tested and signed")
    ap.add_argument("--tested", metavar="CODE", help="for --draft: that folder's code (install/sign_release.py look)")
    ap.add_argument("--dl-out", metavar="DIR", help="also lay out the /dl tree in DIR (new or empty), ready to rsync")
    ap.add_argument("--allow-missing", action="store_true", help="--draft even when some assets are missing")
    ap.add_argument("--drop", metavar="SYSTEM", action="append", choices=make_manifest.OS_ARCHES,
                    help="--draft even when this system can be installed now and not from this release (such as windows-x86_64)")
    ap.add_argument("--maps", metavar="WHERE", help="for a dry run: look at the patch maps in this folder or at this address "
                                                    f"(read from there). A draft always looks at {mapbehind.mapapply.DEFAULT_MAP_BASE}")
    ap.add_argument("--new-maps", action="append", metavar="DIR", help="maps made again from this commit (repeatable)")
    ap.add_argument("--allow-ptb-behind", action="store_true", help="--draft even when a PTB patch map is behind")
    ap.add_argument("--publish", metavar="TAG", help="publish the draft for Linux with this tag (v1.1.0-linux), and nothing else. "
                                                     "GitHub's latest release stays the one for Windows")
    ap.add_argument("--repo", default=GITHUB_REPO, help=f"default: {GITHUB_REPO}")
    args = ap.parse_args(argv)
    if args.check_runtime_only and (args.linux or args.publish or not (args.draft or args.older)):
        ap.error("--check-runtime-only needs a Windows dry run with --older or a Windows draft")
    for stream in (sys.stdout, sys.stderr):   # commit titles may hold characters a Windows console code page lacks
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    if args.released is not None and not RELEASED_RE.fullmatch(args.released):
        ap.error("--released must be a UTC time like 2026-01-31T12:00:00Z")   # (`python -c` on Windows adds a \r)
    if args.version and not make_manifest.VERSION_RE.fullmatch(args.version):
        ap.error("--version must be X.Y.Z")
    if args.older and not os.path.isdir(args.older):      # before anything is written
        ap.error(f"--older {args.older}: there is no such folder. The first release at an address has none to copy: leave it out")
    if args.publish is not None and not LINUX_TAG.fullmatch(args.publish):
        ap.error("--publish is for a release for Linux (v1.1.0-linux). The one for Windows is published on GitHub")
    if args.publish and (args.draft or args.dist or args.asset):
        ap.error("--publish makes nothing: it can't go with --draft, --dist or --asset")

    if args.draft and args.maps is not None:
        ap.error("--maps is for a dry run: a draft always looks at the maps users get, "
                 f"{mapbehind.mapapply.DEFAULT_MAP_BASE}")

    try:
        args.notes_text = read_notes(args.notes) if args.notes is not None else None
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2

    gh = branch = None
    if args.draft or args.publish:
        token = os.environ.get("GITHUB_TOKEN", "").strip()
        if not token:
            print(f"error: --{'publish' if args.publish else 'draft'} needs a token in GITHUB_TOKEN", file=sys.stderr)
            return 2
        if not re.fullmatch(r"[A-Za-z0-9_]+", token):   # GitHub tokens are; anything else could end up in an error
            print("error: GITHUB_TOKEN is not a GitHub token (only letters, digits and _); not using it",
                  file=sys.stderr)
            return 2
    if args.publish:
        try:
            publish_linux(args.publish, args.repo, GitHub(args.repo, token))
        except GitHubError as e:
            print(f"error: {e}", file=sys.stderr)
            return 1
        return 0
    if args.draft:
        early = override_problems(args)
        if early:
            print("not making the draft:", file=sys.stderr)
            for x in early:
                print(f"  {x}", file=sys.stderr)
            return 1
        if not (args.signed and args.tested):
            print("error: --draft needs --signed DIR and --tested CODE: a release goes out signed", file=sys.stderr)
            return 2
        try:
            use_signed_options(args)
        except SIGNED_ERRORS as e:
            print(f"error: {args.signed}: {e}", file=sys.stderr)
            return 1
        gh = GitHub(args.repo, token)
        try:
            branch = fetch_release_branch(args)   # also fetches the tags, before the notes are written
        except GitHubError as e:
            print(f"error: {e}", file=sys.stderr)
            return 1
    try:
        plan = build(args)
    except ValueError as e:   # make_manifest's checks
        print(f"error: {e}", file=sys.stderr)
        return 2
    if args.dl_out:
        copy_dl(plan, args.dl_out)
    print_plan(plan, args)
    online = online_problems(plan, args, plan["base"] if args.draft else args.older) if args.draft or args.older else []
    if not args.draft:
        print("\nIn the place of the release that is online:" + ("" if online else " nothing stops a draft." if args.older
                                                                 else " not looked at (--older does, a draft always does)."))
        for x in online:
            print(f"  STOPS A DRAFT  {x}")
    maps = []
    if args.draft or args.maps:
        maps = map_report(plan, args)
        print()
        print_maps(maps, args)
    elif args.new_maps:
        print("\nPatch maps: not looked at. --new-maps also needs --maps in a dry run.")
    else:
        print("\nPatch maps: not looked at (--maps does, a draft always does).")
    if not args.draft:
        return 2 if args.check_runtime_only and online else 0

    try:
        add_signed(plan, args.signed, args.tested)
    except SIGNED_ERRORS as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    try:
        problems = local_problems(plan, args) + online + map_problems(maps, args) + remote_problems(plan, args, gh, branch)
        if problems:
            print("not making the draft:", file=sys.stderr)
            for x in problems:
                print(f"  {x}", file=sys.stderr)
            return 1
        release, bad = make_draft(plan, args, gh)
    except GitHubError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    except NET_ERRORS as e:   # make_draft reports per asset; this is the release creation itself
        print(f"error: {gh.scrub(f'{e.__class__.__name__}: {e}')}", file=sys.stderr)
        return 1
    if bad:
        print(f"\nThe draft {release.get('html_url')} has assets that do not match; fix or delete it on GitHub "
              "before publishing:", file=sys.stderr)
        for x in bad:
            print(f"  {x}", file=sys.stderr)
        return 1
    print(f"\nDraft ready: {release.get('html_url')}")
    if args.linux:      # CinderInstaller.exe and the links to it read GitHub's latest release: that stays the one for Windows
        print("Check it, then publish it (that creates the tag) with this, not with the button on GitHub. It must not become "
              f"GitHub's latest release:\n  python tools/release.py --publish {plan['tag']}"
              + (f" --repo {args.repo}" if args.repo != GITHUB_REPO else ""))
    else:
        print("Check it, then publish it by hand on GitHub (that creates the tag).")
    return 0


if __name__ == "__main__":
    sys.exit(main())

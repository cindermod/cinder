#!/usr/bin/env python3
"""Prepares a Cinder release: the GitHub release assets, their SHA256SUMS, release notes and the
/dl tree the one-line installers read. Publishes nothing by itself.

    python tools/release.py --dist DIST [--asset PATH[=NAME] ...] [--out OUT] [--dl-out DIR]
    python tools/release.py --dist DIST --draft             # also: a DRAFT GitHub release

DIST is what `python install/make_manifest.py --collect DIST` gathered on a build machine; --asset
adds a prebuilt file from another machine (PATH=NAME renames it, e.g.
`--asset CinderInstaller.zip=CinderInstaller-macos-arm64.zip`). Only the names in docs/install.md's
"What each system gets today" table are accepted.

OUT (default: a new temp folder) gets:

    OUT/dl/        install/make_manifest.py's release folder: install.sh, install.ps1,
                   manifest.json, manifest.txt, SHA256SUMS, <version>/<asset>. This is what
                   https://cinder.inimi.dev/dl serves.
    OUT/assets/    the GitHub release assets (the same bytes as dl/<version>/) and SHA256SUMS
    OUT/notes.md   release notes from the commit titles since the previous v* tag

--dry-run (the default) prints the plan and touches no network. --dl-out DIR copies OUT/dl to DIR
(new or empty), ready for rsync; it does not rsync. --draft creates a DRAFT release on GitHub
(token from GITHUB_TOKEN, never printed), uploads the assets and downloads each one back to check
its size and SHA-256. Publishing the draft is done by hand on GitHub. Tag: v<version>, version
from tools/version.py.

Standard library only.
"""
import argparse, datetime, hashlib, json, os, re, shutil, subprocess, sys, tarfile, tempfile
import urllib.error, urllib.parse, urllib.request, zipfile, plistlib

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "install"))
sys.path.insert(0, HERE)
import make_manifest  # noqa: E402
import version as cinder_version  # noqa: E402

DOCS = os.path.join(REPO, "docs", "install.md")
DOCS_TABLE = "## What each system gets today"
GITHUB_REPO = "InimicalPart/cinder"
API = "https://api.github.com"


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
        if name not in names:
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

def embedded_version(path, name):
    """The Cinder version an asset says it is, where it says so (None when it does not)."""
    try:
        if name.startswith("cinder-linux-"):
            with tarfile.open(path, "r:gz") as t:
                m = t.getmember("VERSION")
                return t.extractfile(m).read().decode().strip()
        if name.startswith("CinderInstaller-macos-"):
            with zipfile.ZipFile(path) as z:
                plists = sorted((n for n in z.namelist() if n.endswith(".app/Contents/Info.plist")), key=len)
                if plists:
                    return str(plistlib.loads(z.read(plists[0])).get("CFBundleShortVersionString", "")) or None
    except (KeyError, OSError, tarfile.TarError, zipfile.BadZipFile, plistlib.InvalidFileException) as e:
        return f"unreadable ({e.__class__.__name__})"
    return None


def version_warnings(found, version):
    out = []
    for name, path in sorted(found.items()):
        v = embedded_version(path, name)
        if v is not None and v.split("+")[0] != version:
            out.append(f"{name} says it is Cinder {v}, the release is {version}")
    return out


# ---- release notes --------------------------------------------------------------------------

TITLE_RE = re.compile(r"^(?P<type>[a-z]+)(?:\((?P<scope>[^()]*)\))?(?P<bang>!)?: (?P<subject>.+)$")
GROUPS = [("breaking", "Changes that need attention"), ("feat", "New"), ("plugin", "Plugins"), ("fix", "Fixed")]


def _git(*args):
    return subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True, check=True).stdout


def previous_tag(head="HEAD"):
    """The newest v<version> tag reachable from head, or None."""
    r = subprocess.run(["git", "-C", REPO, "describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", head],
                       capture_output=True, text=True)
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


def release_notes(version, messages, prev, names, base_url="https://cinder.inimi.dev/dl"):
    groups, other = group_commits(messages)
    lines = [f"Cinder {version}.", ""]
    lines.append(f"Changes since {prev}." if prev else "The first Cinder release; the changes below are everything so far.")
    for key, heading in GROUPS:
        if groups[key]:
            lines += ["", f"### {heading}", ""]
            lines += [f"- {x}" for x in groups[key]]
    if other:
        lines += ["", f"Also {other} other change{'s' if other != 1 else ''} (docs, tests, build and tidying)."]
    lines += ["", "### Install", "",
              "```", f"curl -fsSL {base_url}/install.sh | sh      # Linux (x86-64), macOS (Apple silicon)",
              f"irm {base_url}/install.ps1 | iex          # Windows (x64)", "```", "",
              "Or download a file below: " + ", ".join(f"`{n}`" for n in names) + ".",
              "The files are not signed. Check them against `SHA256SUMS`."]
    return "\n".join(lines) + "\n"


# ---- the local part: out folder, assets, sums, notes, /dl tree -------------------------------

def build(args):
    names = asset_names()
    if args.version:
        version, build_id = args.version, args.build or args.version
    else:
        version = cinder_version.version()   # one history walk (tens of seconds on Windows)
        h = cinder_version.build_hash()
        build_id = f"{version}+{h}" if h else version
    tag = f"v{version}"
    found = gather(args.dist, args.asset, names)
    if not found:
        raise SystemExit("no assets: give --dist DIST (from make_manifest.py --collect) and/or --asset PATH")
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix=f"cinder-release-{version}-"))
    if os.path.isdir(out) and os.listdir(out):
        raise SystemExit(f"{out} is not empty; give an empty or new folder")
    stage, dl, assets = (os.path.join(out, d) for d in ("stage", "dl", "assets"))
    os.makedirs(stage)
    for name, path in found.items():
        shutil.copy2(path, os.path.join(stage, name))
    manifest = make_manifest.make(stage, dl, args.compat, version=version, build=build_id, now=args.released)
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
    with open(os.path.join(assets, "SHA256SUMS"), "w", encoding="utf-8", newline="\n") as f:
        f.write("".join(f"{r['sha256']}  {r['name']}\n" for r in rows))
    sums = os.path.join(assets, "SHA256SUMS")
    rows.append({"name": "SHA256SUMS", "path": sums, "size": os.path.getsize(sums), "sha256": sha256_file(sums)})

    try:
        head = _git("rev-parse", "HEAD").strip()
        prev = previous_tag()
        since = prev or cinder_version.BASE_COMMIT
        messages = commit_messages(since)
    except (OSError, subprocess.CalledProcessError):
        head, prev, since, messages = None, None, None, []
    notes = release_notes(version, messages, prev, [r["name"] for r in rows])
    with open(os.path.join(out, "notes.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(notes)
    return {
        "version": version, "build": build_id, "tag": tag, "head": head, "prev": prev, "since": since,
        "commits": len(messages), "names": names, "assets": rows, "missing": [n for n in names if n not in found],
        "warnings": version_warnings(found, version), "out": out, "dl": dl, "notes": notes,
        "manifest_missing": manifest["missing"], "dirty": build_id.endswith("-dirty"),
    }


def copy_dl(plan, dest):
    dest = os.path.abspath(dest)
    if os.path.isdir(dest) and os.listdir(dest):
        raise SystemExit(f"--dl-out {dest} is not empty; give an empty or new folder")
    shutil.copytree(plan["dl"], dest, dirs_exist_ok=True)
    return dest


def print_plan(plan, args, out=sys.stdout):
    p = lambda s="": print(s, file=out)  # noqa: E731
    p(f"Cinder {plan['version']} (build {plan['build']}), tag {plan['tag']}")
    p(f"  commit      {plan['head'] or 'unknown'}")
    p(f"  notes from  {plan['prev'] or 'no earlier v* tag: everything since ' + str(plan['since'])} ({plan['commits']} commits)")
    p(f"  out         {plan['out']}")
    p()
    p("GitHub release assets (names from docs/install.md):")
    for r in plan["assets"][:-1]:
        p(f"  {r['name']:<38} {r['size']:>10} bytes  sha256 {r['sha256']}")
    for n in plan["missing"]:
        p(f"  {n:<38} MISSING (not in --dist / --asset)")
    r = plan["assets"][-1]
    p(f"  {r['name']:<38} {r['size']:>10} bytes  sha256 {r['sha256']}  (sums of the files above)")
    p()
    p(f"/dl tree (install.sh / install.ps1 read it): {plan['dl']}")
    p("  install.sh, install.ps1, manifest.json, manifest.txt, SHA256SUMS, "
      f"{plan['version']}/ ({len(plan['assets']) - 1} files)")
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
    p(f"Release notes ({os.path.join(plan['out'], 'notes.md')}):")
    for line in plan["notes"].splitlines():
        p("  | " + line)
    p()
    if args.draft:
        p(f"--draft: creating a DRAFT release {plan['tag']} on {args.repo}")
    else:
        p("Dry run: nothing was sent anywhere. With --draft this would:")
        p(f"  1. check: clean tree, commit {(plan['head'] or '?')[:12]} pushed to {args.repo}, no release {plan['tag']} yet,")
        p("     every asset present, versions inside the assets match")
        p(f"  2. create a DRAFT release {plan['tag']} (target {(plan['head'] or '?')[:12]}, the notes above)")
        p(f"  3. upload {len(plan['assets'])} assets, then download each one back and check its size and sha256")
        p("  Publishing the draft (which creates the tag) is done by hand on GitHub.")


# ---- GitHub ----------------------------------------------------------------------------------

class GitHubError(Exception):
    pass


class GitHub:
    """A small REST client. The token goes only into the Authorization header, which is not
    passed on to redirects (asset downloads redirect to a signed storage URL)."""

    def __init__(self, repo, token, api=None):
        self.repo, self._token, self.api = repo, token, (api or API).rstrip("/")

    def request(self, method, url, body=None, headers=None, accept="application/vnd.github+json", raw=False):
        if not url.startswith("http"):
            url = self.api + url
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
            resp = urllib.request.urlopen(req, timeout=600)
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode() or "{}").get("message", "")
            except (ValueError, OSError):
                msg = ""
            raise GitHubError(f"{method} {urllib.parse.urlsplit(url).path}: HTTP {e.code} {msg}".strip()) from None
        except urllib.error.URLError as e:
            raise GitHubError(f"{method} {urllib.parse.urlsplit(url).path}: {e.reason}") from None
        if raw:
            return resp
        with resp:
            text = resp.read().decode()
        return json.loads(text) if text else None

    def status(self, url):
        try:
            self.request("GET", url)
            return 200
        except GitHubError as e:
            m = re.search(r"HTTP (\d+)", str(e))
            if m:
                return int(m.group(1))
            raise


def draft_problems(plan, args, gh):
    """Reasons not to make the draft (empty: go ahead)."""
    problems = []
    if plan["dirty"] or _tracked_changes():
        problems.append("the tree has uncommitted changes (the version and tag would not match a commit)")
    if plan["missing"] and not args.allow_missing:
        problems.append(f"missing assets: {', '.join(plan['missing'])} (or --allow-missing)")
    problems += plan["warnings"]
    if not plan["head"]:
        problems.append("no git commit to tag")
        return problems
    if gh.status(f"/repos/{args.repo}/commits/{plan['head']}") != 200:
        problems.append(f"commit {plan['head'][:12]} is not on GitHub yet: push it first")
    for rel in gh.request("GET", f"/repos/{args.repo}/releases?per_page=100") or []:
        if rel.get("tag_name") == plan["tag"]:
            kind = "a draft" if rel.get("draft") else "a release"
            problems.append(f"{args.repo} already has {kind} for {plan['tag']}: {rel.get('html_url')}")
    return problems


def _tracked_changes():
    try:
        return subprocess.run(["git", "-C", REPO, "diff", "--quiet", "HEAD"], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL).returncode != 0
    except OSError:
        return False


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
    with gh.request("GET", asset["url"], accept="application/octet-stream", raw=True) as resp:
        for chunk in iter(lambda: resp.read(1 << 20), b""):
            h.update(chunk)
            n += len(chunk)
    if n != row["size"] or h.hexdigest() != row["sha256"]:
        return f"downloaded back {n} bytes with sha256 {h.hexdigest()}, expected {row['size']} / {row['sha256']}"
    print(f"  {row['name']:<38} uploaded, {n} bytes, sha256 matches", file=out)
    return None


def make_draft(plan, args, gh, out=sys.stdout):
    """Creates the draft release and uploads every asset. Returns (release, [problems])."""
    release = gh.request("POST", f"/repos/{args.repo}/releases", body={
        "tag_name": plan["tag"], "target_commitish": plan["head"], "name": f"Cinder {plan['version']}",
        "body": plan["notes"], "draft": True, "prerelease": False})
    if not release.get("draft"):
        raise GitHubError("GitHub did not make the release a draft; stopping before any upload")
    print(f"draft release created: {release.get('html_url')}", file=out)
    bad = []
    for row in plan["assets"]:
        try:
            why = upload_and_verify(gh, release, row, out)
        except GitHubError as e:   # keep going: the draft exists now, so say what it holds
            why = str(e)
        if why:
            bad.append(f"{row['name']}: {why}")
            print(f"  {row['name']:<38} FAILED: {why}", file=out)
    return release, bad


# ---- main ------------------------------------------------------------------------------------

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter,
                                 epilog=__doc__.split("\n", 2)[2])
    ap.add_argument("--dist", help="folder from `make_manifest.py --collect`")
    ap.add_argument("--asset", action="append", metavar="PATH[=NAME]", help="a prebuilt file to add (repeatable)")
    ap.add_argument("--out", help="new or empty folder for everything this writes (default: a new temp folder)")
    ap.add_argument("--compat", default=os.path.join(REPO, "install", "compat.json"), help="default: install/compat.json")
    ap.add_argument("--version", help="Cinder version (default: tools/version.py)")
    ap.add_argument("--build", help="full build id (default: tools/version.py --full)")
    ap.add_argument("--released", help=argparse.SUPPRESS)   # fixed manifest time, for tests
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="print the plan, no network (the default)")
    mode.add_argument("--draft", action="store_true", help="create a DRAFT GitHub release and upload the assets")
    ap.add_argument("--dl-out", metavar="DIR", help="also lay out the /dl tree in DIR (new or empty), ready to rsync")
    ap.add_argument("--allow-missing", action="store_true", help="--draft even when some assets are missing")
    ap.add_argument("--repo", default=GITHUB_REPO, help=f"default: {GITHUB_REPO}")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):   # commit titles may hold characters a Windows console code page lacks
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    if args.version and not make_manifest.VERSION_RE.fullmatch(args.version):
        ap.error("--version must be X.Y.Z")

    try:
        plan = build(args)
    except ValueError as e:   # make_manifest's checks
        print(f"error: {e}", file=sys.stderr)
        return 2
    if args.dl_out:
        copy_dl(plan, args.dl_out)
    print_plan(plan, args)
    if not args.draft:
        return 0

    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if not token:
        print("error: --draft needs a token in GITHUB_TOKEN", file=sys.stderr)
        return 2
    gh = GitHub(args.repo, token)
    try:
        problems = draft_problems(plan, args, gh)
        if problems:
            print("not making the draft:", file=sys.stderr)
            for x in problems:
                print(f"  {x}", file=sys.stderr)
            return 1
        release, bad = make_draft(plan, args, gh)
    except GitHubError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    if bad:
        print(f"\nThe draft {release.get('html_url')} has assets that do not match; fix or delete it on GitHub "
              "before publishing:", file=sys.stderr)
        for x in bad:
            print(f"  {x}", file=sys.stderr)
        return 1
    print(f"\nDraft ready: {release.get('html_url')}")
    print("Check it, then publish it by hand on GitHub (that creates the tag).")
    return 0


if __name__ == "__main__":
    sys.exit(main())

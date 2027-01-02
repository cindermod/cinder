#!/usr/bin/env python3
"""Cinder's version, worked out from the commit titles (Conventional Commits, see CONTRIBUTING.md).

Nobody edits a version number by hand. Starting from BASE_VERSION at BASE_COMMIT, every commit
on main's first-parent line is one step: a direct commit counts on its own, a merge counts as
everything its branch brought in. Each step bumps by its biggest change:

    major  a "!" before the colon (feat!: ..., fix(core)!: ...) or a BREAKING CHANGE: footer
    minor  feat
    patch  fix, perf, revert, plugin (and plugins, its older spelling)
    none   docs, style, refactor, test, build, ci, chore, merges, anything else

A "Release-As: X.Y.Z" footer sets the version outright (e.g. for 1.0.0). A merge can bring in several: its own one counts,
else the newest of them, and that only when the line it goes into has no newer one already.

    python tools/version.py            0.3.1
    python tools/version.py --full     0.3.1+1a2b3c4 (with -dirty for uncommitted changes)
    python tools/version.py --explain  each step and what it bumped
    python tools/version.py --release  the number too, but exit code 1 when a release can't have it (after git fetch --tags)
                                       --release --linux: when a release for Linux can't

A tree without git history (a `git archive` copy) can't work it out: set CINDER_VERSION to the
version (and CINDER_BUILD_HASH to the commit) before building there.
"""
import os
import re
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# The commit that introduced the title convention; history before it is not counted.
BASE_COMMIT = "2351239"
BASE_VERSION = (0, 1, 0)

_TITLE = re.compile(r"^([a-z]+)(?:\([^()]*\))?(!)?: ")
_RELEASE_AS = re.compile(r"^Release-As:\s*v?(\d+)\.(\d+)\.(\d+)\s*$", re.M)
_BREAKING = re.compile(r"^BREAKING[ -]CHANGE:", re.M)
NONE, PATCH, MINOR, MAJOR = 0, 1, 2, 3
_NAMES = {NONE: "none", PATCH: "patch", MINOR: "minor", MAJOR: "major"}


def bump_of(message):
    """How much one commit message bumps the version."""
    title, _, body = message.partition("\n")
    if title.startswith('Revert "'):
        return PATCH
    m = _TITLE.match(title)
    if not m:
        return NONE
    if m.group(2) or _BREAKING.search(body):
        return MAJOR
    kind = m.group(1)
    if kind == "feat":
        return MINOR
    if kind in ("fix", "perf", "revert", "plugin", "plugins"):
        return PATCH
    return NONE


def apply(version, bump):
    major, minor, patch = version
    if bump == MAJOR:
        return (major + 1, 0, 0)
    if bump == MINOR:
        return (major, minor + 1, 0)
    if bump == PATCH:
        return (major, minor, patch + 1)
    return version


def _git(*args):
    return subprocess.run(["git", "-C", REPO, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", check=True).stdout


def _messages(*revs):
    """[(when it was committed, message)], the newest first."""
    out = _git("log", "--date-order", "--format=%ct %B%x00", *revs)
    return [(int(when), m.strip()) for when, _, m in (c.strip().partition(" ") for c in out.split("\0")) if when]


def steps(head="HEAD"):
    """[(sha, title, bump, release_as)] for each first-parent commit after BASE_COMMIT."""
    out = _git("rev-list", "--first-parent", "--reverse", "--parents", f"{BASE_COMMIT}..{head}")
    result, newest = [], 0     # (when the last Release-As that counted was committed)
    for line in out.split("\n"):
        if not line.strip():
            continue
        sha, *parents = line.split()
        when, own = _messages("-1", sha)[0]
        messages = _messages(f"{parents[0]}..{parents[1]}") if len(parents) > 1 else [(when, own)]
        bump = max((bump_of(m) for _, m in messages), default=NONE)
        set_by = next(((t, r) for t, m in [(when, own), *messages] if (r := _RELEASE_AS.search(m))), None)
        release = None
        if set_by and (set_by[0] >= newest or _RELEASE_AS.search(own)):
            newest, release = set_by[0], tuple(int(x) for x in set_by[1].groups())
        result.append((sha, own.split("\n")[0], bump, release))
    return result


def compute(head="HEAD"):
    version = BASE_VERSION
    for _, _, bump, release in steps(head):
        version = release if release else apply(version, bump)
    return "%d.%d.%d" % version


def released(linux=False):
    """The numbers that are out: the v* tags this checkout knows (for Linux v*-linux), the highest last."""
    tags = [re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)" + ("-linux" if linux else ""), t) for t in _git("tag", "--list", "v*").split()]
    return sorted(tuple(int(x) for x in t.groups()) for t in tags if t)


def release_problem(linux=False):
    """Why the number of this commit can't go out, "" when it can. An installed Cinder takes only a higher one."""
    try:
        out, now = released(linux), tuple(int(x) for x in version().split("."))
    except (OSError, subprocess.CalledProcessError) as e:
        return f"could not ask git which numbers are out ({e})"
    if not out and linux and released():        # the first one for Linux
        return ""
    if not out:
        return "no v* tag is here, so nobody can tell which numbers are out: run git fetch --tags first"
    if now > out[-1]:
        return ""
    return ("%d.%d.%d is out already" % out[-1] + ", and this would be %d.%d.%d" % now
            + ". Build nothing from here: set a higher number first (docs/maintaining.md, \"Setting the version\")")


def build_hash():
    h = os.environ.get("CINDER_BUILD_HASH", "").strip()
    if h:
        return h
    try:
        h = _git("rev-parse", "--short", "HEAD").strip()
        if subprocess.run(["git", "-C", REPO, "diff", "--quiet", "HEAD"]).returncode:
            h += "-dirty"
        return h
    except (OSError, subprocess.CalledProcessError):
        return ""


def version():
    """X.Y.Z: CINDER_VERSION if set, else worked out from git, else 0.0.0."""
    v = os.environ.get("CINDER_VERSION", "").strip()
    if v:
        return v
    try:
        return compute()
    except (OSError, subprocess.CalledProcessError):
        return "0.0.0"


def full():
    """X.Y.Z+hash (just X.Y.Z when the commit is unknown)."""
    h = build_hash()
    return f"{version()}+{h}" if h else version()


def main(argv):
    if "--explain" in argv:
        v = BASE_VERSION
        print(f"{'%d.%d.%d' % v}  {BASE_COMMIT}  (base)")
        for sha, title, bump, release in steps():
            v = release if release else apply(v, bump)
            why = f"Release-As {'%d.%d.%d' % release}" if release else _NAMES[bump]
            print(f"{'%d.%d.%d' % v}  {sha[:7]}  {why:<7} {title}")
        return 0
    print(full() if "--full" in argv else version())
    if "--release" in argv:
        why = release_problem("--linux" in argv)
        if why:
            print(why, file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

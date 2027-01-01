#!/usr/bin/env python3
"""Picks and runs the tests that a change can affect. GitHub's checks use it, and it works the same on your computer.

    python tools/checks.py plan [--base origin/develop]        which GitHub jobs are needed (no tests run)
    python tools/checks.py pick [--base origin/develop]        which tests, why, and what is left out
    python tools/checks.py run  [--base origin/develop]        the same, and runs those that this system can run
    python tools/checks.py run  --all                          every test that this system can run (the nightly run)
    python tools/checks.py pick --files runtime/js/@api/Http.js tools/version.py      as if these had changed
    options: --only js,py,sh,native,ps1   --at-once 3 (sh and Python tests side by side)   --json FILE   --list (names every test that is left out)

A test counts as affected when the changed file is one it reaches: it imports it, includes it or names it, or something it
imports does. When that can't be told, more is picked:
- a file that all tests stand on (ALL) picks everything, and so does a deletion outside the known independent paths;
- a changed file that no test reaches picks every test of its part (PARTS), and everything when it has no part;
- a test that goes through folders by itself runs with any change to a part of the repository that it lies in or names.

A test that can't run here is "not run" with the reason, never "passed". Two things are red as well: a Python file in which
every test was skipped (SYSTEM says which files are only for one system), and a picked test that no job of
.github/workflows/checks.yml runs (JOBS), unless ELSEWHERE or NIGHTLY says where it runs instead. On a computer that isn't one of GitHub's
runners, tests that install, uninstall or stop programs are not run at all (ONLY_THERE). Standard library only.
"""
import argparse
import collections
import concurrent.futures
import functools
import io
import json
import os
import platform
import re
import subprocess
import sys
import tempfile
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KINDS = ("js", "py", "sh", "native", "ps1", "cargo", "website")
# No application or site inputs. Keep the title, commit and privacy checks even when only these change.
METADATA = re.compile(r"\.github/(ISSUE_TEMPLATE/[^/]+\.ya?ml|dependabot\.yml|pull_request_template\.md|workflows/discord-(events|push)\.yml)")
SITE_WORKFLOW = ".github/workflows/website.yml"
ALL = re.compile(r"""^\.github/|conftest\.py$|pytest\.ini$|\.gitmodules$|runtime/third_party/|tools/(checks|testguard)\.
    |runtime/test/(harness|quickjs_env|test_folder|run_all|keep_in_folder)\.|runtime/tools/(package(-lock)?\.json|core_facts|plugin_syntax)
    |[^/]*/requirements[^/]*\.txt$|(^|/)keep_in_folder\.py$|(^|/)only_vm\.""", re.X)
# part of the repository: the kinds of tests that stand in for a file there which no test reaches
PARTS = (("runtime/js/", "js"), ("runtime/plugins/", "js sh native"), ("runtime/tools/", "js py"), ("runtime/", "js sh native"), ("scanner/", "cargo py"),
         ("website/", "website"), ("launcher/", "py"), ("patcher/", "py"), ("tools/", "py js"), ("install/", "py ps1 sh"), ("installer/", "native py"), ("sandbox/", ""))
# Only text for people: nothing runs it. Tests that read one (docs/install.md, PROGRESS.md) are found by its name.
PROSE = re.compile(r"\.(md|png|svg|txt|gif|ico)$|(^|/)(LICENSE|\.gitignore|\.gitattributes)$", re.I)
# The site builds its catalogue and course from Cinder. Its other inputs are data, not Python imports:
# e.g. website/test_changelog.py mentions tools/release.py in a comment without using it.
# The site's course and MCP tests also run check-plugin/linux.mjs, which reads Linux feature data.
WEBSITE = re.compile(r"""(website|runtime/plugins|runtime/js|docs/releases)/
    |runtime/tools/(check-plugin/|.*\.[cm]?js$|package(-lock)?\.json$)
    |(runtime/(build\.sh|platform/linux/os\.cpp|core/inline_icons\.cpp)|patcher/cinder_symbols\.py)$
    |(runtime/core/js\.cpp|runtime/ui/(native_page|themes)\.cpp|runtime/test/theme_cases\.json
    |AGENTS\.md|PROGRESS\.md|LICENSE|THIRD_PARTY_NOTICES\.md|docs/(writing-plugins|linux-plugins|patch-maps|install)\.md
    |install/(compat\.json|install\.sh)|patcher/linux\.py)$""", re.X)
THEMES = "runtime/test/theme_cases_test.sh"   # the C++ reader checks the website's example files too
# What the runtime is built from, and what of it only one system uses
BUILT_FROM = re.compile(r"runtime/((core|ui|js|plugins|platform|third_party|tools)/|build\.(cmd|sh)$)|tools/version\.py$")
NOT_FOR = {"windows": re.compile(r"runtime/(platform/(linux|mac)/|build\.sh$)"), "linux": re.compile(r"runtime/(platform/(win_arm64|mac)/|build\.cmd$)")}
START = "runtime/test/linux_start_test.sh"   # starts the finished Linux library: picked with anything that goes into it
# File types read by sources_in() in runtime/core/user_native.cpp, including nested headers.
NATIVE_PLUGIN_INPUT = re.compile(r"runtime/plugins/[^/]+/.+\.(cpp|cc|cxx|h|hpp|hh|hxx|inl|ipp|inc)", re.I)
# Both installers use make_fixtures.py and make_manifest.py, including the two scripts and Debian packaging.
FIXTURES = re.compile(r"install/(install\.ps1|install\.sh|compat\.json|linux-pkg/.*|tests/make_fixtures\.py|make_manifest\.py|dl_page\.py)$|tools/version\.py$")
INSTALL = {"linux": re.compile(r"install/tests/(run_sh|own_home|test_uninstall_keeps)\.sh$|patcher/[^/]+\.py$"),
           "windows": re.compile(r"install/tests/[^/]+\.ps1$|launcher/[^/]+\.py$")}
THERE = "it installs, uninstalls, deletes or stops programs: only on GitHub's own runners"
ONLY_THERE = {"patcher/tests/test_" + n + ".py" for n in "linux_desktop linux_found linux_install linux_replace linux_steps linux_discord linux_official linux_data_folder linux_launcher_starts url_handler linux_scan mapapply".split()} | \
    {"launcher/tests/test_" + n + ".py" for n in "launcher regular_discord second_start uninstall_last uninstall_app update_content updater updater_stage updater_steps way_back".split()} | \
    {"tools/test_" + n + ".py" for n in "unpack_limits mapsign allmaps release own_cinder".split()} | {"runtime/test/private_check_cli_test.mjs"}
DISCORDS = "it needs Discord's own files, which never go to GitHub"
# These run in no job of checks.yml. A new entry needs a reason that says where the test runs instead.
ELSEWHERE = {"patcher/tests/test_build_scans.py": DISCORDS, "patcher/tests/test_entry_loader_record.py": DISCORDS,
             "scanner/tests/check_golden.rs": DISCORDS + ": a step before a release (docs/maintaining.md)",
             "scanner/tests/rust_only.rs": DISCORDS + ": golden.sh compares the same symbols, in the same step",
             "install/tests/run_sh.sh": "it needs the folder from install/tests/make_fixtures.py: a step of its own in the checks",
             "runtime/test/build_settings_ui_test.cmd": "it opens a window and waits for a person",
             **{"installer/mac/tests/uninstall_" + n + ".sh": "it needs a Mac, by hand" for n in ("keeps", "names")}}
NIGHTLY = {"runtime/test/fetch_mac_test.sh": "only the nightly run has a Mac"}
# Tests that are only for one system as a whole (unix: Linux and the Mac). Any other Python file in which every test is skipped is red.
SYSTEM = {**{"launcher/tests/test_" + n + ".py": "windows" for n in "app_swap icon_after_update inherited installer_swap second_start uninstall_app uninstall_last uninstall_matching watcher_life".split()},
          **{"install/tests/test_" + n + ".py": "unix" for n in "broken_download distros found_discord no_terminal ready_message real_wget update_channel".split()},
          "install/tests/test_full_disk.py": "linux",   # needs /dev/full
          **{"install/tests/test_" + n + ".py": "linux" for n in "folded_text open_discord uninstall_rest".split()},
          "tools/test_own_cinder.py": "unix",
          **{"patcher/tests/test_" + n + ".py": "linux" for n in ("linux_data_folder linux_desktop linux_discord linux_found linux_install linux_launcher_recovery linux_launcher_starts linux_needs linux_official linux_replace "
                                                                  "linux_start_lock linux_steps sanitize_preload url_handler").split()},
          "patcher/tests/test_linux_stale_map.py": "unix",
          "runtime/test/sehlint_test.mjs": "linux"}   # clang reads the sources there as for Linux, with Linux's headers
RUNS_ON = {"windows": (("windows",), "for Windows"), "unix": (("linux", "mac"), "for Linux and the Mac"), "linux": (("linux",), "for Linux")}
# The jobs of checks.yml that run tests: (system, kinds, which of the Python tests that differ on Windows, --windows-py: "" is
# every Python test). test_checks.py compares.
JOBS = {"linux": ("linux", "js,sh", ""), "linux-python": ("linux", "py", ""), "scanner": ("linux", "cargo", ""),
        "windows-launcher": ("windows", "py", "launcher"), "windows-longest": ("windows", "py", "longest"),
        "windows-python": ("windows", "py", "rest"), "windows-native": ("windows", "native,ps1", ""),
        "website": ("linux", "website", "")}
# Minutes for a file that needs more than the others on Windows on ARM. What it waits for itself stays as short as elsewhere.
LONGER_ON_ARM = {"launcher/tests/test_uninstall_last.py": 40}
# What the checks run of the Python tests on Windows: those that name something of Windows, all of the launcher's (its updater and the way
# it puts files in place are above all for Windows), and these, whose code reads and writes files or starts servers there. The rest
# looks for bytes in memory, or is about Linux and the Mac: it counts as the same on every system, and the log names it.
WINDOWS_WORDS = re.compile(r"win32|sys\.platform|os\.name|winreg|powershell|only_vm")
WINDOWS_TOO = {"install/tests/test_make_manifest.py", "runtime/tools/test_cl_build.py", "runtime/tools/test_qjs_stamp.py"} | {"patcher/tests/test_" + n + ".py" for n in (
    "app_access_arm64 app_exe arm_discord check hosted_maps pe_arm64 progress_text runtime_dll stale_maps support_report update_failure winarm64_patch").split()}
# The Python tests there take about 25 minutes, so three jobs share them. The two longest files have one, and one of the launcher's
# runs with the others: the three then need about the same time.
LONGEST = {"launcher/tests/test_second_start.py", "launcher/tests/test_uninstall_last.py"}
WITH_THE_REST = {"launcher/tests/test_app_swap.py"}
# With --at-once, Python files run side by side. Each is a process with a home and a temporary folder of its own (testguard.py), its
# servers take any free port, and it stops only programs from its own folders. These files take longest, the longest first: they start
# before the others, or one of them would still run alone at the end. A file that isn't here runs after them: that costs time at most.
SLOWEST = [f"{folder}/test_{name}.py" for folder, name in (one.split(":") for one in (
    "patcher/tests:linux_discord install/tests:broken_download patcher/tests:linux_replace tools:checks patcher/tests:linux_steps "
    "patcher/tests:linux_sync patcher/tests:linux_check_deadline install/tests:update_channel tools:mapai patcher/tests:linux_crash "
    "launcher/tests:updater_stage patcher/tests:linux_update patcher/tests:linux_install tools:release launcher/tests:updater_steps "
    "tools:own_cinder install/tests:open_discord").split())]
# These need the computer for themselves and run one by one after the others: they check that something is over within a second or a few.
ALONE = {"patcher/tests/test_linux_maps.py", "patcher/tests/test_hosted_maps.py", "install/tests/test_real_wget.py"}
IMPORT = re.compile(r"^[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w., ]+))", re.M)
MENTION = re.compile(r"[@\w.+-]+(?:[/\\]+[@\w.+-]+)*")
WALKS = re.compile(r"readdir|os\.walk|r?glob\(|listdir|scandir")
WALKS_ALL = re.compile(r"(walk|glob|listdir|scandir|readdir(Sync)?)\((REPO|ROOT)\s*[,)]|(REPO|ROOT)\.(r?glob|iterdir)\(|ls-files")   # the whole repository
FAMILIES = {"py": (".py",), "js": (".mjs", ".js", ".cjs", ".ts", ".tsx", ".jsx"), "c": (".cpp", ".h", ".mm", ".c", ".inc"), "rs": (".rs",)}
CODE = (".py", ".mjs", ".js", ".cjs", ".ts", ".tsx", ".jsx", ".cpp", ".h", ".mm", ".c", ".inc", ".rs")


def git(*args):
    return subprocess.run(["git", "-C", REPO, "-c", "core.quotePath=false", *args], capture_output=True, text=True, encoding="utf-8",
                          errors="replace", check=True).stdout


@functools.lru_cache(None)
def files():
    """Every file of this checkout, with new ones that aren't ignored."""
    return tuple(sorted(f for f in set(git("ls-files", "-co", "--exclude-standard").splitlines()) if os.path.isfile(os.path.join(REPO, f))))


@functools.lru_cache(None)
def names():
    """({path}, {last part of the path: [paths]}, {folder: [paths directly in it or below]})"""
    by_name, by_folder = collections.defaultdict(list), collections.defaultdict(list)
    for f in files():
        by_name[os.path.basename(f)].append(f)
        at = os.path.dirname(f)
        while at:
            by_folder[at].append(f)
            at = os.path.dirname(at)
    return set(files()), by_name, by_folder


UNREAD = set()   # files that couldn't be read: a test among them counts as affected by everything


@functools.lru_cache(None)
def text(path):
    try:
        with open(os.path.join(REPO, path), encoding="utf-8", errors="replace") as f:
            return f.read(4 << 20)
    except OSError:
        UNREAD.add(path)
        return ""


def kind_of(path):
    base = os.path.basename(path)
    if re.fullmatch(r"runtime/test/\w+_test\.mjs", path):
        return "js"
    if path.startswith("website/") and re.search(r"(^test_.*\.py|\.test\.mjs|_test\.mjs)$", base):
        return "website"
    if re.fullmatch(r"test_\w+\.py", base):
        return "py"
    if path.startswith(("runtime/test/", "runtime/plugins/", "install/tests/")) and re.search(r"(_test|/run_sh|/qjs_smoke|/test_\w+)\.sh$", path):
        return "sh"
    if re.fullmatch(r"installer/mac/tests/\w+\.sh", path):
        return "sh"
    if re.fullmatch(r"(runtime|installer)/.*(_test|/qjs_smoke|messageLogger/test/build)\.cmd", path):
        return "native"
    if re.fullmatch(r"install/tests/test_\w+\.ps1", path):
        return "ps1"
    if re.fullmatch(r"scanner/tests/\w+\.rs", path):
        return "cargo"
    return None


@functools.lru_cache(None)
def tests():
    return {f: k for f in files() for k in [kind_of(f)] if k and base_ok(f)}


def base_ok(path):
    # test_https_only.ps1 is started by test_https_only.py; test_uninstall_names.ps1 by settings_test.cmd, with its folders
    return path not in ("install/tests/test_https_only.ps1", "install/tests/test_uninstall_names.ps1")


def meant(found, lines):
    """Of several files with one name, those whose folder these lines name: with installer/ on its path, a test that imports
    build doesn't mean the website's. All of them when a line names none."""
    out = set()
    for line in lines if len(found) > 1 else ():
        named = [f for f in found if re.search(r"""["'/\\]""" + re.escape(os.path.basename(os.path.dirname(f))) + r"""["'/\\]""", line)]
        if not named:
            return found
        out.update(named)
    return out or found


@functools.lru_cache(None)
def imports(path):
    """The files that a Python file imports."""
    out, body, here = set(), text(path), os.path.dirname(path)
    looks_in = " ".join(line for line in body.splitlines() if "sys.path" in line)
    for a, b in IMPORT.findall(body):
        for n in [a] if a else re.split(r"\s*,\s*", b):
            found = names()[1].get(n.split(" as ")[0].strip().split(".")[-1] + ".py", ())
            near = [f for f in found if os.path.dirname(f) == here]
            out.update(near or meant(found, [looks_in]))
    return frozenset(out)


@functools.lru_cache(None)
def reaches(path, mentions):
    """The files path stands on directly. mentions: also those it only names (for a test, and for what isn't code)."""
    known, by_name, by_folder = names()
    out, body, here = set(), text(path), os.path.dirname(path)
    if path.endswith(".py"):
        out.update(imports(path))
    lang = family(path)
    if lang == "js":        # "./sync" means sync.ts beside it
        for word in re.findall(r"""["'](\.{1,2}/[^"'\s]+)["']""", body):
            full = os.path.normpath(os.path.join(here, word)).replace(os.sep, "/")
            out.update(f for f in (full + end for end in ("", *FAMILIES["js"], "/index.ts", "/index.tsx", "/index.js")) if f in known)
    for word in set(MENTION.findall(body)):
        word = re.sub(r"[/\\]+", "/", word).strip("./") if not word.startswith("..") else re.sub(r"[/\\]+", "/", word)
        base = word.rsplit("/", 1)[-1]
        is_path = "/" in word
        if not is_path and "." not in base:
            continue
        code = base.endswith(CODE)
        hits = []
        for top in (here, "", "runtime", "runtime/js", "runtime/test"):
            full = os.path.normpath(os.path.join(top, word)).replace(os.sep, "/")
            hits += [f for f in (full, full + ".js", full + ".mjs", full + ".ts", full + ".tsx") if f in known]
            if mentions and not hits and is_path and full.count("/") >= 2 and full in by_folder:
                hits += by_folder[full]
            if hits:
                break
        if not hits and len(by_name.get(base, ())) <= 3 and (mentions or not code or re.search(r"(include|import|from|require)\b[^\n]*" + re.escape(base), body)):
            hits = by_name.get(base, [])
            if not is_path:
                hits = meant(hits, [line for line in body.splitlines() if base in line])
        # In code, a comment or a message often names a page or another source file, also behind a word like "import" or "from".
        # A page or a stylesheet counts there only as a string of its own (a path that is opened or imported). So does a source
        # file in Python and JS, or as ../name in a command; Python's imports, which have no quotes, were found above.
        if hits and not mentions and (code and lang in ("js", "py") or base.endswith((".md", ".css"))) and not word.startswith("..") and not \
                re.search(r"""["'`][^"'`\s]*""" + re.escape(base) + r"""["'`]""", body):
            continue
        # in C++ and Rust: a line with an include or the like that has its name (or its header's)
        if hits and code and not mentions and lang not in ("js", "py") and not re.search(r"(#\s*include|#import|import|from|require|mod)\b[^\n]*" + re.escape(base.split(".")[0]), body):
            continue
        out.update(hits)
    for f in list(out):                       # a header stands for the source beside it, and a plugin for all of its folder
        m = re.match(r"runtime/plugins/[^/]+", f)
        if m and mentions:
            out.update(by_folder[m.group()])
        elif f.endswith(".h") and f[:-2] + ".cpp" in known and mentions:
            out.add(f[:-2] + ".cpp")
    out.discard(path)
    return frozenset(out)


def family(path):
    """What a file can import from or include. None: it does neither (a script only names files, a list or a page nothing)."""
    end = os.path.splitext(path)[1]
    return next((k for k, ends in FAMILIES.items() if end in ends), None)


@functools.lru_cache(None)
def closure(test, *, linux_updater=False):
    """Every file a test stands on: what it names, and what those import or include, step by step. A file of another
    language counts itself, and goes no further: a JS test that reads core/js.cpp for its names doesn't run its headers.
    A page counts only for the test that names it and for one that uses the code that reads it directly. Code further away
    can import the reader for something else: release.py reads docs/install.md, and half of the tools import release.py.
    A Python test can take its helpers from another one that it imports, and stands on what that one uses too. A tool that only
    has the name of a test in a list doesn't run it."""
    # The two planners classify example paths. They do not run the files in their tables.
    # A missing file still picks every test through the deletion rule in pick().
    examples = test in ("tools/test_checks.py", "tools/test_update_levels.py")
    # This test bundles only the plugin definitions. Expanding a TypeScript import to the whole
    # plugin folder would count the switch test as coverage for its native.cpp as well.
    definitions = test == "runtime/test/native_controls_test.mjs"
    roots = imports(test) if examples else reaches(test, not definitions)
    if test in UNREAD:
        return frozenset(files())
    near = {test, *roots}
    seen, followed, todo = {test}, {test}, [(f, None) for f in roots]
    if test == "tools/test_checks.py":
        # Actual inputs beyond imports and the workflows. This test also checks the test inventory.
        seen.update(("tools/capstone_arm64.cmd", "runtime/tools/check-plugin/linux.mjs",
                     "runtime/test/run_all.mjs", "runtime/test/sehlint_test.mjs"))
    if kind_of(test) == "cargo":
        seen.update(f for f in files() if f.startswith("scanner/"))
    while todo:
        f, by = todo.pop()
        seen.add(f)
        mine = family(f)
        if f not in followed and mine and by in (None, mine) and (mine == "py" or not kind_of(f)):
            followed.add(f)
            dependencies = imports(f) if f in ("tools/checks.py", "tools/update_levels.py") else reaches(f, False)
            for g in dependencies:
                # The Linux installation carries updater.py without shortcut.py.
                # Its icons_back returns before this local import outside Windows.
                if linux_updater and f == "launcher/updater.py" and g == WIN_SHORTCUT:
                    continue
                # A Python source check reads the C++ file. It does not execute the runtime's
                # list of scripts. A script read directly by the test is still in roots.
                if mine == "c" and kind_of(test) == "py" and family(g) == "js":
                    continue
                if f != test and kind_of(g) == "py" and g not in imports(f):
                    seen.add(g)
                elif f in near or not g.endswith(".md"):
                    todo += [(g, mine)]
    return frozenset(seen)


def pr_base(base):
    """The target in GitHub's test merge. Use the same immutable checkout for the plan and the workers."""
    if os.environ.get("GITHUB_EVENT_NAME") != "pull_request" or base != os.environ.get("BASE"):
        return base
    # The event base can be the commit the branch started at. Comparing the test merge with
    # that commit would also attribute later changes on the target branch to this PR.
    if not re.fullmatch(r"refs/pull/[0-9]+/merge", os.environ.get("GITHUB_REF", "")):
        return None
    parents = git("rev-list", "--parents", "-1", "HEAD").split()
    if len(parents) != 3 or parents[0] != os.environ.get("GITHUB_SHA") or parents[2] != os.environ.get("PR_HEAD"):
        return None
    target = parents[1]
    if base != target and git("rev-list", "--max-count=1", target + ".." + base).strip():
        return None
    return target


def changed(base):
    """([changed files], [deleted or renamed ones], {modified in place}) since the branch left base, with what isn't committed yet.
    None: no reliable comparison. Run everything on a first push or if a PR checkout cannot be verified."""
    if re.fullmatch(r"[0-9a-f]{40}", base) and subprocess.run(["git", "-C", REPO, "cat-file", "-e", base + "^{commit}"], capture_output=True).returncode:
        return None
    target = pr_base(base)
    if target is None:
        return None
    start = git("merge-base", target, "HEAD").strip()
    now, gone = set(git("ls-files", "-o", "--exclude-standard").splitlines()), set()
    modified = set()
    fields = git("diff", "--no-renames", "--name-status", "-z", start).split("\0")
    for state, name in zip(fields[::2], fields[1::2]):
        (gone if state == "D" else now).add(name)
        if state == "M":
            modified.add(name)
    # website/milestones.py builds this page from both the file and the commit trailers.
    if git("log", "--no-show-signature", "--format=%(trailers:key=X-Milestone,valueonly)", start + "..HEAD").strip():
        now.add("website/milestones.json")
    return sorted(now), sorted(gone), modified


# In these Python tests a directory walk of "runtime" sees a temporary installation or native sources,
# never the JavaScript or TypeScript of a plugin, the core or its tests. A direct reference still counts.
NATIVE_OR_DATA = {f"{folder}/test_{name}.py" for folder, names in (
    ("launcher/tests", "cinder_mac doctor_mac launcher uninstall_lists updater"),
    ("patcher/tests", "arm_discord linux_check_deadline linux_crash linux_desktop linux_discord linux_found linux_install "
                      "linux_launcher_starts linux_maps linux_official linux_replace linux_stale_map linux_steps linux_update "
                      "linux_whole_files mapapply pkg_hints stale_maps symbol_decls"),
    ("tools", "mapai mapneeds own_cinder release"),
) for name in names.split()}


# These Linux fixtures inspect temporary installations or the patcher sources.
# They do not walk the Windows launcher tests. Other readers still count.
WIN_SHORTCUT = "launcher/shortcut.py"
LINUX_LAUNCHER = {f"patcher/tests/test_linux_{name}.py" for name in (
    "check_deadline", "crash", "discord", "launcher_starts", "modules", "replace",
    "start_lock", "steps", "update", "whole_files",
)}


def comes_past(test, path, modified=()):
    """Whether a test that goes through folders by itself can come past this file. Most of them only look into the folder that they
    made. One that looks into the repository's own lies in that part, or has its name in a path."""
    top, said = path.split("/")[0], text(test)
    known = "/" in path and any(p.startswith(top + "/") for p, _ in PARTS)
    # A change in place keeps the script and inventory entry. Its .cmd and .sh tests,
    # and any reader that names the source, were already selected by their dependencies.
    native_test = (path in modified and re.fullmatch(r"runtime/test/\w+_test\.cpp", path) and
                   any(script in tests() and path in closure(script) for script in (path[:-4] + ".cmd", path[:-4] + ".sh")))
    if test == "tools/test_checks.py":
        if native_test:
            return False
        # Its os.walk and git ls-files snippets exercise this heuristic. The real walk
        # checks test names, platform markers and job coverage (including unknown test kinds).
        # An existing JS test keeps its job, but the selector also checks that
        # shared runtime changes still reach it. Run that check if either link is missing.
        if path in modified and kind_of(path) == "js":
            return not {"runtime/js/cinder.js", "runtime/core/js.cpp"} <= closure(path)
        return (not known or path.startswith(("tools/", "runtime/tools/")) or bool(kind_of(path))
                or bool(re.search(r"(^|/)(test_\w+|\w+_test)\.[^/]+$", path)))
    if not known or test.startswith(top + "/") or WALKS_ALL.search(said):
        return True
    if test in LINUX_LAUNCHER and path in modified and (
            path == WIN_SHORTCUT or re.fullmatch(r"launcher/tests/test_\w+\.py", path) and path in tests()):
        return False
    # The installation fixtures and production source walks above do not inspect
    # native test bodies. Keep the one that searches the entire runtime tree.
    if native_test and test in NATIVE_OR_DATA and test != "tools/test_mapai.py":
        return False
    if test in NATIVE_OR_DATA and path.startswith(("runtime/plugins/", "runtime/js/", "runtime/test/")) and family(path) == "js":
        return False
    return re.search(r"""["'`/\\]""" + re.escape(top) + r"""["'`/\\]""", said) is not None


@functools.lru_cache(None)
def site_links():
    # website/build.py reads the title of every local link in AGENTS.md.
    return set(re.findall(r"\[[^\]]+\]\((?!https?:)([^)#]+)", text("AGENTS.md")))


def pick(now, gone, modified=()):
    """({test: why}, [notes])"""
    every, notes, out = tests(), [], {}
    # Classify both sides of renames. A site or metadata change must never hide an unrelated deletion.
    def separate(f):
        return METADATA.fullmatch(f) or f.startswith("website/") or f == SITE_WORKFLOW

    inputs = [*now, *gone]
    for f in gone:
        if not separate(f):   # what named it can't be told any more
            return dict.fromkeys(every, f"{f} is gone"), [f"everything: {f} was deleted or renamed"]
    now = [f for f in now if not separate(f)]
    for f in now:
        if ALL.search(f):
            return dict.fromkeys(every, f), [f"everything: all tests stand on {f}"]
    made_of = next((f for f in inputs if f == SITE_WORKFLOW or WEBSITE.match(f) or f in site_links()), None)
    if made_of:
        out.update((t, made_of) for t, k in every.items() if k == "website")
    example = next((f for f in inputs if f.startswith("website/docs/themes/")), None)
    if example and THEMES in every:
        out[THEMES] = example
    if not now:
        return out, notes
    # Site coverage never replaces the fallback for an application file no application test reads.
    covered = set()
    changed_files = set(now)
    for t, kind in every.items():
        if kind == "website":
            continue
        near = closure(t)
        hits = changed_files.intersection(near)
        # Ignore just the shared updater's Windows import on an edit in place.
        # Another route to the shortcut module still selects the test.
        if (WIN_SHORTCUT in hits and WIN_SHORTCUT in modified and t in LINUX_LAUNCHER and
                WIN_SHORTCUT not in closure(t, linux_updater=True)):
            hits.remove(WIN_SHORTCUT)
        covered.update(hits)
        hit = min(hits, default=None)
        if hit:
            out[t] = hit
    for f in now:
        if PROSE.search(f) or f in covered:
            continue
        part = next((k.split() for top, k in PARTS if f.startswith(top)), KINDS)
        notes.append(f"no test reaches {f}" + (f": every {', '.join(part)} test instead" if part else ""))
        for t, k in every.items():
            if k in part:
                out.setdefault(t, f)
    # user_native_test builds the bundled C++ examples it can use on each platform. A JS test
    # reaching the same plugin can skip that build. Keep both drivers in addition to the fallback.
    sample = next((f for f in now if NATIVE_PLUGIN_INPUT.fullmatch(f)), None)
    if sample:
        for t in ("runtime/test/user_native_test.cmd", "runtime/test/user_native_test.sh"):
            if t in every:
                out.setdefault(t, sample)
    built = next((f for f in now if goes_into_build(f, "linux")), None)
    if built and START in every:
        out.setdefault(START, built)
    # what puts the plugins together counts for every JS test, whether or not a test names it
    if any(f.startswith("runtime/tools/") and not PROSE.search(f) and not kind_of(f) for f in now):
        for t, k in every.items():
            if k == "js":
                out.setdefault(t, "runtime/tools")
    code = [f for f in now if not PROSE.search(f)]
    if code:
        for t, k in every.items():
            if k in ("js", "py") and WALKS.search(text(t)) and re.search(r"__file__|import\.meta\.url|REPO|ROOT|root|harness", text(t)) and \
                    any(comes_past(t, f, modified) for f in code):
                out.setdefault(t, "goes through the sources by itself")
    return out, notes


# ---- running ---------------------------------------------------------------------------------

def hosted():
    return [os.environ.get(n, "").lower() for n in ("GITHUB_ACTIONS", "RUNNER_ENVIRONMENT")] == ["true", "github-hosted"]


def vm_only():
    """The native tests that runtime/test/run_all.py runs only with --vm."""
    return set(re.findall(r'^    [TI] \+ "(\w+)":', text("runtime/test/run_all.py"), re.M))


def system():
    return "windows" if os.name == "nt" else "mac" if sys.platform == "darwin" else "linux"


def why_not(test, kind, on=None):
    """Why a test can't run, or None: on this computer, or on GitHub's runner for a system ("linux", "windows")."""
    there = bool(on) or hosted()
    on = on or system()
    windows, mac = on == "windows", on == "mac"
    if test in ELSEWHERE:
        return ELSEWHERE[test]
    if test in SYSTEM and on not in RUNS_ON[SYSTEM[test]][0]:
        return RUNS_ON[SYSTEM[test]][1]
    if kind == "native" and not there and (test.startswith("installer/") or os.path.basename(test)[:-4] in vm_only() or test.endswith("messageLogger/test/build.cmd")):
        return THERE
    if not there and (test in ONLY_THERE or test.startswith("install/tests/")):
        return THERE
    if kind in ("native", "ps1") and not windows:
        return "for Windows"
    if kind == "sh" and "_mac_" in test:
        return None if mac else "for a Mac"
    if kind == "sh" and (windows or mac):
        return "for Linux"
    if kind == "website" and windows:
        return "it runs on Linux"
    return None


def differs_on_windows(test):
    """Whether a Python test can say something else there than on Linux."""
    return test.startswith("launcher/tests/") or test in WINDOWS_TOO or SYSTEM.get(test) == "windows" or bool(WINDOWS_WORDS.search(text(test))) or test in UNREAD


def part(test):
    """Which of the three jobs for Python tests on Windows has this one."""
    return "longest" if test in LONGEST else "launcher" if test.startswith("launcher/tests/") and test not in WITH_THE_REST else "rest"


def wanted(test, only, windows_py):
    """windows_py: "" for every Python test, "all" for those that differ on Windows, or one part() of those."""
    kind = tests()[test]
    return kind in only and (not windows_py or kind != "py" or differs_on_windows(test) and windows_py in ("all", part(test)))


def the_same(picked):
    """Lines for the log: the picked Python tests that a run with --windows-py doesn't take."""
    by_folder = collections.defaultdict(list)
    for t in sorted(t for t in picked if tests()[t] == "py" and not differs_on_windows(t)):
        by_folder[os.path.dirname(t)].append(os.path.basename(t))
    count = sum(map(len, by_folder.values()))
    return [f"{count} picked Python test files are not for this run: they count as the same on every system (differs_on_windows)."] + \
        [f"  the same everywhere, {folder}: {', '.join(names)}" for folder, names in by_folder.items()] if count else []


def nobody_runs(picked):
    """The picked tests that no job of checks.yml runs."""
    return [t for t in sorted(picked) if t not in ELSEWHERE and t not in NIGHTLY and
            not any(wanted(t, only.split(","), windows_py) and not why_not(t, tests()[t], on) for on, only, windows_py in JOBS.values())]


def goes_into_build(f, on):
    """Whether a system's runtime is built from this file."""
    other = NOT_FOR.get(on)
    return bool(BUILT_FROM.match(f)) and "/test/" not in f and not PROSE.search(f) and not kind_of(f) and not (other and other.match(f))


def needs_build(picked, files, on=None):
    """Whether this system's runtime has to be built: something it is built from has changed, or a test uses what was built."""
    on = on or system()
    return any(goes_into_build(f, on) for f in files) or \
        any(tests()[t] in ("native", "sh") and not why_not(t, tests()[t], on) and re.search(r"out[/\\]((?:qjs|obj)\b|libcinder\.so)", text(t)) for t in picked)


@functools.lru_cache(None)
def fixture_modules(on):
    """Follow imports of the fixture builder, including the Python programs it starts."""
    seen, todo = set(), ["install/tests/make_fixtures.py", "install/linux-pkg/make_deb.py"]
    if on == "windows":
        todo.append("launcher/cinder.py")  # the fixture starts this program through its stub
    while todo:
        path = todo.pop()
        if path not in seen:
            seen.add(path)
            todo.extend(imports(path))
    return seen


def needs_dry_runs(picked, files, on="windows"):
    """Whether an installer or its fixtures changed. run_sh.sh needs the separate fixtures step."""
    return len(picked) == len(tests()) or (on == "linux" and "install/tests/run_sh.sh" in picked) or \
        any(INSTALL[on].match(f) or FIXTURES.match(f) or f in fixture_modules(on) for f in files)


def plan(picked, files) -> dict:
    """Job names and booleans only. A build or a dry run can be due even with no test of its kind."""
    jobs = {name: any(wanted(t, only.split(","), part) and not why_not(t, tests()[t], on) for t in picked)
            for name, (on, only, part) in JOBS.items()}
    linux = needs_build(picked, files, "linux")
    windows = needs_build(picked, files, "windows")
    install = needs_dry_runs(picked, files, "linux")
    jobs["linux"] |= linux or install
    jobs["windows-native"] |= windows
    jobs["windows-install"] = needs_dry_runs(picked, files)
    jobs["lint"] = len(picked) == len(tests()) or any(not METADATA.fullmatch(f) and not PROSE.search(f) and f != SITE_WORKFLOW for f in files)
    return {"jobs": jobs, "linux_build": linux, "windows_build": windows, "linux_install": install}


def commands(kind, picked):
    """[(what, command, folder)]. Python tests go file by file: one that hangs or crashes takes no other with it."""
    py = sys.executable
    if kind == "js":
        return [("js tests", ["node", "runtime/test/run_all.mjs", *(["-v"] if len(picked) == 1 else []), *(os.path.basename(t) for t in picked)], REPO)]
    if kind == "py":
        return [(t, [py, "-B", "-m", "pytest", "-q", "-rfEs", "--failures-at-once", "--durations=5", "--durations-min=5",
                     "-p", "no:cacheprovider", t], REPO) for t in picked]
    if kind == "sh":
        return [(t, ["sh", t], REPO) for t in picked]
    if kind == "native":
        vm = ["--vm"] if hosted() else []
        return [(t, [py, "runtime/test/run_all.py", *vm, "logger_test" if t.endswith("/build.cmd") else os.path.basename(t)[:-4]], REPO) for t in picked]
    if kind == "ps1":
        return [(t, ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", t], REPO) for t in picked]
    if kind == "cargo":
        return [("scanner tests", ["cargo", "test", "--release", "--locked", "--manifest-path", "scanner/Cargo.toml"], REPO)]
    examples = [t for t in picked if t.startswith("website/examples/")]
    return ([("website tests", ["npm", "test"], os.path.join(REPO, "website"))] if len(examples) < len(picked) else []) + \
        ([("website examples", [py, "website/check_examples.py"], REPO)] if examples else [])


def start(command, folder, seconds):
    """(exit code, what it said). None means timeout. Its output goes to a file: with a pipe, a program that it left running would keep us waiting."""
    # Windows' own PowerShell finds no Get-FileHash when it takes over the module folders of PowerShell 7, the runner's shell
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"} if command[0] == "powershell" else None
    with tempfile.TemporaryFile() as out:
        try:
            code = subprocess.run(command, cwd=folder, env=env, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, timeout=seconds).returncode
        except subprocess.TimeoutExpired:
            code = None
        except OSError as e:
            code = f"could not start: {e.strerror}"
        out.seek(0)
        return code, out.read().decode("utf-8", "replace").replace("\r\n", "\n")


def shortened(said):
    """The end, where most programs say what is wrong, and the beginning, where pytest's first failure is."""
    return said if len(said) <= 40000 else f"{said[:20000]}\n[... {len(said) - 40000} characters left out ...]\n{said[-20000:]}"


def slowest(said):
    """pytest's lines about the slowest tests of a file: at most 5, and only those that took 5 s or longer (commands)."""
    return re.findall(r"^\d+\.\d+s (?:call|setup|teardown) .*", said, flags=re.M)[-5:]


def cargo_counts(said):
    """One line for all of cargo's test programs: each one prints its own, and the last (the examples in the comments) has none."""
    counts = re.findall(r"^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored", said, flags=re.M)
    return "{} passed, {} failed, {} ignored".format(*(sum(map(int, c)) for c in zip(*counts))) if counts else ""


def plugin_counts(what, said):
    """The Windows native runner puts its single test's numbers one line above '1 green'."""
    if what not in ("runtime/test/translate_test.cmd", "runtime/test/user_native_test.cmd",
                    "runtime/test/native_plugins_test.cmd", "runtime/test/user_await_test.cmd"):
        return ""
    lines = said.strip().splitlines()
    if len(lines) < 2 or lines[-1] != "1 green":
        return ""
    name = re.escape(os.path.basename(what)[:-4])
    match = re.fullmatch(rf"green\s+{name}\s+\d+\.\d+ s\s+(\d+/\d+ (?:checks )?passed, [A-Za-z0-9., /]+)", lines[-2])
    return match[1] if match else ""


def limit(what, minutes):
    """Minutes for this command."""
    return max(minutes, LONGER_ON_ARM.get(what, 0)) if system() == "windows" and platform.machine() == "ARM64" else minutes


def run(picked, minutes, within=None, at_once=1):
    """Prints one line per command. Returns ([failed], [(not run, why)]). within: minutes for all of them together. What is
    left then counts as failed, and the list of what failed is still printed before GitHub's own limit stops the job.
    at_once: how many of the sh and the Python tests run side by side. Each keeps to files of its own. Most of an sh test's time
    is one compiler, and most of a slow Python test's is waiting. The log has the sh tests in their order, and a Python file when it is done."""
    bad, not_run = [], []
    end = [time.monotonic() + within * 60 if within else float("inf")]
    by_kind = collections.defaultdict(list)
    for t in sorted(picked):
        k = tests()[t]
        why = why_not(t, k)
        if why:
            not_run.append((t, why))
        else:
            by_kind[k].append(t)
    for kind in KINDS:
        for some, workers in turns(kind, by_kind[kind], at_once):
            with concurrent.futures.ThreadPoolExecutor(workers) as pool:
                try:
                    going = [pool.submit(run_one, kind, one, minutes, within, end) for one in commands(kind, some)]
                    for done in concurrent.futures.as_completed(going) if kind == "py" and workers > 1 else going:
                        said, wrong = done.result()
                        if said:
                            print(said, flush=True)
                        bad += wrong
                except BaseException:      # Ctrl+C: what hasn't started stays out
                    end[0] = float("-inf")
                    raise
    return bad, not_run


def turns(kind, todo, at_once):
    """[(tests, how many of them side by side)], one after another. Every test is in exactly one."""
    if kind != "py" or at_once == 1:
        return [(todo, at_once if kind == "sh" else 1)] if todo else []
    place = {t: n for n, t in enumerate(SLOWEST)}
    shared = sorted((t for t in todo if t not in ALONE), key=lambda t: place.get(t, len(place)))      # (the others keep their order)
    return [(some, n) for some, n in ((shared, at_once), ([t for t in todo if t in ALONE], 1)) if some]


def run_one(kind, one, minutes, within, end):
    """(what to print, [failed]) of one of commands(). end: [when the time for all of them is over]."""
    what, command, folder = one
    began = time.monotonic()
    if began >= end[0]:
        return "", [f"{what}: not started, the {within} minutes for all tests were over"]
    remaining = end[0] - began
    seconds = min(limit(what, minutes) * 60, remaining)
    code, said = start(command, folder, seconds)
    if code is None:
        code = f"stopped after {seconds / 60:.1f} minutes"
        # A Windows wait can time out just before the clock reaches the deadline.
        if seconds == remaining:
            end[0] = began
    # pytest's own result: a program can still say something after it, as when the tests' folder can't be deleted
    result = re.findall(r"^(?:=+ )?((?:no tests ran|\d+ \w+(?:, \d+ \w+)*) in [\d.]+s.*)", said, flags=re.M) if kind == "py" else []
    detail = cargo_counts(said) if kind == "cargo" else ""
    if kind == "native" and code == 0:
        detail = plugin_counts(what, said)
        if not detail and what in ("runtime/test/native_plugins_test.cmd", "runtime/test/user_await_test.cmd"):
            code = "missing final plugin test result"
    last = (detail or (result or said.strip().splitlines() or [""])[-1])[:120]
    skipped = kind == "py" and (code == 5 or (code == 0 and not re.search(r"\d+ passed", last)))
    state = "SKIPPED" if skipped else "ok" if code == 0 else "FAILED"
    lines, bad = [f"{state:<8}{time.monotonic() - began:6.1f} s  {what}  {last}"], []
    if kind == "py" and state == "ok":      # (else they are in what it said, below)
        lines += [f"{'':<8}{line}" for line in slowest(said)]
    if skipped:
        bad.append(f"{what}: not one test in it ran. If that is right on this system, SYSTEM in tools/checks.py has to say so")
    if skipped or code != 0:
        bad.append(what if isinstance(code, int) else f"{what}: {code}")
        lines.append(f"---- {what}: {code}\n{shortened(said)}")
    return "\n".join(lines), bad


def main(argv=None):
    ap = argparse.ArgumentParser(description="Picks and runs the tests that a change can affect.")
    ap.add_argument("do", choices=("plan", "pick", "run"))
    ap.add_argument("--base", default="origin/develop", help="the branch this change goes to")
    ap.add_argument("--files", nargs="+", help="as if these files had changed")
    ap.add_argument("--all", action="store_true", help="every test")
    ap.add_argument("--only", default=",".join(KINDS), help="only these kinds: " + ", ".join(KINDS))
    ap.add_argument("--windows-py", choices=("all", "launcher", "longest", "rest"), default="",
                    help="of the Python tests, only those that differ on Windows: all of them, the launcher's, the two longest files, or the rest")
    ap.add_argument("--json", help="write the choice to this file")
    ap.add_argument("--list", action="store_true", help="name every test that is left out")
    ap.add_argument("--minutes", type=float, default=15, help="for one command")
    ap.add_argument("--within", type=float, help="minutes for all commands together: less than the job's own limit")
    ap.add_argument("--at-once", type=int, default=1, help="how many of the sh and the Python tests run side by side")
    a = ap.parse_args(argv)
    if a.at_once < 1:
        ap.error("--at-once takes 1 or more")
    if isinstance(sys.stdout, io.TextIOWrapper):
        # A log that is watched shows each line at once. A sign that Windows' code page lacks is a "?" there: what a test
        # said must not stop the others, nor the list of what failed.
        sys.stdout.reconfigure(line_buffering=True, errors="replace")
    if a.all:
        picked, notes, now = dict.fromkeys(tests(), "--all"), ["everything, as asked"], []
    else:
        since = (sorted(f.replace(os.sep, "/") for f in a.files), [], set()) if a.files else changed(a.base)
        now, gone, modified = since or ([], [], set())
        if since:
            picked, notes = pick(now, gone, modified)
        else:
            picked, notes = dict.fromkeys(tests(), "nothing to compare with"), [f"everything: no verified comparison with {a.base}"]
        now = now + gone
    only = set(a.only.split(","))
    if only - set(KINDS):
        ap.error("--only takes " + ", ".join(KINDS))
    mine = {t: w for t, w in picked.items() if wanted(t, only, a.windows_py)}
    unread = sorted(t for t in tests() if t in UNREAD)
    if unread:
        notes.append("picked whatever changes, because these couldn't be read: " + ", ".join(unread))
    for n in notes:
        print("note:", n)
    left = [t for t in tests() if t not in picked]
    count = collections.Counter(tests()[t] for t in picked)
    print(f"{len(now)} changed files. Picked {len(picked)} of {len(tests())} test files: "
          + (", ".join(f"{count[k]} {k}" for k in KINDS if count[k]) or "none") + f". Left out: {len(left)}.")
    if a.windows_py and "py" in only:
        other = [t for t in picked if wanted(t, ["py"], "all") and t not in mine]
        for line in ([f"{len(other)} picked Python test files that differ on Windows are in the other parts, not in \"{a.windows_py}\"."] if other else []) + the_same(picked):
            print(line)
    if a.list:
        for t in left:
            print("left out:", t)
    if a.do == "pick" and not a.all:
        for t in sorted(mine):
            print(f"  {t}   ({mine[t]})")
    if a.json:
        with open(a.json, "w", encoding="utf-8") as f:
            json.dump({"notes": notes, "picked": picked, "left_out": left}, f, indent=1)
    if a.do == "plan":
        outputs = plan(picked, now)
        for name, due in outputs["jobs"].items():
            print(f"{'run' if due else 'skip'}: {name}")
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
                for name, value in outputs.items():
                    f.write(f"{name}={json.dumps(value)}\n")
    lost = [] if a.all else nobody_runs(picked)
    for t in lost:
        print(f"FAILED: {t}: picked, and no job of .github/workflows/checks.yml runs it")
    if a.do != "run":
        return 1 if lost else 0
    bad, not_run = run(mine, a.minutes, a.within, a.at_once)
    for t, why in not_run:
        print(f"not run: {t}: {why}")
    print(f"\n{len(mine) - len(not_run)} picked and run, {len(not_run)} not run, {len(left)} left out, {len(bad)} failed" + "".join(f"\nFAILED: {b}" for b in bad))
    return 1 if bad or lost else 0


if __name__ == "__main__":
    sys.exit(main())

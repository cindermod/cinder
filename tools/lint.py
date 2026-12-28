#!/usr/bin/env python3
"""The type checks and linters for Cinder's Python and JavaScript. Only findings that a change adds stop it.

    npm ci --ignore-scripts --prefix tools/lint                    once, and again when tools/lint/package-lock.json changes
    python -m pip install --require-hashes -r tools/lint/requirements.txt      in a virtual environment of its own

    python tools/lint.py                          what is new against tools/lint_known.json of this checkout
    python tools/lint.py --base origin/develop    against the list on that branch (GitHub's check: a change can't raise its own limit)
    python tools/lint.py --write --base origin/develop    after fixing old findings or renaming a file: brings the list up to date (never longer)
    options: --only ruff,pyright,eslint,tsc   --all (prints old findings too)

The list says how many findings of each rule each file had when it was made, not in which lines, so moving code around
changes nothing. A file that was renamed keeps its count. Exit code 0: nothing new. 1: something new. 2: a tool didn't run.
Warnings of the C++ compilers are read from the build's output:  python tools/lint.py --compiler OUTPUT --as msvc|gcc
"""
import argparse
import collections
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KNOWN = "tools/lint_known.json"
MODULES = os.path.join(REPO, "tools", "lint", "node_modules")
MSVC = re.compile(r"^(.+?)\((\d+)(?:,\d+)?\)\s*: (?:warning|error|fatal error) ([CD]\d+): (.*)$")
GCC = re.compile(r"^(.+?):(\d+):\d+: (?:warning|error): (.*?)(?: \[(-W[\w+=-]+)\])?$")
TSC = re.compile(r"^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$")


class NotRun(Exception):
    pass


def rel(path, folder=REPO):
    path = os.path.join(folder, path)
    try:
        return os.path.relpath(path, REPO).replace(os.sep, "/")
    except ValueError:      # another drive
        return path


def start(command, folder=REPO, fine=(0, 1)):
    try:
        p = subprocess.run(command, cwd=folder, capture_output=True, text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
    except OSError as e:
        raise NotRun(f"{command[0]}: {e.strerror}") from e
    if p.returncode not in fine:
        raise NotRun(f"{' '.join(command[:3])} ended with {p.returncode}: {(p.stderr or p.stdout).strip()[-600:]}")
    return p.stdout


def node(script, *args):
    path = os.path.join(MODULES, *script.split("/"))
    if not os.path.isfile(path):
        raise NotRun("npm ci --ignore-scripts --prefix tools/lint  comes first")
    return [shutil.which("node") or "node", path, *args]


def ruff():
    out = start([sys.executable, "-m", "ruff", "check", "--no-cache", "--output-format", "json", "."])
    return [(rel(f["filename"]), f["location"]["row"], f["code"] or "syntax", f["message"]) for f in json.loads(out)]


def pyright():
    # --pythonpath: the count depends on which packages are there to look into, so it is this Python's: requirements.txt and no more
    out = json.loads(start(node("pyright/index.js", "--outputjson", "--pythonplatform", "Linux", "--pythonpath", sys.executable)))
    if not out["summary"]["filesAnalyzed"]:
        raise NotRun("pyright found no files")
    return [(rel(f["file"]), f["range"]["start"]["line"] + 1, f.get("rule") or "syntax", f["message"].splitlines()[0])
            for f in out["generalDiagnostics"] if f["severity"] == "error"]


def eslint():
    out = start(node("eslint/bin/eslint.js", "-c", "tools/lint/eslint.config.mjs", "--no-inline-config", "-f", "json", "runtime/js", "runtime/plugins",
                     "runtime/test", "runtime/tools", "tools", "website"))
    files = json.loads(out)
    if len(files) < 100:
        raise NotRun(f"eslint found only {len(files)} files")
    return [(rel(f["filePath"]), m["line"], m["ruleId"] or "syntax", m["message"]) for f in files for m in f["messages"]]


def tsc():
    folder, out = os.path.join(REPO, "runtime"), {}
    # every plugin that comes with Cinder; then the types themselves, tried out as strictly as TypeScript can
    for project in ("tsconfig.json", "test/types/tsconfig.json"):
        said = start(node("typescript/bin/tsc", "-p", project, "--pretty", "false"), folder, (0, 1, 2))
        found = [m for m in map(TSC.match, said.splitlines()) if m]
        if not found and said.strip():
            raise NotRun(f"tsc -p {project}: " + said.strip()[:400])
        out.update({(rel(m[1], folder), int(m[2]), m[3], m[4]): None for m in found})   # what both say counts once
    # a user's folder in development mode (core/dev_files.h): copies of our plugins, and one with an import that isn't there
    with tempfile.TemporaryDirectory() as d:
        types, plugins = os.path.join(folder, "types"), os.path.join(d, "userplugins")
        shutil.copytree(types, os.path.join(d, "plugin-types"), ignore=shutil.ignore_patterns("user"))
        # Use the same entry points as runtime/tools/build_plugins.mjs. A normal repository
        # type check can fall back to js/ for imports that an author's editor cannot resolve.
        source = os.path.join(folder, "plugins")
        entries = ("index.tsx", "index.ts", "index.jsx", "index.js")
        os.mkdir(plugins)
        copied = 0
        for name in sorted(os.listdir(source)):
            base = os.path.join(source, name)
            if any(os.path.isfile(os.path.join(base, entry)) for entry in entries):
                shutil.copytree(base, os.path.join(plugins, name),
                                ignore=shutil.ignore_patterns("*.cpp", "*.h", "*.cmd", "*.sh", "node_modules"))
                copied += 1
        if not copied:
            raise NotRun("no bundled plugin entry points found for the editor type check")
        # No reserved plugin names, including 'typo' and 'all'.
        typo = tempfile.mkdtemp(prefix="typo-", dir=plugins)
        typo_file = os.path.join(typo, "index.tsx")
        with open(typo_file, "w", encoding="utf-8") as f:
            f.write('import { x } from "@utils/nothingLikeThis";\nexport const y = x;\n')
        shutil.copy(os.path.join(types, "user", "newPlugin.tsx"), plugins)
        with open(os.path.join(types, "user", "tsconfig.json"), encoding="utf-8") as f:
            own = f.read()
        with open(os.path.join(plugins, "tsconfig.json"), "w", encoding="utf-8") as f:
            f.write(own)
        # as for_folder() there, but for all of the folders at once
        deeper = own.replace('"../plugin-types/', '"../../plugin-types/').replace('"*.', '"../*/**/*.')
        group = tempfile.mkdtemp(prefix="all-", dir=plugins)
        with open(os.path.join(group, "tsconfig.json"), "w", encoding="utf-8") as f:
            f.write(deeper)

        def expected_typo(m):
            name = os.path.abspath(os.path.join(plugins, m[1]))
            return m[3] == "TS2307" and os.path.normcase(name) == os.path.normcase(os.path.abspath(typo_file))

        for project in ("tsconfig.json", os.path.join(os.path.basename(group), "tsconfig.json")):
            said = start(node("typescript/bin/tsc", "-p", project, "--pretty", "false"), plugins, (0, 1, 2))
            found = [m for m in map(TSC.match, said.splitlines()) if m]
            wrong = [m for m in found if not expected_typo(m)]
            expected = 0 if project == "tsconfig.json" else 1
            if (said.strip() and not found) or len(found) - len(wrong) != expected:
                raise NotRun(f"tsc for a user's folder, {project}: " + said.strip()[:400])
            out.update({("a user's copy of " + m[1], int(m[2]), m[3], m[4]): None for m in wrong})
    return list(out)


TOOLS = {"ruff": ruff, "pyright": pyright, "eslint": eslint, "tsc": tsc}


def compiler(path, kind):
    """What MSVC or GCC said in a build's output. Only our own files count, each place once."""
    with open(path, encoding="utf-8", errors="replace") as f:
        lines = f.read().splitlines()
    out = set()
    for line in lines:
        m = (MSVC if kind == "msvc" else GCC).match(line.strip())
        if m:
            name = m[1].replace("\\", "/")
            at = rel(name) if os.path.isabs(name) or os.path.exists(os.path.join(REPO, name)) else rel(name, os.path.join(REPO, "runtime"))
            if not at.startswith((".", "/", "runtime/third_party/")) and ":" not in at:
                out.add((at, int(m[2]), m[3] if kind == "msvc" else m[4] or "other", m[4] if kind == "msvc" else m[3]))
    return sorted(out)


def counted(findings):
    out = collections.defaultdict(collections.Counter)
    for path, _, rule, _ in findings:
        out[path][rule] += 1
    return {p: dict(sorted(c.items())) for p, c in sorted(out.items())}


def git(*args):
    return subprocess.run(["git", "-C", REPO, "-c", "core.quotePath=false", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")


def known_list(base):
    """(the list, {new name: old name})"""
    if not base:
        try:
            with open(os.path.join(REPO, KNOWN), encoding="utf-8") as f:
                return json.load(f), {}
        except FileNotFoundError:
            return {}, {}
    if re.fullmatch(r"[0-9a-f]{40}", base) and git("cat-file", "-e", base + "^{commit}").returncode:
        print(f"note: there is no commit {base} here (the first push of a branch): compared with origin/main")
        base = "origin/main"
    if git("rev-parse", "--verify", "--quiet", base + "^{commit}").returncode:
        raise NotRun(f"there is no {base} here to compare with (git fetch)")
    # Keep the event baseline if a test merge cannot be verified. Never use the PR's own limits.
    if os.environ.get("GITHUB_EVENT_NAME") == "pull_request" and base == os.environ.get("BASE"):
        from checks import pr_base
        base = pr_base(base) or base
    p = git("show", f"{base}:{KNOWN}")
    if p.returncode:        # the change that brings this check in
        print(f"note: {base} has no {KNOWN} yet, so the one of this change counts")
        return known_list(None)
    names = git("diff", "-M", "--diff-filter=R", "--name-status", base, "HEAD").stdout.splitlines()
    return json.loads(p.stdout), {new: old for _, old, new in (n.split("\t") for n in names)}


def compare(findings, known, renamed):
    """[(path, rule, was, now)] of what there is more of."""
    return [(path, rule, known.get(renamed.get(path, path), {}).get(rule, 0), n) for path, rules in counted(findings).items()
            for rule, n in rules.items() if n > known.get(renamed.get(path, path), {}).get(rule, 0)]


def longer(own, known, renamed):
    """[what this checkout's list allows more of than the list it is compared with]"""
    out = []
    for tool, files in own.items():
        was = known.get(tool, {})
        out += [f"{tool} {path}: {rule}: {n}, there were {was.get(renamed.get(path, path), {}).get(rule, 0)}" for path, rules in files.items()
                for rule, n in rules.items() if n > was.get(renamed.get(path, path), {}).get(rule, 0)]
        now, before = (sum((collections.Counter(r) for r in x.values()), collections.Counter()) for x in (files, was))
        out += [f"{tool} in all files: {rule}: {n}, there were {before[rule]}" for rule, n in now.items() if n > before[rule]]
    return out


def say(path, line, text):
    # GitHub shows an "::error" line beside the code. A message could have a line of its own in it, so only plain text goes in.
    text = "".join(c if c.isprintable() else " " for c in text).replace("%", "%25").replace("::", ": :")[:300]
    print(f"::error file={path},line={line}::{text}" if os.environ.get("GITHUB_ACTIONS") == "true" else f"  {path}:{line}: {text}")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Type checks and linters. Only new findings count.")
    ap.add_argument("--only", default=",".join(TOOLS))
    ap.add_argument("--base")
    ap.add_argument("--write", action="store_true", help=f"take fixed findings out of {KNOWN}")
    ap.add_argument("--first", action="store_true", help=f"with --write: make the part of a tool that {KNOWN} doesn't have yet")
    ap.add_argument("--all", action="store_true", help="print the old findings as well")
    ap.add_argument("--compiler", metavar="OUTPUT", help="read warnings from this output of a build instead")
    ap.add_argument("--as", dest="kind", choices=("msvc", "gcc"), default="msvc")
    a = ap.parse_args(argv)
    try:
        known, renamed = known_list(a.base)
        own = known_list(None)[0] if a.base else known
    except NotRun as e:
        print(f"NOT RUN  {e}")
        return 2
    jobs = {a.kind: lambda: compiler(a.compiler, a.kind)} if a.compiler else {n: TOOLS[n] for n in a.only.split(",")}
    code = 0
    grown = [] if a.write else longer(own, known, renamed)
    if grown:
        print(f"NEW      {KNOWN} may only get shorter, and it allows more than the one on {a.base} (or this branch is behind it):")
        print("\n".join("  " + g for g in grown[:20]))
        code = 1
    for name, job in jobs.items():
        try:
            findings = job()
        except (NotRun, ValueError, KeyError, OSError) as e:
            print(f"NOT RUN  {name}: {e}")
            code = 2
            continue
        old = known.get(name, {})
        new = compare(findings, old, renamed)
        total, before = len(findings), sum(sum(r.values()) for r in old.values())
        print(f"{'NEW' if new else 'ok':<8} {name}: {total} findings, {before} known" + (f", more than before in {len(new)} places" if new else ""))
        for path, rule, was, now in new if name in known or not a.write else ():
            print(f"  {path}: {rule}: {now}, there were {was}. Which one is new can't be told from the count, so all are shown:")
            for p, line, r, text in findings:
                if (p, r) == (path, rule):
                    say(p, line, f"{name} {r}: {text}")
        if a.all:
            for p, line, r, text in findings:
                print(f"  {p}:{line}: {r}: {text}")
        if a.write:
            now = counted(findings)
            if name in known:       # only shorter
                was = {p: old.get(renamed.get(p, p), {}) for p in now}
                now = {p: {r: min(n, was[p][r]) for r, n in rules.items() if was[p].get(r)} for p, rules in now.items()}
            elif not a.first:
                print(f"  {KNOWN} has nothing for {name}: --write --first makes it")
                continue
            known[name] = {p: r for p, r in now.items() if r}
        elif new:
            code = max(code, 1)
        elif compare(findings, own.get(name, {}), {}):
            # the next change is compared with this one's list, and knows nothing of a rename in this one
            print(f"  {KNOWN} is not up to date, probably because of a renamed file: python tools/lint.py --write --base {a.base}")
            code = max(code, 1)
    if a.write:
        with open(os.path.join(REPO, KNOWN), "w", encoding="utf-8", newline="\n") as f:
            json.dump(known, f, indent=1, sort_keys=True)
            f.write("\n")
    return code


if __name__ == "__main__":
    sys.exit(main())

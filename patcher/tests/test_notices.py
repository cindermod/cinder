"""THIRD_PARTY_NOTICES.md names every crate the static cinder-scan links, at the version
scanner/Cargo.lock pins, and each third-party component has one section.

The crates in Cargo.lock that are not in the binary are listed here by hand, with the reason (the
build-time and never-compiled ones; `cargo tree --target x86_64-unknown-linux-musl --edges normal`
in scanner/ shows the rest). A crate added to Cargo.lock fails this test until the notices or this
list say what it is.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_notices.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, re

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
NOTICES = os.path.join(REPO, "THIRD_PARTY_NOTICES.md")
LOCK = os.path.join(REPO, "scanner", "Cargo.lock")

NOT_LINKED = {
    "cinder-scan": "the scanner itself (GPL-3.0-or-later, Cinder's own)",
    "cc": "build scripts only", "find-msvc-tools": "build scripts only (cc's)",
    "shlex": "build scripts only (cc's)", "version_check": "build scripts only (generic-array's)",
    "serde": "only under cfg(any()) or as a dev-dependency", "serde_derive": "serde's, likewise",
    "proc-macro2": "serde_derive's", "quote": "serde_derive's", "syn": "serde_derive's",
    "unicode-ident": "serde_derive's",
}


def locked():
    text = open(LOCK, encoding="utf-8").read()
    return re.findall(r'^name = "([^"]+)"\nversion = "([^"]+)"', text, re.M)


def scan_section():
    text = open(NOTICES, encoding="utf-8").read()
    start = text.index("## cinder-scan (")
    end = text.find("\n## ", start + 1)
    return text[start:] if end < 0 else text[start:end]


def test_every_linked_crate_is_named_at_its_locked_version():
    section = scan_section()
    rows = dict(re.findall(r"^\| `([^`]+)` \| ([^ |]+) \|", section, re.M))
    lock = locked()
    assert {n for n, _ in lock} >= set(NOT_LINKED), set(NOT_LINKED) - {n for n, _ in lock}   # no stale entry
    missing = [f"{n} {v}" for n, v in lock if n not in NOT_LINKED and rows.get(n) != v]
    assert not missing, f"not in THIRD_PARTY_NOTICES.md at the locked version: {missing}"
    extra = set(rows) - {n for n, _ in lock}
    assert not extra, f"in THIRD_PARTY_NOTICES.md but not in Cargo.lock: {extra}"
    for name in rows:   # each MIT crate has its copyright line(s) listed
        if rows[name] and "| Zlib |" not in next(l for l in section.splitlines() if l.startswith(f"| `{name}` |")):
            assert re.search(rf"^- `{re.escape(name)}` {re.escape(rows[name])}: ", section, re.M), name


def test_one_section_per_component():
    text = open(NOTICES, encoding="utf-8").read()
    heads = re.findall(r"^(#{2,3}) (.+)$", text, re.M)
    names = [h for _, h in heads]
    assert len(names) == len(set(names)), [n for n in names if names.count(n) > 1]
    assert sum(1 for level, h in heads if level == "##" and "cinder-scan" in h) == 1
    assert not any(level == "##" and h.startswith("mimalloc") for level, h in heads)   # it is cinder-scan's
    for part in ("### Capstone", "### LLVM", "### mimalloc", "### musl libc", "### The Rust standard library"):
        assert sum(1 for _, h in heads if ("### " + h).startswith(part)) == 1, part


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")

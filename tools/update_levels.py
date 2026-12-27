"""Plan release checks from source changes and published file names. Does not publish or skip CI.

    python tools/update_levels.py --base v1.0.1
    python tools/update_levels.py --urgent maps/stable-win-x64-2.0.7.json
"""
import argparse
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAP = re.compile(r"(stable|ptb|canary)-(win|linux|osx)-(x64|arm64)-[0-9]+[.][0-9]+[.][0-9]+[.]json")
CHECKS = {
    "L0": ("signed release list",),
    "L1": ("map validation", "live start on each affected Discord build"),
    "L2": ("runtime and plugins", "native integration", "live start"),
    "L3": ("full release checks", "install, upgrade and rollback", "live start"),
}


def classify(path):
    """Return the minimum review level and any separately tested download."""
    if path.startswith(("docs/", "website/", "runtime/test/", "installer/tests/", "install/tests/",
                        "launcher/tests/", "patcher/tests/", "tools/test_")):
        return None, "website" if path.startswith("website/") else "documentation or tests"
    if "/" not in path and path.endswith(".md"):
        return None, "documentation or tests"
    if path in ("install/compat.json", "manifest.json", "manifest.txt", "manifest.json.sig", "manifest.txt.sig"):
        return "L0", None
    if path == "maps/index.json" or MAP.fullmatch(path.removeprefix("maps/")):
        return "L1", None
    if path.startswith("runtime/") or re.fullmatch(r"cindercore-windows-(x86_64|aarch64)[.]dll", path):
        return "L2", None
    if path in ("installer/installer.cpp", "installer/manifest.xml") or re.fullmatch(r"CinderInstaller-windows-(x86_64|aarch64)[.]exe", path):
        return None, "Windows installer"
    # Includes packaging, shared helpers, launcher, patcher, bundles and unrecognised paths.
    return "L3", None


def plan(paths, urgent=False):
    by_level = {}
    extra = set()
    targets = set()
    for path in sorted(set(paths)):
        level, check = classify(path)
        if level:
            by_level.setdefault(level, []).append(path)
        if check:
            extra.add(check)
        if level == "L1" and path != "maps/index.json":
            targets.add(path.removeprefix("maps/")[:-5])
    if "maps/index.json" in by_level.get("L1", []):
        extra.add("compare map indexes to identify affected builds")
    # Keep the more specific checks too, even for a release with a higher level.
    checks = list(dict.fromkeys(check for level in sorted(by_level) for check in CHECKS[level]))
    # Rebuilding embeds a new version into Cinder.exe. For a metadata or installer
    # change keep the existing client release and its signed files together.
    client = "review new client build" if "L3" in by_level else (
        "review runtime separately" if "L2" in by_level else "keep published client build")
    return {"windows_client": client, "level": max(by_level, default=None), "urgent": urgent, "map_targets": sorted(targets),
            "checks": checks + sorted(extra), "changes": by_level}


def changed(base, head):
    def commit(ref):
        return subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", ref + "^{commit}"],
                                       cwd=ROOT, text=True).strip()

    # With rename detection off, both the old and new locations count.
    raw = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", commit(base), commit(head), "--"], cwd=ROOT)
    return [p.decode("utf-8", "surrogateescape") for p in raw.split(bytes([0])) if p]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="compare this commit to --head")
    parser.add_argument("--head", help="defaults to HEAD")
    parser.add_argument("--urgent", action="store_true", help="flag urgency independently of the level")
    parser.add_argument("paths", nargs="*", help="repository or download paths, with forward slashes")
    args = parser.parse_args()
    if bool(args.base) == bool(args.paths) or (args.head and not args.base):
        parser.error("give paths or --base REF [--head REF]")
    paths = changed(args.base, args.head or "HEAD") if args.base else args.paths
    print(json.dumps(plan(paths, args.urgent), indent=2))


if __name__ == "__main__":
    main()

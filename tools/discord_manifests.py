"""Poll Discord's public Phoenix manifest feed and say which builds are new.

    python tools/discord_manifests.py [--state FILE] [--download DIR] [--channels stable,ptb,canary]
                                      [--platforms win,linux,osx] [--arches x64,arm64]

For every channel, platform and arch it fetches
    https://updates.discord.com/distributions/phoenix/manifests/latest?platform=..&arch=..&channel=..
and prints one JSON document: {"builds": [...], "skipped": [...]}. Each build has channel, platform,
arch, build ("2.0.101989", from the manifest's host_version), package_sha256, size, url, the deltas
list (each {"from", "package_sha256", "size", "url"}) and "new": true when the state file had not
seen that build's package before. Combinations the feed doesn't serve (404, or another HTTP error)
are listed in "skipped". With --state, the file is updated after the run. With --download, each new
build's full.distro is downloaded to DIR/<channel>-<platform>-<arch>-<build>.distro and checked
against package_sha256 (a mismatch deletes the file and fails the run).

Pure stdlib. Part of the prebuilt patch-map pipeline (docs/patch-maps.md, issue #173).
"""
import argparse
import hashlib
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.request

FEED = "https://updates.discord.com/distributions/phoenix/manifests/latest?platform={platform}&arch={arch}&channel={channel}"
CHANNELS = ("stable", "ptb", "canary")
PLATFORMS = ("win", "linux", "osx")
ARCHES = ("x64", "arm64")
USER_AGENT = "cinder-manifest-poller"


def version_of(host_version):
    """The manifest's host_version ([2, 0, 101989]) as "2.0.101989"."""
    if isinstance(host_version, str):
        return host_version
    return ".".join(str(int(n)) for n in host_version)


def parse_manifest(channel, platform, arch, manifest):
    """One build record from a manifest document."""
    full = manifest["full"]
    deltas = []
    for d in manifest.get("deltas") or []:
        url = d.get("url", "")
        frm = url.rsplit("/from/", 1)[1] if "/from/" in url else None
        deltas.append({"from": frm, "package_sha256": d.get("package_sha256"), "size": d.get("package_size"), "url": url})
    return {
        "channel": channel, "platform": platform, "arch": arch,
        "build": version_of(full["host_version"]),
        "package_sha256": full["package_sha256"],
        "size": full.get("package_size"),
        "url": full["url"],
        "deltas": deltas,
    }


def key_of(build):
    """What the state file remembers a build by: the same build number can be rebuilt per channel,
    so the package hash is part of it."""
    return f"{build['channel']}/{build['platform']}/{build['arch']}/{build['build']}/{build['package_sha256']}"


def fetch_json(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def poll(channels=CHANNELS, platforms=PLATFORMS, arches=ARCHES, fetch=fetch_json):
    """(builds, skipped) for every combination; `fetch(url) -> dict` is swappable for tests."""
    builds, skipped = [], []
    for channel in channels:
        for platform in platforms:
            for arch in arches:
                url = FEED.format(platform=platform, arch=arch, channel=channel)
                try:
                    builds.append(parse_manifest(channel, platform, arch, fetch(url)))
                except urllib.error.HTTPError as e:
                    skipped.append({"channel": channel, "platform": platform, "arch": arch, "http": e.code})
                except (KeyError, TypeError, ValueError) as e:
                    skipped.append({"channel": channel, "platform": platform, "arch": arch, "error": f"bad manifest: {e}"})
    return builds, skipped


def load_state(path):
    if not path or not os.path.isfile(path):
        return {"seen": []}
    with open(path, encoding="utf-8") as f:
        state = json.load(f)
    state.setdefault("seen", [])
    return state


def save_state(path, state):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=1, sort_keys=True)
        f.write("\n")
    os.replace(tmp, path)


def mark_new(builds, state):
    """Set each build's "new" flag from the state, and return the state with them all seen."""
    seen = set(state.get("seen", []))
    for b in builds:
        b["new"] = key_of(b) not in seen
    return {**state, "seen": sorted(seen | {key_of(b) for b in builds})}


def _open(req):
    return urllib.request.urlopen(req, timeout=60)        # a silent connection ends, and is resumed


def _hash_into(h, path):
    """The file's bytes into h; returns how many (0 when there is no file)."""
    n = 0
    try:
        with open(path, "rb") as f:
            while chunk := f.read(1 << 20):
                h.update(chunk)
                n += len(chunk)
    except FileNotFoundError:
        pass
    return n


def download(build, out_dir, opener=_open, tries=4, wait=time.sleep):
    """Download a build's full.distro into out_dir and check package_sha256. Returns the path.

    What is there already in <name>.distro.part (a download that was cut off, now or in an earlier
    run) is continued with a Range request. A lost connection is tried again, `tries` times in all.
    A file that doesn't have the manifest's sha256 is deleted: a continued one is then fetched once
    more from the start (it may have begun with another package of the same build number), a whole
    one raises ValueError."""
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, f"{build['channel']}-{build['platform']}-{build['arch']}-{build['build']}.distro")
    part, size, want = path + ".part", build.get("size"), build["package_sha256"].lower()
    left = tries
    while True:
        h = hashlib.sha256()
        have = _hash_into(h, part)
        continued = have > 0
        if not (size and have >= size):
            headers = {"User-Agent": USER_AGENT} | ({"Range": f"bytes={have}-"} if have else {})
            try:
                with opener(urllib.request.Request(build["url"], headers=headers)) as r:
                    if have and getattr(r, "status", None) != 206:       # the server sent it all again
                        h, have, continued = hashlib.sha256(), 0, False
                    with open(part, "ab" if have else "wb") as f:
                        while chunk := r.read(1 << 20):
                            h.update(chunk)
                            f.write(chunk)
                            have += len(chunk)
                if size and have < size:
                    raise ConnectionError(f"{build['url']}: cut off at {have} of {size} bytes")
            except (OSError, http.client.HTTPException) as e:
                code = getattr(e, "code", 500)           # an HTTPError has one; a lost connection hasn't
                if code == 416 and continued:            # the server has no such range: start again
                    os.remove(part)
                    continue
                left -= 1
                if left <= 0 or code < 500:
                    raise
                wait(5 * (tries - left))
                continue
        if h.hexdigest() == want:
            os.replace(part, path)
            return path
        os.remove(part)
        if not continued:
            raise ValueError(f"{build['url']}: sha256 {h.hexdigest()}, the manifest says {build['package_sha256']}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--state", help="JSON file remembering the builds already seen (updated after the run)")
    ap.add_argument("--download", metavar="DIR", help="download new builds' full.distro here and verify them")
    ap.add_argument("--channels", default=",".join(CHANNELS))
    ap.add_argument("--platforms", default=",".join(PLATFORMS))
    ap.add_argument("--arches", default=",".join(ARCHES))
    a = ap.parse_args(argv)
    builds, skipped = poll(a.channels.split(","), a.platforms.split(","), a.arches.split(","))
    state = mark_new(builds, load_state(a.state))
    rc = 0
    if a.download:
        for b in builds:
            if b["new"]:
                try:
                    b["file"] = download(b, a.download)
                except (OSError, ValueError) as e:
                    b["download_error"] = str(e)
                    rc = 1
    json.dump({"builds": builds, "skipped": skipped}, sys.stdout, indent=1)
    sys.stdout.write("\n")
    if a.state and rc == 0:
        save_state(a.state, state)
    return rc


if __name__ == "__main__":
    sys.exit(main())

"""The live launch gate for patch maps (docs/maintaining.md, "The live launch gate").

A map the static gate passed is "verified-static": its bytes and heads match the stock build, but
nothing has run it. It becomes "verified" only with a recorded live launch: Discord built from that
map, started with Cinder, and checked. The live check writes that result as a small JSON
attestation (`attest`); `promote` checks the attestation against the map and writes the map with
status "verified" and the result in checks.live. Nothing here launches anything.

    python tools/mappipeline.py attest MAP --installed BUILD_DIR --check launch=pass --check runtime=pass
                                       --check symbols=pass --check gateway=pass --by WHO --cinder VERSION -o ATT.json
    python tools/mappipeline.py promote MAP --attestation ATT.json [--out DIR]

Status order: experimental < verified-static < verified < supported. The status is in the signed
bytes, so promotion happens before signing: promote never rewrites a signed map in place (with a
signed map, --out must be another folder), and the promoted map is unsigned until it is signed.

The attestation is bound to the map by content_sha256 (the map without status, checks and
signature, which promotion changes), its discord block, its name, and the sha256 of every file the
launched build had, which must be the map's patched hashes: an attestation for another build, or
for a build not made from this map, is refused. Pure stdlib.
"""
import datetime
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "patcher"))
from mapapply import canonical_json, check_plain, map_name  # noqa: E402

KIND = "cinder-live-launch"
# what the live check has to have seen, each "pass" (docs/maintaining.md):
LIVE_CHECKS = {
    "launch": "Discord started from the build made with this map, and its window came up",
    "runtime": "Cinder's runtime loaded (cindercore.dll / libcinder.so) and said so in its log",
    "symbols": "the runtime took every symbol of the map: no head mismatch or missing-symbol line in its log",
    "gateway": "a live gateway event (e.g. MESSAGE_CREATE) reached the runtime's hooks",
}
UNBOUND = ("status", "checks", "signature")          # what promotion may change


class GateError(Exception):
    """The attestation can't promote this map: the reason is the message."""


def content_sha256(m):
    """sha256 of the map without status, checks and signature (canonical JSON): what a live launch
    vouches for, unchanged by promotion."""
    return hashlib.sha256(canonical_json({k: v for k, v in m.items() if k not in UNBOUND})).hexdigest()


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def _now():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def attest(m, installed, checks, by, cinder, when=None):
    """The attestation of one live launch of the build in `installed` (the folder that was run:
    <builds>/phoenix-<build> on Windows, the Discord folder on Linux and macOS) for map m. checks:
    {name: "pass" or "fail: why"} for every LIVE_CHECKS name (more are kept). Each of the map's
    files is hashed in `installed`; result is "pass" only when every file is the map's patched file
    and every LIVE_CHECKS entry is "pass". Raises GateError when a file is missing."""
    files = {}
    for rel in m.get("files", {}):
        path = os.path.join(installed, *rel.split("/"))
        if not os.path.isfile(path):
            raise GateError(f"{rel}: not in {installed}: was this the build that ran?")
        files[rel] = _sha256(path)
    want = {rel: h.get("patched_sha256") for rel, h in m.get("files", {}).items()}
    checks = {str(k): str(v) for k, v in checks.items()}
    problems = [f"{rel}: not this map's patched file" for rel in files if files[rel] != want[rel]]
    problems += [f"{k}: {checks.get(k, 'not checked')}" for k in LIVE_CHECKS if checks.get(k) != "pass"]
    att = {"format": 1, "kind": KIND,
           "map": {"name": map_name(m["discord"]), "content_sha256": content_sha256(m), "discord": m["discord"]},
           "files": files, "checks": checks, "result": "fail" if problems else "pass",
           "problems": problems, "by": str(by), "cinder": str(cinder), "when": when or _now()}
    check_plain(att, "attestation")
    return att


def check_attestation(m, att):
    """Raise GateError unless att is a passing live launch of a build made from map m."""
    try:
        check_plain(att, "attestation")
    except ValueError as e:
        raise GateError(str(e))
    if not isinstance(att, dict) or att.get("format") != 1 or att.get("kind") != KIND:
        raise GateError("not a format 1 live launch attestation")
    am = att.get("map") or {}
    if am.get("name") != map_name(m["discord"]) or am.get("discord") != m["discord"]:
        raise GateError(f"the attestation is for {am.get('name')!r}, not {map_name(m['discord'])}")
    if am.get("content_sha256") != content_sha256(m):
        raise GateError("the attestation is for another version of this map (content_sha256 differs)")
    want = {rel: h.get("patched_sha256") for rel, h in m.get("files", {}).items()}
    if att.get("files") != want:
        raise GateError("the launched build's files aren't this map's patched files")
    checks = att.get("checks") or {}
    failed = [k for k in LIVE_CHECKS if checks.get(k) != "pass"]
    if failed or att.get("result") != "pass" or att.get("problems"):
        raise GateError("the live launch didn't pass: " + ", ".join(failed or att.get("problems") or ["result"]))
    for k in ("by", "cinder", "when"):
        if not isinstance(att.get(k), str) or not att[k]:
            raise GateError(f"the attestation has no {k!r}")


def promote(m, att):
    """The map with status "verified" and checks.live from the attestation (unsigned). Only a
    verified-static map can be promoted; raises GateError otherwise or when check_attestation does."""
    if m.get("status") not in ("verified-static", "verified"):
        raise GateError(f"only a verified-static map can be verified live (this one is {m.get('status')!r})")
    check_attestation(m, att)
    live = {"result": "pass", "by": att["by"], "cinder": att["cinder"], "when": att["when"],
            "checks": ",".join(f"{k}={att['checks'][k]}" for k in sorted(att["checks"])),
            "attestation_sha256": hashlib.sha256(canonical_json(att)).hexdigest()}
    out = {**m, "status": "verified", "checks": {**(m.get("checks") or {}), "live": live}, "signature": None}
    check_plain(out)
    return out


def live_ok(m):
    """(ok, why) for the "verified" claim of a map: a verified (or supported) map must carry a
    passing checks.live; any other status makes no such claim."""
    if m.get("status") not in ("verified", "supported"):
        return True, "no live claim"
    live = m["checks"].get("live") if isinstance(m.get("checks"), dict) else None
    if not isinstance(live, dict) or live.get("result") != "pass" or not live.get("attestation_sha256"):
        return False, f"status {m.get('status')!r} without a passing checks.live"
    return True, f"live launch passed ({live.get('when')}, {live.get('by')})"


def ai_ok(m):
    """(ok, why) for a map that went through allmaps.py --ai: only one an AI approved, exactly as it is
    now (its content_sha256), may be signed, published or listed. A map without checks.ai was made
    without that mode."""
    ai = m["checks"].get("ai") if isinstance(m.get("checks"), dict) else None
    if ai is None:
        return True, "made without --ai"
    answer = ai.get("answer") if isinstance(ai, dict) else None
    if answer != "approved":
        return False, {"waiting": "it waits for an AI's approval (allmaps.py --ai)", "rejected": "an AI rejected it"}.get(
            answer if isinstance(answer, str) else None, "its checks.ai is no approval")
    if ai.get("content") != content_sha256(m):
        return False, "it was changed after the AI approved it"
    return True, f"approved by {ai.get('by')}"


def promote_file(path, att_path, out=None):
    """promote() the map at path with the attestation at att_path and write it as
    <out or the map's folder>/<name>.json (unsigned), then that folder's index.json. A signed map
    is never overwritten: give another `out`. Returns the path written."""
    with open(path, encoding="utf-8") as f:
        m = json.load(f)
    with open(att_path, encoding="utf-8") as f:
        att = json.load(f)
    new = promote(m, att)
    folder = out or os.path.dirname(os.path.abspath(path))
    dst = os.path.join(folder, map_name(m["discord"]))
    if os.path.isfile(dst):
        with open(dst, encoding="utf-8") as f:
            if (json.load(f) or {}).get("signature"):
                raise GateError(f"{dst} is signed: a signed map is never overwritten (give --out another folder, "
                                f"then sign the promoted map)")
    os.makedirs(folder, exist_ok=True)
    with open(dst + ".part", "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(new, indent=1) + "\n")
    os.replace(dst + ".part", dst)
    import mappipeline
    mappipeline.write_index(folder)
    return dst

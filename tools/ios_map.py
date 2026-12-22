"""Verify an iOS patch map against a stock IPA and the local release before packaging."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import zipfile

import patchmap
import mapapply
import mapruntime

APP = "Payload/Discord.app/"
PHOENIX = APP + "Frameworks/PhoenixFatClient.framework/PhoenixFatClient"


def verify(ipa, path, *, channel="stable", development_key=None):
    """Read fixed archive members only. No library is loaded or installed."""
    with path.open("rb") as stream:
        raw = stream.read(mapapply.MAX_MAP_BYTES + 1)
    if len(raw) > mapapply.MAX_MAP_BYTES:
        raise ValueError("map exceeds the size limit")
    m = json.loads(raw)
    with zipfile.ZipFile(ipa) as archive:
        for member in (APP + "Info.plist", PHOENIX):
            if archive.namelist().count(member) != 1:
                raise ValueError(f"expected exactly one {member}")
        if archive.getinfo(APP + "Info.plist").file_size > 1 << 20:
            raise ValueError("app metadata exceeds the size limit")
        info = plistlib.loads(archive.read(APP + "Info.plist"))
        if info.get("CFBundleIdentifier") != "com.hammerandchisel.discord":
            raise ValueError("use the original Discord IPA as the reference")
        target = dict(platform="ios", arch="arm64", channel=channel,
                      build=info.get("CFBundleShortVersionString"), app_build=info.get("CFBundleVersion"))
        if not all(isinstance(v, str) and v for v in target.values()):
            raise ValueError("missing app version or build number")
        if development_key is not None and not development_key.strip():
            raise ValueError("missing development public key")
        # An experimental map is only for a development key, which is never the default.
        statuses = mapapply.APPROVED if development_key is None else (*mapapply.APPROVED, "experimental")
        mapapply.check_map(m, target, pubkey=development_key, statuses=statuses)
        if development_key is not None:
            if m.get("status") != "experimental":
                raise ValueError("development keys are only for experimental maps")
        elif m.get("status") not in ("verified-static", "verified", "supported"):
            raise ValueError("release map must pass at least static verification")
        if m.get("edits") != []:
            raise ValueError("the iOS host does not support binary edits")
        patchmap.check_release(m)
        h = hashlib.sha256()
        with archive.open(PHOENIX) as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                h.update(chunk)
        expected = {"stock_sha256": h.hexdigest(), "patched_sha256": h.hexdigest()}
        if m.get("files") != {PHOENIX: expected}:
            raise ValueError("the map does not match the IPA framework")
    return {"target": target, "runtime": mapruntime.summary(m),
            "map_sha256": hashlib.sha256(raw).hexdigest(), "development": development_key is not None}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ipa", type=Path)
    parser.add_argument("map", type=Path)
    parser.add_argument("--channel", choices=("stable", "ptb", "canary"), default="stable")
    parser.add_argument("--development-public-key", type=Path,
                        help="independently trusted test key for local experimental maps only")
    args = parser.parse_args()
    try:
        key = args.development_public_key.read_text().strip() if args.development_public_key else None
        print(json.dumps(verify(args.ipa, args.map, channel=args.channel, development_key=key), indent=2))
    except (OSError, ValueError, mapapply.MapError, zipfile.BadZipFile, plistlib.InvalidFileException) as exc:
        parser.error(str(exc))

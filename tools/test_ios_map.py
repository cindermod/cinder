"""The check of an iOS map before packaging, with an inert app and a test key."""
import hashlib
from pathlib import Path
import plistlib
import sys
import zipfile

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import ios_map
import mapapply
import mapruntime
import patchmap as pm
from test_mappublish import a_map, put, signed, PUB

pytestmark = pytest.mark.usefixtures("runtime_artifacts")


def test_ios_reference_ipa(tmp_path):
    ipa = tmp_path / "sample.ipa"
    library = b"inert fixture"
    digest = hashlib.sha256(library).hexdigest()
    info = {"CFBundleIdentifier": "com.hammerandchisel.discord",
            "CFBundleShortVersionString": "359.0", "CFBundleVersion": "127764"}

    def archive(meta, data):
        with zipfile.ZipFile(ipa, "w") as z:
            z.writestr(ios_map.APP + "Info.plist", plistlib.dumps(meta))
            z.writestr(ios_map.PHOENIX, data)

    m = a_map(build="359.0", status="experimental")
    m["discord"].update(platform="ios", arch="arm64", app_build="127764")
    m["runtime"] = pm.runtime_for("ios", "arm64")
    m["files"] = {ios_map.PHOENIX: {"stock_sha256": digest, "patched_sha256": digest}}
    path = Path(put(tmp_path, signed(m)))
    archive(info, library)
    assert ios_map.verify(ipa, path, development_key=PUB)["runtime"]["sha256"] == m["runtime"]["sha256"]
    with pytest.raises(mapapply.MapError, match="signature"):
        ios_map.verify(ipa, path)
    with pytest.raises(ValueError, match="experimental"):
        ios_map.verify(ipa, Path(put(tmp_path, signed({**m, "status": "verified-static"}))), development_key=PUB)
    put(tmp_path, signed(m))
    archive({**info, "CFBundleVersion": "127765"}, library)
    with pytest.raises(mapapply.MapError, match="app_build"):
        ios_map.verify(ipa, path, development_key=PUB)
    archive(info, library + b"changed")
    with pytest.raises(ValueError, match="framework"):
        ios_map.verify(ipa, path, development_key=PUB)
    archive(info, library)
    without = {**m, "runtime": mapruntime.unavailable("ios", "arm64")}
    with pytest.raises(ValueError, match="no Cinder runtime"):
        ios_map.verify(ipa, Path(put(tmp_path, signed(without))), development_key=PUB)

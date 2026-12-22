"""Runtime bundles, using inert headers and ephemeral test keys only."""
import json
from pathlib import Path
import struct
import sys

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import patchmap as pm
import mapapply
import mappipeline
import mappublish
import mapruntime
import stage_runtime
from runtime_samples import headers
from test_mappublish import a_map as plain_map, put, signed, PUB, SEED

pytestmark = pytest.mark.usefixtures("runtime_artifacts")


def a_map(**over):
    """test_mappublish's map, with the runtime for its target."""
    return {**plain_map(**over), "runtime": pm.runtime_for("win", "x64")}


@pytest.mark.parametrize("platform,arch,name,data", list(headers()))
def test_round_trip(platform, arch, name, data, tmp_path):
    path = tmp_path / name
    path.write_bytes(data)
    dest, digest = stage_runtime.stage(platform, arch, path)
    assert dest == pm.runtime_path(platform, arch)
    m = a_map()
    m["discord"].update(platform=platform, arch=arch)
    m["runtime"] = pm.runtime_for(platform, arch)
    assert m["runtime"]["sha256"] == digest
    result = json.loads(json.dumps(pm.sign_map(m, SEED)))
    mapapply.check_map(result, m["discord"], PUB)
    assert mapruntime.unpack(result) == data
    if platform == "ios":
        with pytest.raises(mapapply.MapError, match="app_build"):
            mapapply.check_map(result, {**m["discord"], "app_build": "different"}, PUB)
    with pytest.raises(ValueError, match="runtime"):
        mapruntime.package(platform, "arm64" if arch == "x64" else "x64", data)
    result["runtime"]["name"] = "other"
    with pytest.raises(mapapply.MapError, match="signature"):
        mapapply.check_map(result, m["discord"], PUB)


def test_wrong_binary_or_missing_artifact(tmp_path):
    ios = pm.runtime_path("ios", "arm64")
    sim = bytearray(ios.read_bytes())
    struct.pack_into("<I", sim, 40, 7)  # LC_BUILD_VERSION PLATFORM_IOSSIMULATOR
    for data in (sim, pm.runtime_path("osx", "arm64").read_bytes(), b"", sim[:32]):
        source = tmp_path / "CinderRuntime"
        source.write_bytes(data)
        with pytest.raises(ValueError, match="mismatched runtime"):
            stage_runtime.stage("ios", "arm64", source)
    assert pm.runtime_for("ios", "arm64")["name"] == "CinderRuntime"
    ios.unlink()
    with pytest.raises(ValueError, match="missing Cinder runtime"):
        pm.runtime_for("ios", "arm64")
    with pytest.raises(ValueError):
        pm.runtime_path("ios", "../arm64")


@pytest.mark.parametrize("mutation", [
    {"sha256": "00" * 32}, {"size": 0}, {"size": True}, {"name": "../vpcore.dll"},
    {"platform": "linux"}, {"arch": "arm64"}, {"base64": "%"}, {"base64": "AA=="},
])
def test_even_signed_malformed_payload_fails(mutation, tmp_path):
    m = a_map()
    m["runtime"].update(mutation)
    bad = signed(m)
    with pytest.raises(mapapply.MapError, match="runtime"):
        mapapply.check_map(bad, m["discord"], PUB)
    assert mappublish.publishable(put(tmp_path, bad), PUB)[0] is None


def test_signer_requires_exact_release_and_room_for_signature(tmp_path, monkeypatch):
    m = a_map()
    path = Path(put(tmp_path, m))
    library = pm.runtime_path("win", "x64")
    library.write_bytes(library.read_bytes() + b"new release")
    with pytest.raises(ValueError, match="rebuild"):
        pm.sign_map(m, SEED)
    with pytest.raises(ValueError, match="rebuild"):
        mappipeline.sign_with_seed(str(path), SEED, PUB)
    assert json.loads(path.read_text()) == m
    monkeypatch.setattr(pm, "MAX_MAP_BYTES", 500)
    with pytest.raises(ValueError, match="download size"):
        pm.sign_map(a_map(), SEED)


def test_maps_with_and_without_a_runtime_live_together(tmp_path):
    tree, src, out = tmp_path / "tree", tmp_path / "src", tmp_path / "out"
    without = signed(plain_map())
    mapapply.check_map(without, without["discord"], PUB)
    put(src, without)
    put(src, signed(a_map(build="2.0.102000")))
    done, refused = mappublish.publish([src], tree, PUB)
    assert len(done) == 2 and not refused
    index = tree / "index.json"
    current = json.loads(index.read_text())
    first, second = sorted(current["maps"], key=lambda e: e["discord"]["build"])
    assert "runtime" not in first
    summary = second["runtime"]
    assert summary["name"] == "vpcore.dll" and "base64" not in summary
    mappublish.stage(tree, tmp_path / "good", PUB)
    summary["sha256"] = "00" * 32
    index.write_text(json.dumps(current))
    with pytest.raises(mappublish.UploadError, match="runtime"):
        mappublish.stage(tree, out, PUB)
    assert not list(out.iterdir())
    index.write_text('{"format": 1, "maps": []}')
    with pytest.raises(mappublish.UploadError, match="empty"):
        mappublish.stage(tree, out, PUB)


def test_the_checked_signer_refuses_a_runtime(tmp_path):
    """tools/mapshape.py knows no such part: only --unchecked, by hand, signs one."""
    path = put(tmp_path, a_map())
    with pytest.raises(PermissionError, match="other parts"):
        mappipeline.sign_with_seed(path, SEED, PUB)
    mappipeline.sign_with_seed(path, SEED, PUB, unchecked=True)
    m = json.loads(Path(path).read_text())
    mapapply.check_map(m, m["discord"], PUB)


def test_ios_reference_ipa(tmp_path):
    import hashlib
    import plistlib
    import zipfile
    import ios_map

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

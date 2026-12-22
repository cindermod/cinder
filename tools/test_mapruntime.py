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
from test_mappublish import a_map, put, signed, PUB, SEED

pytestmark = pytest.mark.usefixtures("runtime_artifacts")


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
    pm.runtime_path("win", "x64").unlink()
    with pytest.raises(ValueError, match="missing Cinder runtime"):
        pm.runtime_for("win", "x64")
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


def test_legacy_and_bundled_maps_coexist(tmp_path):
    tree, src, out = tmp_path / "tree", tmp_path / "src", tmp_path / "out"
    old = a_map()
    del old["runtime"]
    legacy = signed(old)
    path = Path(put(tree, legacy))
    mapapply.check_map(legacy, old["discord"], PUB)
    with pytest.raises(ValueError, match="missing bundled runtime"):
        pm.sign_map(old, SEED)
    with pytest.raises(ValueError, match="missing bundled runtime"):
        mappipeline.write_map(old, src)
    index = tree / "index.json"
    put(src, signed(a_map(build="2.0.2")))
    mappublish.publish([src], tree, PUB)
    entries = json.loads(index.read_text())["maps"]
    assert len(entries) == 2
    assert "runtime" not in next(e for e in entries if e["name"] == path.name)
    out.mkdir()
    mappublish.stage(tree, out, PUB)
    assert (out / path.name).read_bytes() == path.read_bytes()
    out = tmp_path / "out2"
    out.mkdir()
    assert json.loads(path.read_text()) == legacy
    put(src, signed(a_map()))
    mappublish.publish([src], tree, PUB)
    current = json.loads(index.read_text())
    assert len(current["maps"]) == 2
    stale = tmp_path / "stale"
    put(stale, legacy)
    done, refused = mappublish.publish([stale], tree, PUB)
    assert not done and "legacy" in refused[0][1]
    assert json.loads(index.read_text()) == current
    assert "runtime" in json.loads(path.read_text())
    summary = current["maps"][0]["runtime"]
    assert "base64" not in summary
    summary["sha256"] = "00" * 32
    index.write_text(json.dumps(current))
    with pytest.raises(mappublish.UploadError, match="runtime"):
        mappublish.stage(tree, out, PUB)
    assert not list(out.iterdir())
    index.write_text('{"format": 1, "maps": []}')
    with pytest.raises(mappublish.UploadError, match="empty"):
        mappublish.stage(tree, out, PUB)


@pytest.mark.parametrize("platform,arch", sorted(mapruntime.OPTIONAL))
def test_unavailable_is_explicit_and_target_bound(platform, arch, tmp_path):
    path = pm.runtime_path(platform, arch)
    path.unlink(missing_ok=True)
    m = a_map()
    m["discord"].update(platform=platform, arch=arch)
    m["runtime"] = pm.runtime_for(platform, arch)
    assert m["runtime"] == {"platform": platform, "arch": arch, "status": "unavailable"}
    result = pm.sign_map(m, SEED)
    mapapply.check_map(result, m["discord"], PUB)
    with pytest.raises(ValueError, match="payload"):
        mapruntime.unpack(result)
    put(tmp_path / "src", result)
    tree = tmp_path / "tree"
    mappublish.publish([tmp_path / "src"], tree, PUB)
    assert json.loads((tree / "index.json").read_text())["maps"][0]["runtime"] == m["runtime"]
    for bad in (None, {}, dict(m["runtime"], arch="other"), dict(m["runtime"], base64="AA==")):
        with pytest.raises(mapapply.MapError, match="runtime"):
            mapapply.check_map(signed(dict(m, runtime=bad)), m["discord"], PUB)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"malformed")
    with pytest.raises(ValueError, match="mismatched runtime"):
        pm.runtime_for(platform, arch)


def test_required_runtime_cannot_be_downgraded():
    m = a_map()
    m["runtime"] = {"platform": "win", "arch": "x64", "status": "unavailable"}
    with pytest.raises(mapapply.MapError, match="missing Cinder runtime"):
        mapapply.check_map(signed(m), m["discord"], PUB)


def test_batch_preserves_newest_runtime_during_legacy_migration(tmp_path):
    tree = tmp_path / "tree"
    legacy = a_map()
    del legacy["runtime"]
    path = Path(put(tree, signed(dict(legacy, made=100))))
    # Both later inputs would be valid upgrades of the original on-disk map.
    # Compare them against the pending replacement before copying anything.
    newest, older, bare = [tmp_path / d for d in ("newest", "older", "bare")]
    winner = signed(dict(a_map(), made=120))
    put(newest, winner)
    put(older, signed(dict(a_map(), made=110)))
    put(bare, signed(dict(legacy, made=130)))

    done, refused = mappublish.publish([newest, older, bare], tree, PUB)
    assert done == [path.name]
    assert len(refused) == 2
    assert refused[0][1] == mappublish.OLDER
    assert "legacy" in refused[1][1]
    assert json.loads(path.read_text()) == winner
    entry, = json.loads((tree / "index.json").read_text())["maps"]
    assert entry["runtime"]["sha256"] == winner["runtime"]["sha256"]

"""Small inert binary headers for map packaging tests. No production runtime required."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "patcher" / "tests"))
from runtime_samples import headers  # noqa: E402


@pytest.fixture
def runtime_artifacts(tmp_path, monkeypatch):
    root = tmp_path / "runtimes"
    monkeypatch.setenv("CINDER_RUNTIME_DIR", str(root))

    def put(platform, cpu, name, data):
        directory = root / platform / cpu
        directory.mkdir(parents=True, exist_ok=True)
        (directory / name).write_bytes(data)

    for platform, cpu, name, data in headers():
        put(platform, cpu, name, data)
    return root

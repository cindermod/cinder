"""No test reaches the real hosted map tree (mapapply.DEFAULT_MAP_BASE): with CINDER_MAP_URL unset,
the hosted lookup is off. Tests of the hosted lookup serve their own tree on 127.0.0.1."""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


@pytest.fixture(autouse=True)
def _no_real_map_server(monkeypatch):
    import mapapply
    monkeypatch.setattr(mapapply, "DEFAULT_MAP_BASE", "")

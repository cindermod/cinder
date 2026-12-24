"""add_entry_loader's record (build.json's entry-loader edits, docs/patch-maps.md) rebuilds its output
exactly from the stock Discord.exe through tools/patchmap.apply_file.

Needs a real Discord.exe: the first build named in CINDER_TEST_PHOENIX (see test_build_scans.py), or
skipped.
"""
import io
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), "tools"))
import phxpatch  # noqa: E402
import patchmap  # noqa: E402


def _exe():
    for item in os.environ.get("CINDER_TEST_PHOENIX", "").split(os.pathsep):
        if "=" in item and os.path.isfile(item.split("=", 1)[1]):
            return item.split("=", 1)[1]
    return None


def test_record_rebuilds_the_loader():
    exe = _exe()
    if not exe:
        pytest.skip("no Phoenix builds named in CINDER_TEST_PHOENIX")
    stock = open(exe, "rb").read()
    record = []
    out = phxpatch.add_entry_loader(stock, "cindercore.dll", record=record)
    kinds = [e.get("kind") for e in record]
    assert kinds[-1] == "append_section" and record[-1]["name"] == ".vpload"
    assert kinds.count("strip_cert") <= 1 and kinds.count("append_section") == 1
    assert any("tail jmp" in e["why"] for e in record)
    secs = patchmap._sections_pe(io.BytesIO(stock))
    for e in record:
        if "kind" not in e:
            e["offset"] = hex(patchmap.rva_to_offset(secs, int(e["rva"], 16)))
            e["patch"] = "entry-loader"
    assert patchmap.apply_file(stock, record) == out

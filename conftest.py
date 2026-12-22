"""For every Python test here: tools/testguard.py keeps it inside a temporary folder. It starts now,
before a test module imports the code under test."""
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools"))
import testguard  # noqa: E402

testguard.start()


@pytest.fixture(autouse=True)
def _stays_in_its_folder():
    before = len(testguard.refused)
    yield
    new = testguard.refused[before:]
    del testguard.refused[before:]
    if new:
        pytest.fail("this test reached outside its own folder:\n  " + "\n  ".join(new), pytrace=False)

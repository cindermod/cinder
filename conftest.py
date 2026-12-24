"""For every Python test here: tools/testguard.py keeps it inside a temporary folder. It starts now,
before a test module imports the code under test."""
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools"))
import testguard  # noqa: E402

testguard.start()
import mapneeds  # noqa: E402


@pytest.fixture(autouse=True)
def _stays_in_its_folder():
    before = len(testguard.refused)
    yield
    new = testguard.refused[before:]
    del testguard.refused[before:]
    if new:
        pytest.fail("this test reached outside its own folder:\n  " + "\n  ".join(new), pytrace=False)


@pytest.fixture(autouse=True)
def _made_up_maps(request, monkeypatch):
    """The maps in these tests have a few symbols, not every must-have. Only test_mapneeds.py has the real list."""
    if request.module.__name__ != "test_mapneeds":
        monkeypatch.setattr(mapneeds, "NEEDS", {})


# What was refused outside of any test, mostly while a test file was imported. The code there may have caught the error.

def pytest_sessionfinish(session, exitstatus):
    testguard.refused += testguard.changed()
    if testguard.refused and exitstatus in (pytest.ExitCode.OK, pytest.ExitCode.NO_TESTS_COLLECTED):
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def pytest_terminal_summary(terminalreporter):
    if testguard.refused:
        terminalreporter.section("reached outside the tests' folder, but not in a test", red=True, bold=True)
        for what in testguard.refused:
            terminalreporter.write_line(what)

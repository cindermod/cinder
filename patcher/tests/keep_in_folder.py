"""First import of every test file here that also runs without pytest: see tools/testguard.py."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "tools"))
import testguard  # noqa: E402

testguard.start_alone()

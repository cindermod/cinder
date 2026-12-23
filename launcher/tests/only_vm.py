"""For the tests that really install, uninstall or delete: they run on GitHub's own runners, or with CINDER_TEST_VM=1 in a virtual
machine made for this whose user is called "cinder". Never on a PC that somebody uses, whatever is set there."""
import functools, os, subprocess

import pytest


@functools.lru_cache
def allowed():
    said = [os.environ.get(n, "").lower() for n in ("GITHUB_ACTIONS", "RUNNER_ENVIRONMENT", "USERNAME")]
    if said == ["true", "github-hosted", "runneradmin"]:   # (one of these alone can be set on any PC)
        return True
    if os.name != "nt" or not os.environ.get("CINDER_TEST_VM") or os.environ.get("USERNAME", "").lower() != "cinder":
        return False
    model = subprocess.run(["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_ComputerSystem).Model"], capture_output=True, text=True)
    return model.stdout.strip() == "Virtual Machine"


mark = [pytest.mark.skipif(os.name != "nt", reason="Windows only"),
        pytest.mark.skipif(not allowed(), reason="only on GitHub Actions or in the test VM")]

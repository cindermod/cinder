"""Run the generated shell launcher against a fake CLI and app in a disposable home."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import linux  # noqa: E402

pytestmark = pytest.mark.skipif(not sys.platform.startswith("linux") or not shutil.which("sh"), reason="Linux' launcher")

CLI = """
import os, sys
from pathlib import Path
root = Path(os.environ["CINDER_DATA_DIR"])
location = Path(__file__).relative_to(root).parts[0]
with (root / "calls").open("a") as out:
    print(location, sys.argv[1], file=out)
if sys.argv[1] == "--apply-staged" and location == "app.prev":
    (root / "app.prev").rename(root / "app")
    (root / "update.json").write_text('{"state":"idle"}')
    sys.exit(int(os.environ["RECOVERY_RESULT"]))
if sys.argv[1] == "--scan-only":
    sys.exit(1)  # exercise the stock fallback, without loading a runtime
"""


@pytest.fixture
def home(tmp_path):
    root = tmp_path / "test home with ' and $"
    backup = root / "app.prev" / "patcher" / "linux.py"
    root.mkdir(mode=0o700)
    backup.parent.mkdir(parents=True)
    backup.write_text(CLI)
    (root / "install.sh").write_text("exit 99\n")
    (root / "discord.json").write_text("{}")     # just written: no look for a new Discord beside this start
    for name, script in [("notify-send", "exit 0"), ("fake-app", 'printf "%s\\n" "$@" > "$HOME/args"')]:
        path = root / name
        path.write_text("#!/bin/sh\n" + script + "\n")
        path.chmod(0o755)
    return root


def launch(root, state="applying", *, cli=None, result=0, args=("link with spaces", "$arg", "--", "--status")):
    normal = root / "app" / "patcher" / "linux.py"
    conf = {"launcher": str(root / "cinder"), "python": sys.executable, "cli": str(cli or normal),
            "phoenix": str(root / "fake-app"), "runtime": str(root / "app" / "libcinder.so"), "desktop_id": "none"}
    launcher = linux.write_launcher(conf, str(root))
    (root / "update.json").write_text(json.dumps({"state": state, "applying": {"from": "0.14.0"}}, indent=1))
    env = {"HOME": str(root), "PATH": str(root) + os.pathsep + os.defpath, "CINDERLAUNCH_CHECKED": "1",
           "RECOVERY_RESULT": str(result), "PYTHONDONTWRITEBYTECODE": "1"}
    run = subprocess.run(["sh", launcher, *args], env=env, cwd=root, capture_output=True, text=True, timeout=15)
    assert run.returncode == 0, run.stderr
    assert (root / "args").read_text().splitlines() == list(args)
    calls = root / "calls"
    return calls.read_text().splitlines() if calls.exists() else []


@pytest.mark.parametrize("state", ["applying", "rollback-pending"])
@pytest.mark.parametrize("result", [0, linux.EXIT_RELAUNCH])
def test_only_recovery_runs_from_previous_copy(home, state, result):
    assert launch(home, state, result=result) == ["app.prev --apply-staged", "app --scan-only"]
    assert (home / "app" / "patcher" / "linux.py").is_file()
    assert not (home / "app.prev").exists()


@pytest.mark.parametrize("state", ["idle", "failed", "staged"])
def test_missing_app_alone_never_selects_previous_copy(home, state):
    assert launch(home, state) == []


def test_prefer_current_cli_and_leave_custom_cli_alone(home):
    current = home / "app" / "patcher" / "linux.py"
    current.parent.mkdir(parents=True)
    current.write_text(CLI)
    assert launch(home) == ["app --apply-staged", "app --scan-only"]
    (home / "calls").unlink()
    current.unlink()
    assert launch(home) == []  # app/ still exists
    current.parent.rmdir()
    (home / "app").rmdir()
    assert launch(home, cli=home / "checkout" / "linux.py") == []


def test_previous_copy_must_not_be_a_symlink(home):
    (home / "app.prev").rename(home / "other")
    (home / "app.prev").symlink_to(home / "other", target_is_directory=True)
    assert launch(home) == []

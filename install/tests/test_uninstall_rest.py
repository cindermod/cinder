"""install.sh --uninstall when Cinder itself is gone, or never got that far: what is left of it is found and removed, and nothing that
isn't Cinder's. For real, in made-up homes.  python3 -m pytest install/tests/test_uninstall_rest.py
"""
import os
import re
import select
import struct
import subprocess
import sys
import time

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "install.sh")
sys.path.insert(0, os.path.join(HERE, "..", "..", "patcher"))
import linux as lx  # noqa: E402
pytestmark = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux")
MARK = "2.0.101652\nstable\n"


def home_env(home, **more):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CINDER_", "XDG_")) and k not in ("DISPLAY", "WAYLAND_DISPLAY")}
    return {**env, "HOME": str(home), "CINDER_TEST_HOME": str(home), "LC_ALL": "C.UTF-8", "TERM": "xterm", **more}


def uninstall(home, *args):
    """With --yes, and so without a question."""
    home.mkdir(exist_ok=True)
    p = subprocess.run(["sh", SCRIPT, "--uninstall", "--yes", *args], env=home_env(home), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                       stderr=subprocess.STDOUT, start_new_session=True, timeout=120)
    return p.returncode, " ".join(p.stdout.decode().split())


def in_a_terminal(home, *args, columns=80):
    """Every question is answered with Enter."""
    import fcntl
    import pty
    import termios
    leader, follower = pty.openpty()
    fcntl.ioctl(follower, termios.TIOCSWINSZ, struct.pack("HHHH", 40, columns, 0, 0))
    p = subprocess.Popen(["sh", SCRIPT, *args], env=home_env(home, NO_COLOR="1"), stdin=follower, stdout=follower, stderr=follower,
                         start_new_session=True, preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))
    os.close(follower)
    out, end, asked = b"", time.monotonic() + 120, 0
    while time.monotonic() < end:
        if select.select([leader], [], [], 0.2)[0]:
            try:
                got = os.read(leader, 65536)
            except OSError:
                break
            if not got:
                break
            out += got
        elif out.count(b"(arrows, Enter)") > asked:
            asked += 1
            os.write(leader, b"\n")
        elif p.poll() is not None:
            break
    p.kill()
    os.close(leader)
    return p.wait(), out.decode().replace("\r\n", "\n")


def put(path, text="x"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def discord(folder, *extra):
    """As install.sh leaves it, with the list of what it put there."""
    put(folder / "bin" / "discord-phoenix", "app")
    listed = subprocess.run(["sh", "-c", "cd \"$1\" && find . -type f -exec cksum '{}' + && find . -type d ! -name . -exec printf 'dir %s\\n' '{}' +", "sh", str(folder)],
                            stdout=subprocess.PIPE, check=True).stdout.decode().splitlines()
    put(folder / ".cinder-phoenix-files", "".join(line + "\n" for line in sorted(listed)))
    put(folder / ".cinder-phoenix", MARK)
    for name in extra:
        put(folder / name, "mine")


def left(home):
    return sorted(str(p.relative_to(home)) for p in home.rglob("*") if not p.is_dir())


def test_a_discord_that_no_record_names_any_more(tmp_path):
    """An uninstall by an older `cinder --uninstall` after an install that stopped halfway: 1 GB nobody would find again."""
    app = tmp_path / ".local" / "opt" / "cinder-phoenix"
    discord(app)
    rc, out = uninstall(tmp_path)
    assert rc == 0 and "Nothing to do" not in out and "The Discord that Cinder downloaded is still in ~/.local/opt/cinder-phoenix." in out, out
    assert (app / "bin" / "discord-phoenix").exists()
    rc, out = in_a_terminal(tmp_path, "--uninstall")
    assert rc == 0 and "Cinder downloaded Discord's new app (~/.local/opt/cinder-phoenix)" in out and "Remove Discord's new app" in out, out
    assert "Phoenix" not in out and left(tmp_path) == [] and not app.exists(), (left(tmp_path), out)


def test_only_a_discord_with_cinders_mark(tmp_path):
    app = tmp_path / ".local" / "opt" / "cinder-phoenix"
    put(app / "bin" / "discord-phoenix", "mine")
    assert "Nothing to do" in uninstall(tmp_path)[1]
    # one that another Cinder, with a data folder of its own, can have downloaded
    put(app / ".cinder-phoenix", MARK)
    put(tmp_path / "data" / "linux.json", "{}")
    put(tmp_path / ".local" / "bin" / "cinder", f"#!/bin/sh\n# Discord (Phoenix) with Cinder x linux.py --install\ndata={tmp_path}/data\ncli={tmp_path}/data/app/patcher/linux.py\n")
    before = left(tmp_path)
    assert "Nothing to do" in uninstall(tmp_path)[1] and left(tmp_path) == before


def test_the_settings_after_an_uninstall(tmp_path):
    data = tmp_path / ".local" / "share" / "cinder"
    for name in (".cinder-folder", "settings.json", "settings.json.last-good.json", "datastore.json", "install.log", "msglog.jsonl", "themes/a.css",
                 *(f"{folder}/b/index.js" for folder in lx.DATA_FOLDERS), "notes.txt", "my settings.json"):
        put(data / name)
    before = left(tmp_path)
    rc, out = uninstall(tmp_path)
    assert rc == 0 and "Nothing to do" in out and "Your settings are still in ~/.local/share/cinder. To delete them too: " in out, out
    assert out.endswith("install.sh | sh -s -- --uninstall --purge") and left(tmp_path) == before, out
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 0 and "Settings, plugins, themes and logs were deleted." in out and "Nothing to do" not in out, out
    assert sorted(os.listdir(data)) == [".cinder-folder", "my settings.json", "notes.txt"], os.listdir(data)
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 0 and "Nothing to do" in out and "Your settings" not in out, out


def test_the_logs_alone(tmp_path):
    """--purge deletes them too. install.log can be of the last run of this script."""
    data = tmp_path / ".local" / "share" / "cinder"
    for name in (".cinder-folder", "cindercore.log"):
        put(data / name)
    rc, out = uninstall(tmp_path)
    assert rc == 0 and "Nothing to do" in out and "Your settings" not in out and (data / "cindercore.log").exists(), out
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 0 and "Nothing to do" not in out and not data.exists(), out


def test_an_uninstall_that_cannot_go_on_deletes_no_settings(tmp_path):
    """It says that nothing was deleted: Cinder's program is gone, and only that can put a menu entry back."""
    data = tmp_path / ".local" / "share" / "cinder"
    put(data / ".cinder-folder")
    put(data / "settings.json")
    put(tmp_path / ".local" / "share" / "applications" / "discord.desktop", "[Desktop Entry]\nX-Cinder=true\n")
    put(tmp_path / ".local" / "bin" / "cinder", f"#!/bin/sh\n# Discord (Phoenix) with Cinder x linux.py --install\ndata={data}\ncli={data}/app/patcher/linux.py\n")
    before = left(tmp_path)
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 1 and "Nothing was deleted." in out, out
    assert [f for f in left(tmp_path) if not f.endswith("install.log")] == before, out


def test_everything_goes_when_nothing_else_is_there(tmp_path):
    data = tmp_path / ".local" / "share" / "cinder"
    for name in (".cinder-folder", "settings.json", "themes/a.css"):
        put(data / name)
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 0 and not data.exists(), (out, left(tmp_path))


def test_purge_deletes_no_discord_and_nothing_behind_a_link(tmp_path):
    data = tmp_path / ".local" / "share" / "cinder"
    put(data / ".cinder-folder")
    put(data / "settings.json")
    discord(data / "themes" / "discord")
    put(tmp_path / "mine" / "index.js")
    (data / "userplugins").symlink_to(tmp_path / "mine")
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 0 and (tmp_path / "mine" / "index.js").exists() and (data / "themes" / "discord" / "bin" / "discord-phoenix").exists(), out
    assert not (data / "userplugins").is_symlink() and not (data / "settings.json").exists()


def test_a_folder_that_nothing_shows_to_be_cinders(tmp_path):
    data = tmp_path / ".local" / "share" / "cinder"
    put(data / "settings.json", "of another program")
    put(data / "themes" / "a.css")
    before = left(tmp_path)
    rc, out = uninstall(tmp_path, "--purge")
    assert rc == 0 and "Nothing to do" in out and "nothing in it shows that it is Cinder's, so it was left alone." in out and left(tmp_path) == before, out


def test_the_same_files_are_data_in_both(tmp_path):
    """is_data in install.sh and DATA_NAMES in patcher/linux.py. A name that is only like one of them is in neither."""
    names = []
    for shape in lx.DATA_NAMES:
        one = re.sub(r"\[1-9\]", "7", re.sub(r"\[0-9\]", "3", re.sub(r"\[0-9A-Za-z\]", "Q", shape)))
        assert "[" not in one
        names += [(one, True), (one + "x", False), ("x" + one, False)]
        if one != shape:
            names += [(one.replace("7", "").replace("3", "", 1).replace("Q", "", 1), False)]
    names += [("settings.json.tmp.ab/cd", False), ("notes.txt", False), ("launcher.json", False)]
    names = [(n, is_one) for n, is_one in names if n not in [m for m, yes in names if yes] or is_one]
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read().rstrip("\n").rsplit("\n", 1)[0]
    (tmp_path / "run.sh").write_text(text + '\nwhile IFS= read -r n; do if is_data "$n"; then echo 1; else echo 0; fi; done\n')
    got = subprocess.run(["sh", str(tmp_path / "run.sh")], input="".join(n + "\n" for n, _ in names), text=True, stdout=subprocess.PIPE, timeout=60).stdout.split()
    assert [(n, g == "1") for (n, _), g in zip(names, got)] == names and len(names) > 100


@pytest.mark.parametrize("where", [".local/opt/cinder-phoenix", "games/discord"])
def test_what_an_interrupted_download_left(tmp_path, where):
    """In the usual place, and next to a --dir that install.conf names."""
    app = tmp_path / where
    part = put(app.parent / f".{app.name}.cinder-part-0123456789ab")
    mine = put(app.parent / ".other.cinder-part-0123456789ab")
    data = tmp_path / ".local" / "share" / "cinder"
    if where.startswith("games"):
        put(data / "install.conf", f"part_of={app}\n")
        put(data / ".cinder-folder", "")
    rc, out = uninstall(tmp_path)
    assert rc == 0 and not part.exists() and mine.exists() and not data.exists(), (out, left(tmp_path))
    assert ("What was downloaded of Discord's app is deleted." in out) == where.startswith(".local"), out

"""A disk without room for what install.sh writes: one sentence that says so, and a dry run that leaves out what doesn't fit.
Runs only its functions, with a df that names the free space; /dev/full is a real full disk.  python3 -m pytest install/tests/test_full_disk.py
"""
import os
import shutil
import subprocess

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(not os.path.exists("/dev/full") or not shutil.which("sh"), reason="needs /dev/full")
FREE = "Free some space, then run this again."


def sh(tmp, then, room=(), env=()):
    """room: (part of a folder's name, KB free there); anywhere else there is a lot."""
    work = tmp / "the-temp" / "cinder-install.x"
    work.mkdir(parents=True)
    (tmp / "their-home").mkdir()
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read().rstrip("\n").rsplit("\n", 1)[0]     # (without the call that starts it)
    cases = "".join(f"*{part}*) df_kb={kb} ;; " for part, kb in room)
    (tmp / "run.sh").write_text(text + f"""
set -u
os=linux action=install home=$HOME dry_run= verbose= yes=1 gui= win= win_on= tty_out= cols_cache=80 g_spin="- +" scan_on= prog_watch= plan_drawn= plan_extra=0 steps=0
c_bold= c_dim= c_reset= c_ember= c_bad= c_ok= c_warn= g_ok=+ g_bad=x g_arrow='>' g_full='#' g_empty=- g_skip=- g_dot='*'
work={work} log={work}/log state_dir=$HOME/.local/share/cinder dir_arg= phx_owned= prev_owned= owned_default=$HOME/.local/opt/cinder-phoenix
: >"$log"
df() {{ df_kb=99999999; case $2 in {cases}esac; printf 'Filesystem\\nx 1 1 %s 1%% /\\n' "$df_kb"; }}
echo "a line of an earlier step: No space left on device" >>"$log"
step "Unpack Cinder"; step "Finish"
{then}
""", newline="\n")
    r = subprocess.run(["sh", "run.sh"], cwd=tmp, env={"HOME": str(tmp / "their-home"), "PATH": os.environ["PATH"], "LC_ALL": "C", **dict(env)},
                       capture_output=True, text=True, timeout=60)
    return r.returncode, r.stdout + r.stderr


@pytest.mark.parametrize("how", ["cat run.sh >/dev/full", "python3 -c 'open(\"/dev/full\", \"wb\", 0).write(b\"x\")'",
                                 "echo 'cinder-scan: map.json: xyz (os error 28)'; false"])
def test_a_step_on_a_full_disk(tmp_path, how):
    code, said = sh(tmp_path, f"broken() {{ {how}; }}\nrun_step 1 broken")
    assert code == 1 and said.endswith(f"\nx Unpack Cinder failed: the disk is full. {FREE}\n"), said
    assert "Traceback" not in said and "log:" not in said, said


def test_in_the_users_language(tmp_path):
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/python3").write_text("#!/bin/sh\necho 'Auf dem Geraet ist kein Speicherplatz mehr verfuegbar'\n")
    (tmp_path / "bin/python3").chmod(0o755)
    code, said = sh(tmp_path, "broken() { echo 'tar: x: Auf dem Geraet ist kein Speicherplatz mehr verfuegbar'; false; }\nrun_step 1 broken",
                    env={"PATH": f"{tmp_path}/bin:{os.environ['PATH']}"})
    assert code == 1 and said.endswith(f"failed: the disk is full. {FREE}\n"), said


def test_another_failure_still_shows_the_log(tmp_path):
    code, said = sh(tmp_path, "broken() { echo 'something else'; false; }\nrun_step 1 broken")
    assert code == 1 and "    something else\n" in said and "x Unpack Cinder failed\n" in said, said


def test_a_log_that_has_no_room_either(tmp_path):
    code, said = sh(tmp_path, "run_step 2 false", room=[("/the-temp", 0)])
    assert code == 1 and said.endswith(f"x Finish failed: the disk with {tmp_path}/the-temp is full. {FREE}\n"), said


def test_lines_for_the_log_that_have_no_room_say_nothing(tmp_path):
    code, said = sh(tmp_path, "log=/dev/full; vlog one; fact two three; dsection four; echo END")
    assert code == 0 and said == "END\n", said


@pytest.mark.parametrize("place", ["/the-temp", "/the-opt"])
def test_a_download_on_a_full_disk(tmp_path, place):
    then = """fetch() { echo "curl: (23) Failure writing output to destination"; return 23; }
mkdir -p "$HOME/the-opt"; download 1 https://x.example/file "$HOME/the-opt/file" 1000000 abc"""
    code, said = sh(tmp_path, then, room=[(place, 100)])
    where = "~/the-opt" if place == "/the-opt" else f"{tmp_path}/the-temp"
    assert code == 1 and said.endswith(f"x Unpack Cinder failed: the disk with {where} is full. {FREE}\n") and "curl:" not in said, said


def test_a_release_list_that_has_no_room(tmp_path):
    then = "CINDER_BASE_URL=https://x.example\nfetch_small() { return 23; }\nload_manifest"
    code, said = sh(tmp_path, then, room=[("/the-temp", 0)])
    assert code == 1 and f"/manifest.txt: the disk with {tmp_path}/the-temp is full. {FREE}" in said, said
    code, said = sh(tmp_path / "2", then)
    assert code == 1 and "/manifest.txt: it could not be written to the disk. Is there room for it?" in said, said


ROOM = """dry_run=1 want_phoenix=1 pick_size=300000000 pick_sha=abc dry_skip= pick_version=2 pick_url= s_quit=
needs_brotli_venv() { [ -n "$packed" ]; }
phoenix_room; dry_downloads 1000
download() { echo DOWNLOADED; }
run_step() { echo UNPACKED; }
get_phoenix 1 2"""


@pytest.mark.parametrize("kb,packed,fits", [(1100_000, "", False), (1200_000, "", True), (200_000, "1", False), (400_000, "1", True)])
def test_a_dry_run_looks_where_it_unpacks(tmp_path, kb, packed, fits):
    code, said = sh(tmp_path, f"packed={packed}\n{ROOM}", room=[("/the-temp", kb)])
    assert code == 0 and ("DOWNLOADED" in said and "UNPACKED" in said) == fits and ("Discord's app (300.0 MB)" in said) == fits, said
    assert (f"this dry run leaves out Discord's app: it needs about {'300.0 MB' if packed else '1.2 GB'} in {tmp_path}/the-temp" in said) != fits, said
    assert "a real run would stop here" not in said, said


def test_a_dry_run_still_says_what_a_real_one_lacks(tmp_path):
    code, said = sh(tmp_path, f"packed=\n{ROOM}", room=[("/their-home", 1000)])
    assert code == 0 and "(a real run would stop here)" in said and "DOWNLOADED" in said, said

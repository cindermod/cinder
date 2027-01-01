"""What install.sh says on a terminal breaks between words, and a command, a path or an address that people copy never does. Runs only
the functions that print.  python3 -m pytest install/tests/test_folded_text.py
"""
import os
import re
import shutil
import subprocess
import sys

import pytest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "install.sh")
pytestmark = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux")
RUN = r"""
os=linux home="/srv/some one" folds=1 tty_out=1 tty_in= cols_cache=$COLUMNS win_sub= work=$HOME log= dry_run= unfinished= win=
c_bold= c_dim= c_reset= c_ember= c_warn= c_bad= g_bad=x g_dot='•' b_tl=+ b_tr=+ b_bl=+ b_br=+ b_h=- b_v='|'
"""
LONG = "If your account lacks access, Discord shows \"No Access\" after you log in, and there is nothing at all that Cinder can do about that."
AWKS = [a for a in (("mawk",), ("gawk",), ("busybox", "awk"), ("awk",)) if shutil.which(a[0])]


def run(tmp_path, code, cols=80, awk=("awk",), setup="", locale="C.UTF-8"):
    with open(SCRIPT, encoding="utf-8") as f:
        text = f.read().rstrip("\n").rsplit("\n", 1)[0]     # (without the call that starts it)
    (tmp_path / "bin").mkdir(exist_ok=True)
    (tmp_path / "bin" / "awk").write_text(f'#!/bin/sh\nexec {" ".join((shutil.which(awk[0]) or awk[0], *awk[1:]))} "$@"\n')
    (tmp_path / "bin" / "awk").chmod(0o755)
    (tmp_path / "run.sh").write_text(text + "\n" + RUN + setup + "\n" + code + "\n", encoding="utf-8")
    env = {"HOME": str(tmp_path), "PATH": f"{tmp_path}/bin:{os.environ['PATH']}", "COLUMNS": str(cols), "LC_ALL": locale}
    p = subprocess.run(["sh", "-u", str(tmp_path / "run.sh")], cwd=tmp_path, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
    return p.stdout.decode()


@pytest.mark.parametrize("awk", AWKS, ids=" ".join)
@pytest.mark.parametrize("cols", [100, 80, 60, 40, 20])
def test_it_breaks_between_words(tmp_path, awk, cols):
    umlauts = "Grüße für Löwen, Bären, Vögel, Füchse, Störche, Käfer, Flöhe, Würmer, Kühe, Möwen, Hühner und Ähnliches"
    out = run(tmp_path, f"say '  {LONG}'\nsay '  • {LONG}'\nsay '  {umlauts}'\nwarn '{LONG}'\n(die '{LONG}\n  {umlauts}')", cols, awk)
    lines, widest = out.splitlines(), min(cols, 80) - 2
    assert all(len(line) <= widest and line == line.rstrip() for line in lines), out
    assert " ".join(out.split()) == f"{LONG} • {LONG} {umlauts} ! {LONG} x {LONG} {umlauts}"
    def indent(line):
        return line[:len(line) - len(line.lstrip(" "))]

    # (none is broken earlier than it has to be, and every next line begins under the first one)
    for line, after in zip(lines, lines[1:]):
        text = line.lstrip(" !x•")
        if indent(after) == " " * (len(line) - len(text)) and not re.match(" *[!x•] ", after):
            assert len(line) + 1 + len(after.split()[0]) > widest or line.endswith("Ähnliches") or line.endswith("that."), out
    assert {indent(line) for line in lines} == {"", "  ", "    "}


@pytest.mark.parametrize("awk", AWKS, ids=" ".join)
def test_what_people_copy_stays_in_one_piece(tmp_path, awk):
    copied = {"$(whole 'sudo apt install libxkbcommon0 libvulkan1 mesa-vulkan-drivers libnss3 libnspr4 libcups2')": None,
              "$(pkg_line apt 'libxkbcommon0 libvulkan1 mesa-vulkan-drivers libnss3 libnspr4')": "sudo apt install libxkbcommon0 libvulkan1 mesa-vulkan-drivers libnss3 libnspr4",
              "$(tilde '/srv/some one/a folder of my own/that has a long name/cinder-phoenix')": "~/a folder of my own/that has a long name/cinder-phoenix",
              "$(use_found '/srv/some one/a b/c')": "curl -fsSL https://site.example/install.sh | sh -s -- --phoenix ~/'a b/c'",
              "$(mark_advice '/srv/my data')": "touch -- '/srv/my data/.cinder-folder'",
              "https://github.com/cindermod/cinder/blob/develop/docs/install.md#an-address-that-is-longer-than-the-terminal-is-wide": None,
              "$(cinder_cmd) --status": "~/my own/cinder --status"}
    setup = "bindir='/srv/some one/my own' dsys=/nowhere action=install given= CINDER_BASE_URL=https://site.example CINDER_DEFAULT_BASE=$CINDER_BASE_URL\nneed() { :; }"
    for text, there in copied.items():
        for before in ("", "Run", "A few words that come before it, and more:", LONG[:70]):
            for cols in (80, 40):
                out = run(tmp_path, f"say \"  {before} {text}, then try again. {before}\"", cols, awk, setup)
                want = there or re.sub(r"\$\(whole '(.*)'\)", r"\1", text)
                assert want in out and "\1" not in out, (want, out)
                rest = out.replace(want, "").splitlines()
                assert all(len(line) <= cols - 2 for line in rest), out


def test_a_question_and_a_box(tmp_path):
    out = run(tmp_path, "asked 'Open discord:// links, such as invites from your browser, in Discord with Cinder?' '[y/N]'")
    assert out == "\nOpen discord:// links, such as invites from your browser, in Discord with\nCinder? [y/N]"
    out = run(tmp_path, "asked 'Which one?' '(arrows, Enter)'")
    assert out == "\nWhich one? (arrows, Enter)"
    for cols in (80, 50):
        out = run(tmp_path, f"box 'Cinder is ready' '{LONG} Grüße' 'Update:    now'", cols)
        lines = out.splitlines()
        assert len({len(line) for line in lines}) == 1 and len(lines[0]) <= cols - 2, out
        assert " ".join(out.replace("|", " ").split()).startswith(lines[0] + " Cinder is ready If your") and "| Update:    now" in out, out


def test_everywhere_else_a_line_stays_a_line(tmp_path):
    """In a file or a pipe (no $folds), on macOS, in a step's output, and before awk is there."""
    for setup in ("folds=", "os=macos", "win_sub=1"):
        out = run(tmp_path, f"say '  {LONG}'\nwarn '{LONG}'\n(die '{LONG}')\nsay ''", setup=setup)
        assert out == f"  {LONG}\n! {LONG}\nx {LONG}\n\n", (setup, out)
    out = run(tmp_path, f"PATH=/nowhere\nsay '  {LONG}'")
    assert out == f"  {LONG}\n"


def test_the_help_fits(tmp_path):
    out = run(tmp_path, "CINDER_BASE_URL=x; usage")
    assert [line for line in out.splitlines() if len(line) > 80] == []

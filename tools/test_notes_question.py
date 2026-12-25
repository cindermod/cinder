"""The installers' question about privacy notes: the same words in all four, and what install.sh and install.ps1 do with the answer.

The functions are taken out of the two scripts and run in a new temporary folder. Nothing is installed. The two windows
(installer.cpp, CinderInstaller.swift) are only read here.
"""
import json
import os
import re
import shutil
import subprocess

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUESTION = "Do you want to see privacy notes on plugins?"
TEXT = ("Each plugin then says if it contacts another service, sends something about you or keeps data on this computer. "
        "You can change this later in Cinder's settings.")
SAVED = {"plugins": {"Cinder": {"privacyNotes": False}}}


def read(path):
    with open(os.path.join(REPO, path), encoding="utf-8") as f:
        return f.read()


SH, PS1 = read("install/install.sh"), read("install/install.ps1")
CPP, SWIFT = read("installer/installer.cpp"), read("installer/mac/CinderInstaller.swift")


@pytest.mark.parametrize("name, source", [("install.sh", SH), ("install.ps1", PS1), ("installer.cpp", CPP), ("CinderInstaller.swift", SWIFT)])
def test_the_same_words_everywhere(name, source):
    assert source.count(QUESTION) == 1 and source.count(TEXT) == 1, name
    said = [json.loads(s.replace('\\"', '"')) for s in re.findall(r'\{\\?"plugins\\?":.*?\}\}\}', source)]
    assert said == [SAVED], name


def test_the_setting_is_the_one_the_runtime_reads():
    assert 'cinder_setting_bool("Cinder", "privacyNotes", true)' in read("runtime/ui/native_page.cpp")


def test_the_documents_say_it():
    words = " ".join(re.sub(r"^> ?", "", read("docs/install.md"), flags=re.M).split())
    assert QUESTION + "** " + TEXT in words


def test_the_mac_command_line_never_asks():   # install.sh runs it, and has asked by then
    assert "askNotesOff" not in SWIFT[SWIFT.index("func runCLI("):]
    assert SWIFT.count("askNotesOff()") == 2   # the function, and its one use in the window


def part(pattern, text):
    m = re.search(pattern, text, re.M | re.S)
    assert m, pattern
    return m[0]


SHELL = shutil.which("sh") or ""


def sh(folder, code, **variables):
    """Runs code after install.sh's functions about the notes. win_dialog and menu are stand-ins that answer $answer."""
    found = [part(rf"^{n}\(\) (?:\{{ [^\n]*\}}$|\{{\n.*?^\}}$)", SH) for n in
             ("there", "notes_unasked", "ask_notes", "ask_notes_window", "save_notes", "linux_install")]
    texts = part(r"^notes_question=[^\n]*\nnotes_text=[^\n]*$", SH)
    v = {"action": "install", "installed_version": "", "from_checkout": "", "tty_in": "1", "dry_run": "", "answer": "2", "notes_off": "", "links": "", **variables}
    script = "\n".join(["set -u", *(f"{k}='{x}'" for k, x in v.items()), "state_dir=$PWD/data", texts, *found,
                        'section() { echo "SECTION $1"; }; vlog() { echo "LOG $*"; }', 'menu() { echo "MENU $3"; eval "$1=\\$answer"; }',
                        'win_dialog() { echo "WINDOW $*"; return "$answer"; }', code])
    r = subprocess.run([SHELL, "-c", script], cwd=folder, capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert r.returncode == 0 and not r.stderr, r.stderr
    return r.stdout


def saved(folder):
    path = os.path.join(folder, "data", "settings.json")
    return json.loads(open(path, encoding="utf-8").read()) if os.path.exists(path) else None


needs_sh = pytest.mark.skipif(not SHELL, reason="there is no sh here")


@needs_sh
@pytest.mark.parametrize("answer, want", [("1", None), ("2", SAVED)])
def test_sh_writes_only_a_no(tmp_path, answer, want):
    said = sh(tmp_path, "ask_notes; save_notes", answer=answer)
    assert "SECTION " + QUESTION in said and TEXT in " ".join(said.split()) and max(map(len, said.splitlines())) <= 92
    assert saved(tmp_path) == want


@needs_sh
@pytest.mark.parametrize("why", [{"action": "update"}, {"action": "repair"}, {"installed_version": "0.9.0"}, {"from_checkout": "1"}, {"tty_in": ""}])
def test_sh_asks_only_a_person_at_the_first_install(tmp_path, why):
    assert sh(tmp_path, "ask_notes; save_notes", **why) == "" and saved(tmp_path) is None


@needs_sh
@pytest.mark.parametrize("name", ["settings.json", "settings.json.last-good.json"])
def test_sh_leaves_settings_alone(tmp_path, name):
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / name).write_text("mine", encoding="utf-8")
    assert sh(tmp_path, "ask_notes; ask_notes_window; save_notes", answer="2") == ""
    # one that came after the question
    said = sh(tmp_path, "save_notes", notes_off="1")
    assert (tmp_path / "data" / name).read_text(encoding="utf-8") == "mine"
    assert ("LOG " in said) == (name == "settings.json")


@needs_sh
@pytest.mark.parametrize("code, want", [("0", SAVED), ("1", None), ("5", None), ("255", None)])
def test_sh_window(tmp_path, code, want):   # 0: the OK button, which says "No". 1: Yes, Escape or closed. The rest: zenity can't
    said = sh(tmp_path, "ask_notes; ask_notes_window; save_notes", tty_in="", answer=code)
    assert said.startswith("WINDOW --question " + QUESTION) and "--ok-label=No --cancel-label=Yes" in said
    assert saved(tmp_path) == want


@needs_sh
@pytest.mark.parametrize("linux_py, want", [("touch data/linux.json", SAVED), ("touch data/linux.json; false", SAVED), ("false", None)])
def test_sh_keeps_the_answer_when_only_the_scan_failed(tmp_path, linux_py, want):   # linux.py writes linux.json before it scans
    (tmp_path / "data").mkdir()
    stand_ins = "act() { " + linux_py + "; }; fail_step() { return 1; }; scan_replay() { :; }; "
    said = sh(tmp_path, "ask_notes; " + stand_ins + "linux_install && echo WENT || echo FAILED", phx="x", work="w", mode="replace")
    assert ("FAILED" in said) == linux_py.endswith("false") and saved(tmp_path) == want


@needs_sh
def test_sh_leaves_no_cut_file(tmp_path):   # a full disk: printf writes a part and fails
    said = sh(tmp_path, """printf() { command printf '{"plug'; return 1; }; save_notes""", notes_off="1")
    assert "LOG " in said and (tmp_path / "data").is_dir() and not (tmp_path / "data" / "settings.json").exists()


@needs_sh
def test_sh_dry_run_writes_nothing(tmp_path):
    assert "LOG would write" in sh(tmp_path, "ask_notes; save_notes", dry_run="1")
    assert not (tmp_path / "data").exists()


POWERSHELL = [p for p in (shutil.which("pwsh"), shutil.which("powershell") if os.name == "nt" else None) if p]


def ps(shell, folder, code, **variables):
    found = [part(rf"^function {n}\b.*?(?:\}}[^\n]*$|^\}}$)" if n == "Notes-File" else rf"^function {n}\b.*?^\}}$", PS1)
             for n in ("Notes-File", "Ask-NotesOff", "Save-NotesOff", "Is-There")]
    texts = part(r"^\$NotesQuestion = [^\n]*\n\$NotesText = [^\n]*$", PS1)
    v = {"Interactive": "$true", "InstalledVersion": "$null", "NotesOff": "$false", "DryRun": "$false", "answer": "2", **variables}
    script = "\n".join(["$ErrorActionPreference = 'Stop'; Set-StrictMode -Version 2", "$script:LocalAppData = $env:NOTES_FOLDER",
                        *(f"$script:{k} = {x}" for k, x in v.items()), texts, *found,
                        "function Raw-Path([string]$Path) { $Path }", "function Log([string]$Text) { [Console]::Out.WriteLine(\"LOG $Text\") }",
                        "function Section([string]$Text) { [Console]::Out.WriteLine(\"SECTION $Text\") }",
                        "function Say-Para([string]$Text) { [Console]::Out.WriteLine($Text) }",
                        "function Menu($Title, $Default, $Options) { [Console]::Out.WriteLine(\"MENU $Title $Default\"); return $script:answer }",
                        "function Act([string]$What, [scriptblock]$Do) { if ($DryRun) { Log \"would: $What\" } else { & $Do } }", code])
    path = os.path.join(folder, "run.ps1")
    with open(path, "w", encoding="utf-8") as f:
        f.write(script)
    env = {k: x for k, x in os.environ.items() if k != "CINDER_DATA_DIR"} | {"NOTES_FOLDER": str(folder)}
    try:
        r = subprocess.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path], cwd=folder, env=env, capture_output=True,
                           text=True, encoding="utf-8", errors="replace", timeout=120)
    except PermissionError:   # the Store's pwsh can't be started from everywhere
        pytest.skip("Windows doesn't start " + os.path.basename(shell) + " from here")
    assert r.returncode == 0 and not r.stderr, r.stderr
    return r.stdout


ASK_AND_SAVE = "$script:NotesOff = Ask-NotesOff; Save-NotesOff"


def ps_file(folder):
    return folder / "Cinder" / "settings.json"


@pytest.mark.parametrize("shell", POWERSHELL)
def test_ps1(tmp_path, shell):
    (tmp_path / "Cinder").mkdir()
    said = ps(shell, tmp_path, ASK_AND_SAVE, answer="1")
    assert "SECTION " + QUESTION in said and TEXT in said and "MENU Show privacy notes? 1" in said and not ps_file(tmp_path).exists()
    for why in ({"Interactive": "$false"}, {"InstalledVersion": "'0.9.0'"}):
        assert ps(shell, tmp_path, ASK_AND_SAVE, **why) == "" and not ps_file(tmp_path).exists()
    assert "LOG would: write" in ps(shell, tmp_path, ASK_AND_SAVE, DryRun="$true") and not ps_file(tmp_path).exists()
    ps(shell, tmp_path, ASK_AND_SAVE)
    assert json.loads(ps_file(tmp_path).read_bytes()) == SAVED
    # there by now: neither asked nor written over
    ps_file(tmp_path).write_text("mine", encoding="utf-8")
    assert ps(shell, tmp_path, ASK_AND_SAVE) == ""
    assert "was not saved" in ps(shell, tmp_path, "Save-NotesOff", NotesOff="$true")
    assert ps_file(tmp_path).read_text(encoding="utf-8") == "mine"


@pytest.mark.parametrize("shell", POWERSHELL)
def test_ps1_with_the_last_good_settings(tmp_path, shell):
    (tmp_path / "Cinder").mkdir()
    (tmp_path / "Cinder" / "settings.json.last-good.json").write_text("{}", encoding="utf-8")
    assert ps(shell, tmp_path, ASK_AND_SAVE) == "" and not ps_file(tmp_path).exists()

"""install.ps1 -Uninstall and CinderInstaller.exe remove the same files, and every file the launcher
keeps is among them. Read from the sources, so nothing runs. `python -m pytest launcher/tests`.
"""
import fnmatch, os, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "launcher"))
import updater  # noqa: E402

PS = (ROOT / "install/install.ps1").read_text(encoding="utf-8-sig")
CPP = (ROOT / "installer/installer.cpp").read_text(encoding="utf-8")


def code(text, comment):
    return re.sub(rf"\s{comment} .*", "", text)


def ps_list(name):
    m = re.search(rf"^\${name} = (.+?)\n(?=[$#\n])", PS, re.S | re.M)
    return re.findall(r"'([^']+)'", code(m[1], "#"))


def cpp_list(name):
    return re.findall(r'L"([^"]+)"', code(re.search(rf"\b{name}\[\] = \{{(.+?)\}};", CPP, re.S)[1], "//"))


FILES, DIRS, DATA = ps_list("CinderFiles"), ps_list("CinderDirs"), ps_list("CinderData")
APPS, APP_FILES = ps_list("CinderApps"), ps_list("CinderAppFiles")


def test_both_uninstallers_remove_the_same():
    assert len(FILES) > 20 and sorted(FILES) == sorted(cpp_list("kOurFiles"))
    assert len(DIRS) > 2 and sorted(DIRS) == sorted(cpp_list("kOurDirs"))
    assert APPS == cpp_list("kOurApps") and "app" in APPS and not set(APPS) & set(DIRS)
    assert APP_FILES == cpp_list("kAppFiles") and APP_FILES[-1] == "cinder-files.txt"   # last: a second try needs it
    assert len(DATA) > 15 and sorted(DATA) == sorted(cpp_list("kOurData"))
    linux = (ROOT / "patcher/linux.py").read_text(encoding="utf-8")
    if "\nDATA_NAMES = (" in linux:   # the runtime's own files have the same names everywhere
        lists = linux[linux.index("\nOURS_FILES = "):]
        lists = lists[:lists.index("\ndef ")]
        assert set(DATA) <= set(re.findall(r'"([^"\n]+)"', lists)), set(DATA) - set(re.findall(r'"([^"\n]+)"', lists))


def test_the_name_of_a_file_never_deletes_a_folder():
    folders = {n for n in DATA if n in ("userplugins", "themes")}
    assert len(folders) == 2
    assert "$e.PSIsContainer -ne ($e.Name -in 'userplugins', 'themes')" in PS
    assert 'if (folder == (name == L"userplugins" || name == L"themes")) gone(path, folder);' in CPP


def test_nothing_is_deleted_without_a_name():
    """Both delete by these lists only: with purge too there is no "everything else in the folder", and a
    backup that was not given back keeps its folder."""
    assert "takeover" not in DIRS
    ps = PS[PS.index("function Remove-Cinder {"):]
    ps = ps[:ps.index("\n}\n")]
    for block in ps.split("foreach ($e in ")[1:]:
        assert re.search(r"if \(-not \(\$Cinder(Files|Data)", block.split("Remove-Item")[0]), block
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge) {"):CPP.index("struct Job {")]
    assert cpp.index("give_back()") < cpp.index("RegDelete") < cpp.index("gone(home")
    assert 'L"\\\\takeover").c_str())' in cpp and 'remove_tree(home + L"\\\\takeover")' not in cpp
    # the script's exit code, whatever it is, comes before anything that deletes
    assert "script ? L" in cpp[:cpp.index("RegDelete")]


def test_the_uninstall_entry_goes_last():
    """A file in use can stop an uninstall halfway: Windows' settings must still offer it then, with the
    record and the program it starts."""
    ps = PS[PS.index("function Remove-UninstallEntry {"):]
    ps = ps[:ps.index("\n}\n")]
    assert ps.index("{ Remove-Item -LiteralPath $json") < ps.index("{ Remove-Item -LiteralPath $script:UninstallKey") < ps.index("{ Remove-Item -LiteralPath $ps")
    assert "Remove-Item -LiteralPath $script:UninstallKey" not in PS.replace(ps, "")
    steps = PS[PS.index("function Do-Uninstall {"):]
    assert steps.index("Run-Step $sRm") < steps.index("Run-Step $sPx") < steps.index("Run-Step $sLast { Remove-UninstallEntry }") < steps.index("End-Plan")
    last = CPP[CPP.index("std::wstring remove_entry("):]
    last = last[:last.index("\n}\n")]
    assert last.index('delete_files(home, L"install.json")') < last.index("RegDeleteKeyW(HKEY_CURRENT_USER, key") < last.index('delete_files(home, L"install.ps1")')
    assert "RegDeleteKeyW(HKEY_CURRENT_USER, uninstall_key()" not in CPP
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge) {"):CPP.index("struct Job {")]
    entry = cpp.index("stuck = remove_entry(home)")
    assert cpp.rindex("gone(") < entry < cpp.index("if (!stuck.empty())")
    assert len(re.findall(r"(?<!stuck \+= )delete_files\(|(?<!\? !)remove_tree\(", cpp)) == 0, "a delete whose failure nobody hears of"
    assert "remove_tree(" not in cpp[entry:] and "delete_files(" not in cpp[entry:]


def gone(name, purge=False):
    return any(fnmatch.fnmatchcase(name, p) for p in [*FILES, *DIRS, *APPS, "install.json", "install.ps1", *(DATA if purge else ())])


def test_every_file_of_the_updater_and_launcher_is_removed():
    paths = updater.Paths("home")
    names = {os.path.basename(v) for k, v in vars(paths).items() if k != "home"}
    src = "".join((ROOT / "launcher" / f).read_text(encoding="utf-8") for f in ("updater.py", "cinder.py"))
    names |= set(re.findall(r'join\((?:CINDER_HOME|paths\.home|os\.path\.dirname\(STATE_PATH\)), "([^"]+)"\)', src))
    names |= {"update.json.lock", "launcher-state.json.lock", "app.new", "app.failed", "update.json.a1b2.tmp",
              "launcher-state.a1b2.tmp", "install.ps1.a1b2.tmp", "progress.txt.tmp"}
    assert len(names) > 20
    assert [n for n in sorted(names) if not gone(n)] == ["launcher.log"]   # kept without "purge"


def test_a_log_that_was_not_put_in_its_place_is_removed():
    """install.ps1 writes a log beside the old one and renames it: a run that was killed leaves it."""
    names = re.findall(r"Join-Path \(Split-Path \$Path\) \('([^']+)' \+ \[Guid\]::NewGuid\(\)\.ToString\('N'\)\)", PS)
    assert names == [".log-"]
    assert gone(names[0] + "0123456789abcdef" * 2) and not gone(".log-notes.txt") and not gone(".log-" + "a" * 33)


def test_what_belongs_to_the_user_is_never_matched():
    for n in ("settings.json", "settings.json.bak", "datastore.json", "plugins", "themes", "vpcore.log", "launcher.log",
              "launcher.log.1", "ptb", "canary", "phoenix", "map-signing", "update.txt", "install.tmp", "my update.json"):
        assert not gone(n), n
    for n in ("map-signing", "ptb", "canary", "phoenix", "notes.txt", "my settings.json", "settings.json2", "takeover"):
        assert not gone(n, purge=True), n
    assert all(gone(n, purge=True) for n in ("settings.json", "settings.json.bak", "userplugins", "themes", "vpcore.log", "launcher.log.1"))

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


# what changes in a name: (as the lists have it, as a regular expression, an example)
PARTS = (("<mkstemp>", "[0-9a-z_]{8}", "ab_d3fgh"), ("<guid>", "[0-9a-f]{32}", "0123456789abcdef" * 2),
         ("<seconds>", "[0-9]{10}", "1700000000"), ("<ms>", "[0-9]{13}", "1700000000123"), ("<n>", "[1-9][0-9]{0,2}", "12"),
         ("<nn>", "[1-9][0-9]?", "12"))


def is_name(name, names):
    for n in names:
        r = re.escape(n)
        for part, expression, _ in PARTS:
            r = r.replace(re.escape(part), expression)
        if re.fullmatch(r, name, re.A):
            return True
    return False


def example(name):
    for part, _, one in PARTS:
        name = name.replace(part, one)
    return name


FILES, DIRS, DATA = ps_list("CinderFiles"), ps_list("CinderDirs"), ps_list("CinderData")


def test_both_uninstallers_remove_the_same():
    assert len(FILES) > 20 and sorted(FILES) == sorted(cpp_list("kOurFiles"))
    assert len(DIRS) > 5 and sorted(DIRS) == sorted(cpp_list("kOurDirs"))
    assert len(DATA) > 15 and sorted(DATA) == sorted(cpp_list("kOurData"))
    sys.path.insert(0, str(ROOT / "patcher"))
    import linux
    if hasattr(linux, "DATA_NAMES"):   # the runtime's own files have the same names everywhere
        names = [*linux.OURS_FILES, *linux.DATA_NAMES, *linux.DATA_FOLDERS]
        assert [n for n in DATA if not any(fnmatch.fnmatchcase(example(n), p) for p in names)] == []


def test_no_name_in_the_lists_takes_any_text():
    assert [n for n in FILES + DIRS + DATA if re.search(r"[*?\[\]]", example(n)) or "<" in example(n)] == []
    # both programs know the same parts, with the same characters
    ps = PS[PS.index("function Is-CinderName("):]
    cpp = CPP[CPP.index("bool matches("):]
    for part, expression, _ in PARTS:
        assert f"'{part}'" in ps[:ps.index("\n}\n")] and expression in ps[:ps.index("\n}\n")] and f'L"{part}"' in cpp[:cpp.index("\n}\n")]


def test_only_a_build_has_the_name_of_a_build():
    """In the folder of a downloaded Discord, which can be any folder. The endings are the ones Cinder's patcher makes."""
    rules = [re.search(r"\$e\.Name -notmatch '([^']+)' -and", PS)[1].replace(r"\z", r"\Z"), re.search(r'LR"\((phoenix-.+?)\)"', CPP)[1]]
    update = (ROOT / "patcher/update.py").read_text(encoding="utf-8")
    assert 'tmp = dst + ".partial"' in update and 'old = f"{dst}.old-{stamp}"' in update and 'old = f"{dst}.old-{stamp}-{n}"' in update
    for rule in rules:
        is_build = re.compile(rule, re.I | re.A).fullmatch
        ours = ["phoenix-2.0.9" + end for end in ("", ".partial", ".old-1700000000", ".old-1700000000-1")]
        assert [n for n in ours if not is_build(n)] == [], rule
        theirs = ["phoenix-2.0.9" + end for end in (".photos", ".photos-1", ".bak", ".old", ".old-1", ".old-mine", ".partial-1", ".partial.zip", ".partials", "x", " copy", ".1")]
        assert [n for n in theirs + ["my phoenix-2.0.9", "phoenix-2.0", "phoenix"] if is_build(n)] == [], rule


def test_a_discord_without_its_marker_is_known_by_its_build():
    """The same names in Is-Phoenix and is_phoenix, but not for Cinder's own folder of builds."""
    named = re.findall(r"-(?:not)?match '(\\Aphoenix-[^']+)'", PS)
    assert len(named) == 3 and len(set(named)) == 1
    ps, cpp = PS[PS.index("function Is-Phoenix("):], CPP[CPP.rindex("bool is_phoenix("):]
    assert "-ne (Join-Path $script:CinderHome 'builds')" in ps[:ps.index("\n}\n")]
    assert "builds_dir()" in cpp[:cpp.index("\n}\n")] and "is_build_name(" in cpp[:cpp.index("\n}\n")]


def test_the_marker_stays_with_what_else_is_there():
    """The script's uninstall and then the exe's look at the same folder: the second one must still know it."""
    ps = PS[PS.index("function Remove-OwnedPhoenix("):]
    assert "$e.Name -eq '.cinder-phoenix' -and -not $DryRun -and @(Get-ChildItem -LiteralPath $Folder -Force).Count -gt 1) { continue }" in ps[:ps.index("\n}\n")]
    assert "if (stuck.size() == before && entries(path).size() == 1) {" in CPP


def test_an_installer_that_cannot_be_moved_stops_first():
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge) {"):CPP.index("struct Job {")]
    assert cpp.index("Nothing was changed. Close other") < cpp.index("stop_cinder_watcher()") < cpp.index("undo_script_install(")
    assert "-Recurse" not in cpp, "the helper deletes one file"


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
        assert re.search(r"if \(-not \(Is-CinderName \$e\.Name \$Cinder(Files|Data)\)\)", re.split("Remove-(?:Item|Tree)", block)[0]), block
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge) {"):CPP.index("struct Job {")]
    assert cpp.index("give_back()") < cpp.index("RegDelete") < cpp.index("remove_named(home")
    assert 'L"\\\\takeover").c_str())' in cpp and 'remove_tree(home + L"\\\\takeover")' not in cpp
    # the script's exit code, whatever it is, comes before anything that deletes
    assert "script ? L" in cpp[:cpp.index("RegDelete")]


def test_no_folder_goes_as_a_whole_unseen():
    """A Discord that stays can be anywhere in Cinder's folder (install.ps1 -Dir)."""
    ps = PS[PS.index("function Remove-Cinder {"):]
    ps = ps[:ps.index("\n}\n")]
    assert "-Recurse" not in ps and ps.count("Remove-Tree $") == 1 and "foreach ($d in @('app') + $CinderDirs) { Remove-Named $d }" in ps
    tree = PS[PS.index("function Remove-Tree("):]
    assert tree.index("if (-not (Has-Phoenix $Folder))") < tree.index("-Recurse")
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge) {"):CPP.index("struct Job {")]
    assert "remove_tree(" not in cpp and "!remove_ours(path, &discords)" in cpp
    ours = CPP[CPP.index("bool remove_ours("):]
    assert "if (!has_phoenix(dir)) return remove_tree(dir);" in ours[:ours.index("\n}\n")]


def test_only_cinders_names_go_in_its_own_folders():
    """The same names in both, and the ones that the launcher and the patcher give (updater._stage_entry, update.py)."""
    ps = PS[PS.index("function Is-OursIn("):]
    ps = ps[:ps.index("\n}\n")]
    cpp = CPP[CPP.index("bool is_ours_in("):]
    cpp = cpp[:cpp.index("\n}\n")]
    release = [re.search(r"-cmatch '([^']+)'", ps)[1].replace(r"\z", r"\Z"), re.search(r'LR"\((.+)\)"\)', cpp)[1]]
    for rule in release:
        ours = re.compile(rule, re.A).fullmatch
        assert [n for n in ("0.15.0", "0.15.0+abc.1", "1.2.3-rc.1", ".new-0.15.0", ".old-0.15.0", "0.15.0.new", "0.15.0.old") if not ours(n)] == [], rule
        assert [n for n in ("only in the record", "my notes", "0.15", "0.15.0 copy", "0.15.0.bak", "v0.15.0", ".new-mine", "") if ours(n)] == [], rule
    names = [set(re.findall(r"'([^']+)'", ps[ps.index("if ($Folder)"):])), set(re.findall(r'L"([^"]+)"', cpp[cpp.index("folders = "):]))]
    assert names[0] == names[1] == {"_internal", "licenses", "Cinder.exe", "vpcore.dll", "version.txt", "VERSION", "CinderInstaller.exe", "LICENSE",
                                    "THIRD_PARTY_NOTICES.md", "cinder-files.txt"}


def test_a_recorded_download_is_marked_before_anything_goes():
    ps = PS[PS.index("function Remove-Cinder {"):]
    assert ps.index("{ Mark-Recorded $script:CinderHome }") < ps.index("Act ")
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge) {"):CPP.index("struct Job {")]
    assert cpp.index("mark_recorded(home)") < cpp.index("MoveFileExW(") < cpp.index("undo_script_install(")
    assert PS.count("'.cinder-keep'") == 2 and CPP.count('.cinder-keep"') == 2


def test_the_exe_writes_the_settings_when_nothing_else_does():
    """do_install: looked at before anything is unpacked or stopped, written after the watcher is stopped and before
    anything is replaced. The pause ends once the new files are in place."""
    cpp = CPP[CPP.index("std::wstring do_install(bool desktop) {"):]
    cpp = cpp[:cpp.index("\n}\n")]
    steps = ["remember_phoenix(&big, true)", "find_phoenix(S.channel, cfg)", "unpack(fresh", "stop_cinder_watcher()", "remember_phoenix(&big))",
             "remove_tree(old)", "MoveFileExW(app", "MoveFileExW(fresh", "end_pause()", "--build-only"]
    at = [cpp.index(s) for s in steps]
    assert at == sorted(at), dict(zip(steps, at))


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
    assert len(re.findall(r"(?<!stuck \+= )delete_files\(|(?<!\? !)remove_(?:tree|ours)\(", cpp)) == 0, "a delete whose failure nobody hears of"
    assert "remove_tree(" not in cpp[entry:] and "remove_ours(" not in cpp[entry:] and "delete_files(" not in cpp[entry:]


def gone(name, purge=False):
    return is_name(name, [*FILES, *DIRS, "app", "install.json", "install.ps1", *(DATA if purge else ())])


def test_every_file_of_the_updater_and_launcher_is_removed():
    paths = updater.Paths("home")
    names = {os.path.basename(v) for k, v in vars(paths).items() if k != "home"}
    src = "".join((ROOT / "launcher" / f).read_text(encoding="utf-8") for f in ("updater.py", "cinder.py"))
    names |= set(re.findall(r'join\((?:CINDER_HOME|paths\.home|os\.path\.dirname\(STATE_PATH\)), "([^"]+)"\)', src))
    names |= {"update.json.lock", "launcher-state.json.lock", "app.new", "app.failed", "update.json.ab_d3fgh.tmp",
              "launcher-state.ab_d3fgh.tmp", "install.ps1.ab_d3fgh.tmp", "progress.txt.tmp",
              example("update-request.json.<seconds>.<guid>.taking")}
    assert len(names) > 20
    assert [n for n in sorted(names) if not gone(n)] == ["launcher.log"]   # kept without "purge"


def test_a_log_that_was_not_put_in_its_place_is_removed():
    """install.ps1 writes a log beside the old one and renames it: a run that was killed leaves it."""
    names = re.findall(r"Join-Path \(Split-Path \$Path\) \('([^']+)' \+ \[Guid\]::NewGuid\(\)\.ToString\('N'\)\)", PS)
    assert names == [".log-"]
    assert gone(names[0] + "0123456789abcdef" * 2) and not gone(".log-notes.txt") and not gone(".log-" + "a" * 33)


def test_every_copy_of_the_settings_goes_with_the_data():
    """What runtime/core/settings.cpp keeps of a settings.json it can't read, and of the last good one. Without "purge"
    it all stays: it is the way back to somebody's settings."""
    src = (ROOT / "runtime/core/settings.cpp").read_text(encoding="utf-8")
    assert '"%013lld"' in src and "system_clock" in src and "for (unsigned i = 0; i < 100; ++i)" in src   # the names below
    assert 'path += ".last-good.json"' in src
    copies = [f"settings.json.damaged-1700000000123-{n}" for n in range(100)]
    copies += ["settings.json.last-good.json", "settings.json.last-good.json.tmp"]
    assert [n for n in copies if not gone(n, purge=True)] == []
    assert [n for n in copies if gone(n)] == []
    theirs = ["settings.json.damaged-" + end for end in ("mine", "1700000000123", "1700000000123-", "1700000000123-00", "1700000000123-07",
              "1700000000123-100", "1700000000123-1.txt", "1700000000-0", "24976187-0", "17000000001234-0", "1700000000123-1-1")]
    theirs += ["settings.json.last-good.json.bak", "settings.json.last-good", "settings.json.last-good.json.tmp.1", "my settings.json.last-good.json"]
    assert [n for n in theirs if gone(n, purge=True)] == []


def test_what_belongs_to_the_user_is_never_matched():
    for n in ("settings.json", "settings.json.bak", "datastore.json", "plugins", "themes", "vpcore.log", "launcher.log",
              "launcher.log.1", "ptb", "canary", "phoenix", "map-signing", "update.txt", "install.tmp", "my update.json"):
        assert not gone(n), n
    for n in ("map-signing", "ptb", "canary", "phoenix", "notes.txt", "my settings.json", "settings.json2", "takeover",
              "settings.json.bak", "launcher.json.mine.tmp", "launcher.json.broken-mine", "launcher.json.broken-1000", "vpcore.log.10", "datastore.json.bad-mine"):
        assert not gone(n, purge=True), n
    assert all(gone(n, purge=True) for n in ("settings.json", "settings.json.tmp", "userplugins", "themes", "vpcore.log", "launcher.log.1"))

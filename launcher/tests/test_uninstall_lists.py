"""install.ps1 -Uninstall and CinderInstaller.exe remove the same files, and every file the launcher
keeps is among them. Read from the sources, so nothing runs. `python -m pytest launcher/tests`.
"""
import ast, fnmatch, os, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "launcher"), str(ROOT / "launcher/tests")]
import updater  # noqa: E402

PS = (ROOT / "install/install.ps1").read_text(encoding="utf-8-sig")
CPP = re.sub(r"(?m)^bool \w+\([^{}\n]*\);\n", "", (ROOT / "installer/installer.cpp").read_text(encoding="utf-8"))   # (the functions, not what only announces them)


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
APPS, APP_FILES = ps_list("CinderApps"), ps_list("CinderAppFiles")


def test_both_uninstallers_remove_the_same():
    assert len(FILES) > 20 and sorted(FILES) == sorted(cpp_list("kOurFiles"))
    assert len(DIRS) > 2 and sorted(DIRS) == sorted(cpp_list("kOurDirs"))
    assert APPS == cpp_list("kOurApps") and "app" in APPS and not set(APPS) & set(DIRS)
    assert APP_FILES == cpp_list("kAppFiles") and APP_FILES[-1] == "cinder-files.txt"   # last: a second try needs it
    assert len(DATA) > 15 and sorted(DATA) == sorted(cpp_list("kOurData"))
    sys.path.insert(0, str(ROOT / "patcher"))
    import linux
    if hasattr(linux, "DATA_NAMES"):   # the runtime's own files have the same names everywhere
        names = [*linux.OURS_FILES, *linux.DATA_NAMES, *linux.DATA_FOLDERS]
        # Only the Windows writer uses a GUID. Linux uses mkstemp next to the named file.
        assert [n for n in DATA if not any(fnmatch.fnmatchcase(example(n), p) for p in names)] == [".cinder-save-<guid>.tmp"]


def test_the_script_leaves_app_before_it_deletes():
    """Cinder.exe starts it in app (check_update), and Windows deletes no folder that is a program's current one."""
    body = PS[PS.index("\nfunction Remove-Cinder {"):]
    body = body[:body.index("\n}\n")]
    assert 0 < body.index("[Environment]::CurrentDirectory = [Environment]::SystemDirectory") < body.index("Remove-Item")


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
    assert "-notin (Join-Path $script:CinderHome 'builds'), " in ps[:ps.index("\n}\n")]
    assert "builds_dir()" in cpp[:cpp.index("\n}\n")] and "is_build_name(" in cpp[:cpp.index("\n}\n")]


def test_the_marker_stays_with_what_else_is_there():
    """The script's uninstall and then the exe's look at the same folder: the second one must still know it."""
    ps = PS[PS.index("function Remove-OwnedPhoenix("):]
    assert "$e.Name -eq '.cinder-phoenix' -and -not $DryRun -and @(Get-ChildItem -LiteralPath $Folder -Force).Count -gt 1) { continue }" in ps[:ps.index("\n}\n")]
    assert "if (stuck.size() == before && phoenix.all().size() == 1) {" in CPP


def test_an_installer_that_cannot_be_moved_stops_first():
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert cpp.index("Nothing was changed. Close other") < cpp.index("stop_cinder_watcher()") < cpp.index("undo_script_install(")
    assert "-Recurse" not in cpp, "the helper deletes one file"


def body(text, start):
    text = text[text.index(start):]
    return text[:text.index("\n}\n")]


def test_the_name_of_a_file_never_deletes_a_folder():
    folders = ("userplugins", "themes", "plugin-types", "plugin-builds", "plugin-data", "userplugins-removed")
    assert all(n in DATA for n in folders)
    assert "$CinderDataFolders = " + ", ".join(f"'{n}'" for n in folders) in PS and "$e.PSIsContainer -ne ($e.Name -in $CinderDataFolders)" in PS
    assert "kDataFolders[] = {" + ", ".join(f'L"{n}"' for n in folders) + "};" in CPP
    assert "return e.folder() == std::any_of(std::begin(kDataFolders)," in body(CPP, "bool is_data(const Entry& e) {")
    does = body(CPP, "std::wstring do_uninstall(bool purge, bool discord_goes) {")
    assert "if (is_data(e)) { if (purge) gone(held, e); }" in does and does.count("is_data(") == 1


def test_names_are_compared_as_windows_does():
    """Whatever the case: a folder called Themes is the one that is called themes."""
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert re.findall(r"\b(?:name|part|entry)\b [!=]= L?\"", cpp) == [] and cpp.count("same_name(") >= 10


def test_a_link_is_removed_and_never_followed():
    """Both delete a link by the list of its folder, open nothing through one, and hold every folder they go into."""
    assert "SHFileOperation" not in CPP
    for start in ("bool remove_tree(const OpenFolder& in, const Entry& e) {", "bool remove_ours("):
        assert "if (!e.folder() || e.link()) return erase(in, e);" in CPP[CPP.index(start):][:400]
    held = CPP[CPP.index("    OpenFolder(const OpenFolder& in, const Entry& e"):CPP.index("    OpenFolder(const OpenFolder&) = delete;")]
    assert "FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr" in held and "FILE_SHARE_DELETE" not in held
    assert "FILE_FLAG_OPEN_REPARSE_POINT" in held and 'real == in.real + L"\\\\" + e.name' in held and "halt(path);" in held
    one = CPP[CPP.index("bool erase(const OpenFolder& in, const Entry& e) {"):]
    one = one[:one.index("\n}\n")]
    assert "FILE_FLAG_OPEN_REPARSE_POINT" in one and 'final_path(h) == in.real + L"\\\\" + e.name' in one and "if (!same) halt(path);" in one
    # what isn't in Cinder's folder, or is a file that the program itself just made or is about to write (write_file)
    assert set(re.findall(r"(?:DeleteFileW|RemoveDirectoryW)\(([^;]+?)\)[;) ]", CPP)) == {"desk.c_str(", "lnk.c_str(", "(cinder_home(", "raw(home).c_str(", "tmp.c_str(", "copy.c_str(", "path.c_str(", "news"}
    assert re.findall(r'DeleteFileW\(\(cinder_home\(\) \+ L"([^"]+)', CPP) == [r"\\progress.txt", r"\\progress-detail.txt"]
    ps = PS[PS.index("function Do-Uninstall {"):PS.index("# ===================================================================== Discord update check")]
    assert [x for x in re.findall(r"Remove-Item [^;}]+-Recurse", ps) if "$script:UninstallKey" not in x] == []
    assert "if (!e.Folder || e.Link) { if (!top.Erase(e)" in ps and 'Real == top.Real + "\\\\" + e.Name' in ps and 'Final(h) == Real + "\\\\" + e.Name' in ps
    assert "ShareReadWrite, IntPtr.Zero, Existing, flags" in ps and ps.count("Backup | NoFollow") == 4


def test_nothing_goes_on_once_something_changed_underneath():
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert cpp.count("return stopped();") == 2 and cpp.index("return stopped();") < cpp.index("RegDelete")
    assert "if (halted.empty() && stuck.empty()) stuck = remove_entry(held);" in cpp
    assert CPP.count("if (!in.open() || !halted.empty()) return false;") == 1
    ps = PS[PS.index("public static class CinderRemover2 {"):PS.index("function Linked-Elsewhere")]
    assert "if (!Open || halted != null) return false;" in ps and "if (halted != null) throw" in ps and ps.count("  Stop();") == 2


def test_install_and_uninstall_look_where_cinders_folder_is():
    for start in ("std::wstring install_app(bool desktop) {", "std::wstring do_uninstall(bool purge, bool discord_goes) {"):
        does = CPP[CPP.index(start):]
        assert does.index("check_home(") < min(does.index(w) for w in ("make_dirs(", "CopyFileW(", "MoveFileExW(", "exists("))
    assert "if (!home_known())" in CPP[CPP.index("std::wstring check_home("):][:200]
    ps = body(PS, "function Main {")
    look = ps.index("$script:Away = Linked-Elsewhere -Install:(-not $Uninstall)")
    assert ps.index("Init-Paths") < ps.index("if (-not $DryRun) { Start-Remover }") < look < min(ps.index(w) for w in ("New-Item", "App-Leftovers", "Detect-System", "Do-Install"))
    assert "if ($script:Away) { return }" in body(PS, "function App-Leftovers {")[:80]


def test_what_was_checked_is_what_is_emptied():
    """Both hold Cinder's folder while they look at it, and nothing is deleted in another one that has its path later."""
    install, uninstall = body(CPP, "std::wstring install_app(bool desktop) {"), body(CPP, "std::wstring do_uninstall(bool purge, bool discord_goes) {")
    assert install.index("OpenFolder home(cinder_home());") < install.index("check_home(true, home, &elsewhere)") < install.index("auto clear")
    assert install.index("final_path(cinder_home()) != home.real") < min(install.index("MoveFileExW("), install.index("rename_in(home"))
    assert uninstall.index('OpenFolder held(home_known() ? cinder_home() : L"");') < uninstall.index("check_home(false, held, &elsewhere)")
    assert "OpenFolder held" not in uninstall.split("check_home(", 1)[1] and "if (!own) held.close();" in uninstall
    assert "final_path(home) != held.real" in uninstall[uninstall.index("auto back_in_app"):][:300]
    check = body(CPP, "std::wstring check_home(")
    assert "dir->real" in check and "final_path(" not in check   # (the folder that is held, not what its path leads to now)
    top = PS[PS.index("public Folder(string top) {"):PS.index("public Folder(Folder top, Entry e, bool delete) {")]
    assert 'if (!known) seen[Path] = Id + " " + Real;' in top and 'else if (was != Id + " " + Real) { halted = Path; Dispose(); }' in top
    assert "if (!Open) { if (Gone && known) halted = Path; return; }" in top
    # the script deletes in Cinder's folder in no other way than through that class (shortcuts, its own temp folder and registry key aside)
    parts = [PS[PS.index(a):PS.index(b)] for a, b in (("function Install-Phoenix(", "function New-Shortcut("), ("function Remove-OwnedPhoenix(", "function Do-CheckUpdate {"))]
    assert sorted(set(re.findall(r"Remove-Item -LiteralPath (\S+)", "".join(parts)))) == ["$l", "$script:UninstallKey"]
    assert sorted(re.findall(r"Remove-Item -LiteralPath (\S+) -Recurse", PS)) == ["$script:UninstallKey", "$script:Work", "$stage"]


def test_the_installer_looks_for_discord_again_before_it_replaces_anything():
    """A folder that is there but can't be opened counts as one with Discord's app in it."""
    cpp = body(CPP, "std::wstring install_app(bool desktop) {")
    assert "if (!dir.gone() && (!dir.open() || has_phoenix(dir)))" in cpp and cpp.count("wrong = discord_in_app();") == 2
    first, again = (m.start() for m in re.finditer(re.escape("wrong = discord_in_app();"), cpp))
    assert first < cpp.index('clear(L"app.setup");') < cpp.index("remember_phoenix(&big))") < again < cpp.index("set_aside(home, away)") < cpp.index("MoveFileExW(exe_in_app")


def test_an_install_stops_at_a_discord_for_arm_before_it_asks_or_closes_anything():
    """The window's. (install.ps1 stops too: a release without files for it says so. Which programs are for ARM: installer/tests/pe_test.cpp.)"""
    does = body(CPP, "void start(bool install) {")
    stop = does.index("if (install && discord_is_arm(S.channel)) {")
    assert does.index("if (install && S.phoenix.empty()) {") < stop < min(does.index(x) for x in ("MessageBoxW(", "close_cinder_discord()", "S.busy = true", "CreateThread("))
    said = does[stop:does.index("\n    }\n", stop)]
    assert "Nothing was changed." in said and "S.status_error = true;" in said and said.rstrip().endswith("return;")


def test_a_new_start_forgets_a_running_setup_only_once_it_was_stopped():
    """A setup that an install left in the background starts the watcher when it ends. A Repair or Uninstall that ends before it
    stopped anything must not take that away."""
    assert "S.setup[S.channel] = 0" not in body(CPP, "void start(bool install) {")
    assert "setup_stopped = false;" in body(CPP, "DWORD WINAPI worker(LPVOID p) {").split("do_install(")[0]
    stop = body(CPP, "bool stop_cinder_watcher() {")
    assert stop.index("stop_cinder_processes()") < stop.index('setup_stopped = !lock_held(L"launcher.lock");')
    proc = body(CPP, "LRESULT CALLBACK wnd_proc(")
    done, ended = proc[proc.index("case kMsgDone: {"):proc.index("case kMsgSetup: {")], proc[proc.index("case kMsgSetup: {"):]
    assert done.index("if (wp || setup_stopped) S.setup[S.channel] = (int)wp;") < done.index("PostMessageW(w, kMsgSetup, 1, e)")
    assert ended.index("ended_meanwhile.push_back(lp);") < ended.index("start_watcher(")
    # only what ends with kMsgDone, which empties that list: "Get Cinder X" makes the window busy too
    assert "if (S.busy && !newest::O.fetching) {" in ended
    # it works in that install's folders, and the Cinder from before goes only when the new one is ready
    assert ended.index("std::exchange(S.channel, e.channel)") < ended.index("start_watcher(") < ended.index("install_done(e.before)") < ended.index("S.channel = shown;")
    assert "if (is_ready(e.code) && (e.code == 8 || e.before.watched)) start_watcher(" in ended and ended.count("way_back(e.before, ") == 2
    # one that ended by itself just before is forgotten too: where nothing was replaced, its watcher starts
    does = body(CPP, "std::wstring install_app(bool desktop) {")
    assert does.index("bool watched = stop_cinder_watcher() || S.setup[S.channel];") < does.index("auto watch_again = [&] { if (watched ")


def test_a_discord_in_builds_is_named_before_anything_is_changed():
    """The launcher does not build with one (buildinfo.overlap), so both installers say to move it."""
    does = body(PS, "function Do-Install {")
    assert does.index("Find-Phoenix") < does.index("Assert-NotInBuilds") < does.index("Download-Step")
    cpp = body(CPP, "std::wstring install_app(bool desktop) {")
    assert cpp.index("final_path(builds_dir())") < cpp.index("make_dirs(") and "with -Phoenix and its new place" in cpp


def test_check_update_looks_for_discord_before_it_saves():
    does = body(PS, "function Do-CheckUpdate {")
    here = does.index("if (Discord-InTheWay) { return }")   # (before it only the Discord that runs already gets its permission)
    assert does.index("$by = Allowed-By $target") < here < min(does.index(x) for x in ("$cfg['paused'] = $target", "Allow $target", "Get-NewDiscord", "Do-Install"))
    assert "if ($Gui) { Gui-Note $why } else { Say $why }" in body(PS, "function Discord-InTheWay {")


def test_files_in_app_that_are_not_cinders_are_moved_and_never_deleted():
    """The installers and the self-update: an old copy of app is never deleted as a whole."""
    assert updater.KEPT == "kept-files" and updater.KEPT not in DIRS + APPS + FILES + DATA
    assert list(updater.APP_FILES) == APP_FILES
    cpp = body(CPP, "std::wstring install_app(bool desktop) {")
    assert set(re.findall(r'clear\(L"([^"]+)"\)', cpp)) == {"app.setup", "app.new"} and "clear(d)" not in cpp
    aside = body(CPP, "bool set_aside(const OpenFolder& home, const std::wstring& name) {")
    assert "remove_tree(" not in aside and "remove_ours(" not in aside and "raw(to).c_str(), 0)" in aside
    assert "set_aside(home, d)" not in cpp and "said += kept_text();" in body(CPP, "std::wstring do_install(bool desktop) {")   # (what stays is said)
    assert PS.count("foreach ($k in Kept-Lines)") == 2 and "if ($result -ne 'ok') { foreach ($k in Kept-Lines)" in PS   # (also when the setup for Discord fails)
    assert "$script:KeptStill += $Folder" in body(PS, "function Clear-OldCopy(") and "Clear-OldCopy $f" in body(PS, "function Put-App(")
    ps = body(PS, "function Put-App(")
    assert "Remove-Whole $old" not in ps and "Remove-Unused $f" not in ps
    assert not re.search("Remove-(Item|Ours|Whole|Tree|Unused)", body(PS, "function Set-Aside("))
    py = (ROOT / "launcher/updater.py").read_text(encoding="utf-8")
    assert not re.search(r"rmtree\((paths\.(app|prev)|bad)\b", py) and "rmtree" not in body(py.replace("\n\n\n", "\n}\n"), "def set_aside(")
    for text in (body(CPP, "std::wstring do_uninstall(bool purge, bool discord_goes) {"), body(PS, "function Remove-Cinder {")):
        assert "kept-files" in text   # (it is named)


def test_an_uninstall_says_what_it_really_deletes():
    """A linked folder: only the link goes. PTB and Canary: only the files with Cinder's names. And launcher.json always goes."""
    note = body(PS, "function Data-Note {")
    assert note.index("if ($script:Away) { return") < note.index("$Purge")
    ask = body(CPP, "void start(bool install) {")
    assert ask.index("check_home(false") < ask.index("if (!elsewhere.empty())") < ask.index("kept::downloaded(") < ask.index("MessageBoxW(S.wnd, ask")
    # The copy of Discord goes only when the question names it, and never what a link leads to. Without "delete my data" that is only
    # the one that stands in for Discord's own app (kept.h stands_in, kept_test).
    assert "if (!install && elsewhere.empty() && (S.purge || kept::stands_in(" in ask
    assert re.findall(r"discord_goes = [^;]+;", ask) == ["discord_goes = false;", "discord_goes = kept::goes(d, cinder_home());"]
    assert 'if (discord_goes) ask += L"\\n\\nThis also deletes the Discord app that Cinder downloaded:\\n" + d.folder' in ask
    assert 'else if (S.purge && !d.folder.empty()) ask += L"\\n\\nThe Discord app that Cinder downloaded stays:' in ask
    assert "new Job{install, install ? desktop : S.purge, discord_goes, choice}" in ask
    does = body(CPP, "std::wstring do_uninstall(bool purge, bool discord_goes) {")
    assert "if (!own) held.close();" in does and "if (purge || discord_goes) {" in does and "if (!discord_goes) {" in does
    for text in (PS, CPP):
        assert "also delete its folder" not in text and "and its own folder'" not in text
        assert "What you chose about updates, a pause and" in text
    assert "launcher.json" in FILES


def test_each_run_of_the_script_starts_afresh():
    """With irm | iex the class stays in the session."""
    assert "public static void Start() { halted = null; seen.Clear(); }" in PS
    does = body(PS, "function Do-Uninstall {")
    assert does.index("if (-not $DryRun) { Start-Remover }") < does.index("Linked-Elsewhere")
    assert set(re.findall(r"CinderRemover\w*", PS)) == {"CinderRemover2"}
    load = PS[PS.index("function Load-Remover {"):PS.index("function Linked-Elsewhere(")]
    assert "} catch {" in load and "Nothing was changed" in load and "choose Uninstall" in load


def test_a_relative_dir_is_made_a_full_path_once():
    def uses(text):
        return len(re.findall(r"\$Dir\b", re.sub(r"(?m)#.*$", "", text)))
    paths = body(PS, "function Init-Paths {")
    assert "$script:OwnDir = $(if ($Dir) { Full-Path $Dir })" in paths
    assert uses(paths) == uses(PS[PS.index("function Init-Paths {"):PS.index("Export-ModuleMember")]) == 4
    assert "@($script:Record, 'phoenix_owned'), @($script:LCfg, 'source')" in body(PS, "function Detect-System {")
    assert "$p = Full-Path $Phoenix" in PS and "GetUnresolvedProviderPathFromPSPath" in body(PS, "function Full-Path(")
    assert "if (!IsFull(top)) throw new ArgumentException(" in PS


def test_an_install_takes_a_folder_with_what_an_uninstall_leaves():
    """The same names in both, and only for an install."""
    left = ps_list("CinderLeft")
    assert left == cpp_list("kLeftDirs") and {"phoenix", "takeover", "kept-files", "ptb", "canary"} < set(left)
    assert "(install && holds_settings(*dir))" in body(CPP, "std::wstring check_home(")
    assert "($Install -and (Holds-Settings $at))" in body(PS, "function Linked-Elsewhere(")
    cpp, ps = body(CPP, "bool holds_settings(const OpenFolder& dir) {"), body(PS, "function Holds-Settings(")
    for n in ("cindercore.log", "vpcore.log", "install.json", "install.ps1"):
        assert f'L"{n}"' in cpp and f"'{n}'" in ps
    files = [re.findall(r'L"([^"]+)"', body(CPP, "bool holds_cinder(")), re.findall(r"'([^']+)'", body(PS, "function Holds-Cinder("))]
    assert [n.replace("\\\\", "\\").lstrip("\\") for n in files[0]] == files[1] and len(files[1]) == 4


def test_an_install_moves_nothing_into_a_folder_that_stayed():
    """Remove-Ours keeps a copy of Discord's app. Moved to a folder that is there, the new one would end up in it."""
    for start, order in (("function Put-App(", ["Linked-Elsewhere -Install", "Remove-Whole $new", "Copy-Item -LiteralPath $stage $new -Recurse", "Set-Aside $old",
                                                "Move-Whole $script:AppDir $old", "Move-Whole $new $script:AppDir", "Clear-OldCopy $f"]),
                         ("function Install-Phoenix(", ["(Get-Place $target).Dispose()", "'.cinder-phoenix'", "Remove-Whole $dest $target", "Remove-Whole $part $target",
                                                       "[IO.File]::WriteAllText((Join-Path $target '.cinder-phoenix')", "Move-Item -LiteralPath $un $part", "Move-Whole $part $dest", "Remove-OldBuilds $target "])):
        at = [body(PS, start).index(x) for x in order]
        assert at == sorted(at), start
    assert "Remove-Unused $old $Target" in body(PS, "function Remove-OldBuilds(")
    assert "if (Is-There $Path) { throw " in body(PS, "function Remove-Whole(")
    assert "if ([CinderRemover2]::Halted) { throw }" in body(PS, "function Remove-Unused(")   # (what changed meanwhile is never passed over)


def test_a_folder_gets_its_new_name_in_one_step():
    """Move-Item goes on file by file when a file in the folder is open, and stops halfway. It is only for single files, and for
    a download that comes from another drive."""
    assert sorted(re.findall(r"Move-Item (-.+?)(?: -Force)?(?:;|\n)", PS)) == ["-LiteralPath $new $To", "-LiteralPath $un $part", "-LiteralPath ($Path + '.new') $Path"]
    move = body(PS, "function Move-Whole(")
    assert move.index("Split-Path $From") < move.index("Is-There $To") < move.index("[IO.Directory]::Move(")


def test_both_know_a_link_by_the_list_and_look_at_nothing_behind_it():
    """Also when a copy of Discord's app is behind it: the search for one doesn't go through links either."""
    assert "if (!e.folder() || e.link()) continue;" in body(CPP, "bool has_phoenix(const OpenFolder& dir) {")
    assert "if (!e.folder() || e.link()) return erase(in, e);" in body(CPP, "bool remove_ours(")
    assert "gone_ = !e.folder() || e.link();\n        if (gone_" in CPP
    ps = PS[PS.index("static bool HasDiscord(Folder dir) {"):PS.index("public static string[] Remove(")]
    assert "if (!e.Folder || e.Link) continue;" in ps and "if (!e.Folder || e.Link) { if (!top.Erase(e)" in ps
    has = body(PS, "function Has-Phoenix(")
    assert has.index("if (Is-Link $Folder) { return $false }") < has.index("if (Is-Phoenix $Folder)")


def test_an_older_script_is_not_started():
    """It would delete Cinder's folders as a whole. This one says what it keeps, so it is."""
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert "readable && !old_script && (" in cpp and cpp.count("undo_script_install(") == 1
    assert ".cinder-keep" in PS


def test_nothing_is_deleted_without_a_name():
    """Both delete by these lists only: with purge too there is no "everything else in the folder", and a
    backup that was not given back keeps its folder."""
    assert "takeover" not in DIRS
    ps = PS[PS.index("function Remove-Cinder {"):]
    ps = ps[:ps.index("\n}\n")]
    for block in ps.split("foreach ($e in ")[1:]:
        assert re.search(r"if \(-not \(Is-CinderName \$e\.Name \$Cinder(Files|Data)\)\)", re.split("Remove-(?:Item|Tree|Ours)", block)[0]), block
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert cpp.index("give_back()") < cpp.index("RegDelete") < cpp.index("remove_named(held")
    assert "if (takeover.folder()) erase(held, takeover);" in cpp and "remove_tree(" not in cpp
    # the script's exit code, whatever it is, comes before anything that deletes
    assert "script ? L" in cpp[:cpp.index("RegDelete")]


def test_no_folder_goes_as_a_whole_unseen():
    """A Discord that stays can be anywhere in Cinder's folder (install.ps1 -Dir)."""
    ps = PS[PS.index("function Remove-Cinder {"):]
    ps = ps[:ps.index("\n}\n")]
    assert "-Recurse" not in ps and ps.count("Remove-Tree ") == 1 and "foreach ($d in $CinderDirs) { Remove-Named $d }" in ps
    tree = PS[PS.index("function Remove-Tree("):]
    assert "if (-not (Has-Phoenix $Folder)) { Act \"remove $Folder\" { Remove-Ours $Folder }; return }" in tree
    assert "bool has = look && HasDiscord(dir);" in tree
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert "remove_tree(" not in cpp and "!remove_ours(in, e, &discords)" in cpp
    ours = CPP[CPP.index("bool remove_ours("):]
    assert "if (!has_phoenix(dir)) return remove_all(dir);" in ours[:ours.index("\n}\n")]


def test_only_cinders_names_go_in_its_own_folders():
    """The same names in both, and the ones that the launcher and the patcher give (updater._stage_entry, update.py)."""
    ps = PS[PS.index("function Is-OursIn("):]
    ps = ps[:ps.index("\n}\n")]
    cpp = CPP[CPP.index("bool is_ours_in("):]
    cpp = cpp[:cpp.index("\n}\n")]
    release = [re.search(r"-cmatch '([^']+)'", ps[ps.index("$In -eq 'updates'"):])[1].replace(r"\z", r"\Z"), re.search(r'LR"\((.+)\)"\)', cpp[cpp.index('in == L"updates"'):])[1]]
    for rule in release:
        ours = re.compile(rule, re.A).fullmatch
        assert [n for n in ("0.15.0", "0.15.0+abc.1", "1.2.3-rc.1", ".new-0.15.0", ".old-0.15.0", "0.15.0.new", "0.15.0.old") if not ours(n)] == [], rule
        assert [n for n in ("only in the record", "my notes", "0.15", "0.15.0 copy", "0.15.0.bak", "v0.15.0", ".new-mine", "") if ours(n)] == [], rule
    names = [set(re.findall(r"'([^']+)'", ps[ps.index("if ($Folder)"):])), set(re.findall(r'L"([^"]+)"', cpp[cpp.index("folders = "):]))]
    assert names[0] == names[1] == {"_internal", "licenses", "Cinder.exe", "cindercore.dll", "vpcore.dll", "version.txt", "VERSION", "CinderInstaller.exe", "install-unfinished", "LICENSE",
                                    "THIRD_PARTY_NOTICES.md", "cinder-files.txt"}


def test_a_sign_in_entry_goes_only_when_it_is_cinders():
    """Any program can have an entry with that name: all four places compare what it starts."""
    discord = body(CPP, "void startup_to_discord(bool last) {")
    assert CPP.replace(discord, "").count("RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, ") == CPP.count("has_sign_in_entry() ? RegDeleteKeyValueW(") + CPP.count("if (has_sign_in_entry()) RegDeleteKeyValueW(") == 2
    assert discord.index("if (ours(name, flags)) {") < discord.index("RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, name") < discord.index("if (!ours(kNew, flags_new)) return;") < discord.index("RegDeleteKeyValueW(HKEY_CURRENT_USER, kRunKey, kNew)")
    new = PS[PS.index('\n# "Discord (GPUI)": the entry'):PS.index("\n# Mode Replace: Discord's shortcuts and discord:// open Cinder")]
    assert re.findall(r"Get-RegValue \$script:RunKey [^)\s]+", PS.replace(new, "")) == (
        ["Get-RegValue $script:RunKey $script:LnkName", "Get-RegValue $script:RunKey 'Discord'",
         "Get-RegValue $script:RunKey $script:LnkName", "Get-RegValue $script:RunKey $w.name"] + ["Get-RegValue $script:RunKey 'Discord'"] * 2
    )
    assert new.count("Remove-ItemProperty") == new.count("Set-ItemProperty") == 1 and "if ((Get-RegValue $script:RunKey $Name) -cne $Now) { return }" in new
    assert "-not (Startup-InCinder $new)) { return }" in new and "if ($now -is [string] -and (Startup-InCinder $now)) {" in new
    startup = PS[PS.index("function Set-DiscordStartup"):PS.index(new)]
    assert "Remove-ItemProperty" not in startup and "New-Item" not in startup
    assert "if ((Get-RegValue $script:RunKey 'Discord') -ceq $now)" in startup
    assert "(Discord-StartupCommand $next) -ine $now" in startup
    assert PS.count("if ($null -ne (Get-SignInEntry)) { Act") == 2 and "run = (Get-SignInEntry);" in PS


def test_what_the_patcher_keeps_beside_the_builds_goes():
    """The cache of a scan and the patch maps from the server, each only at its place, as a file with exactly that name."""
    sys.path.insert(0, str(ROOT / "patcher"))
    import mapapply
    sources = {f: (ROOT / f).read_text(encoding="utf-8") for f in ("patcher/update.py", "launcher/cinder.py")}
    names = {n for s in sources.values() for n in re.findall(r'join\((?:a\.)?(?:out|DEFAULT_OUT), "([^"]+)"', s)}
    assert names == {"symbols-cache.json", "maps", "gate"}   # a new one belongs into both uninstallers
    assert 'tmp = f"{path}.{os.getpid()}.tmp"' in sources["patcher/update.py"] and "os.path.join(cache_dir, map_name(" in Path(mapapply.__file__).read_text(encoding="utf-8")
    assert "tempfile.mkstemp(dir=os.path.dirname(path) or \".\")" in Path(mapapply.__file__).read_text(encoding="utf-8")
    ps, cpp = body(PS, "function Is-OursIn("), body(CPP, "bool is_ours_in(")
    for pattern, ours, theirs in (
            ("symbols-cache", ["symbols-cache.json", "symbols-cache.json.7.tmp", "symbols-cache.json.4294967295.tmp"],
             ["symbols-cache.json.bak", "symbols-cache.json.tmp", "symbols-cache.json.0.tmp", "symbols-cache.json.mine.tmp", "my symbols-cache.json", "symbols-cache", "symbols-cacheXjson"]),
            ("(stable|ptb|canary)", [mapapply.map_name({"channel": c, "platform": "win", "arch": "x64", "build": "2.0.9"}) for c in ("stable", "ptb", "canary")] + ["tmpab_12xyz"],
             ["index.json", "notes.json", "stable-win-x64-2.0.9.json.bak", "stable-win-x64-mine.json", "my-win-x64-2.0.9.json", "stable-win-x64-2.0.9", "stable-linux-x64-2.0.9.json", "tmp", "tmp-notes.txt", "tmpab_12xyz.txt"])):
        rules = [re.search(r"-cmatch '\\A(" + re.escape(pattern) + r".+?)\\z'", ps)[1].replace(r"\z|\A", "|"), re.search(r'LR"\((' + re.escape(pattern) + r'.+?)\)"\)', cpp)[1]]
        assert rules[0] == rules[1]
        assert [n for n in ours if not re.fullmatch(rules[0], n, re.A)] == [] and [n for n in theirs if re.fullmatch(rules[0], n, re.A)] == []
    # only files, and maps and gate are never deleted as a whole; the builds in gate make no Discord of it
    assert "if (-not $Folder) { return $Name -cmatch '\\Asymbols" in ps and "if ($In -in 'builds\\maps', 'builds\\gate\\maps') { return -not $Folder -and " in ps
    assert ": std::regex_match(name, cache);" in cpp and "return !folder && std::regex_match(name, map);" in cpp
    assert 'one.name == L"maps" || one.name == L"gate" ? remove_named(dir, one.name, kept, theirs) : remove_ours(dir, one, kept)' in body(CPP, "bool remove_named(")
    named = body(PS, "function Remove-Named(")
    assert named.index("$e.Name -in 'maps', 'gate') { Remove-Named") < named.index("{ Remove-Tree $path }")
    assert "-notin (Join-Path $script:CinderHome 'builds'), (Join-Path $script:CinderHome 'builds\\gate') -and" in body(PS, "function Is-Phoenix(")
    assert 'same_name(dir.path, builds_dir() + L"\\\\gate")' in body(CPP, "bool is_phoenix(const OpenFolder& dir) {")


def test_a_file_the_script_was_still_writing_is_removed():
    assert "[IO.File]::WriteAllText($Path + '.new'" in body(PS, "function Save-Json(")
    paths = set(re.findall(r"(?<!function )Save-Json (\(Join-Path \$script:CinderHome '[^']+'\)|\S+)", PS))
    names = {"$script:LauncherCfg": "launcher.json", "$script:RecordPath": "install.json"}
    names = {names.get(p) or re.search(r"'([^']+)'", p)[1] for p in paths}
    assert names == {"launcher.json", "install.json", "update-request.json"} and all(gone(n + ".new") for n in names)


def test_a_test_that_copies_functions_of_the_script_notices_a_missing_one():
    """install/tests/copied.ps1. Not needed where all of them are copied."""
    took = {}
    for f in [*(ROOT / "install/tests").glob("*.ps1"), *(ROOT / f"launcher/tests/test_uninstall_{n}.py" for n in ("app", "matching"))]:
        text = f.read_text(encoding="utf-8-sig")
        # The scan report tests copy their own pure helpers from check_defender.ps1, and one test those of run_windows.ps1.
        if f.name != "test_run_windows.ps1" and "install.ps1" in text.lower() and re.search(r"FunctionDefinitionAst\] -and \$\w+\.Name -eq", text):
            took[f.name] = text
    assert len(took) == 17 and "test_discord_startup.ps1" in took
    for name, text in took.items():
        at = text.find("copied.ps1'); . ([scriptblock]::Create((Not-Copied $ast)))")
        assert 0 < at < text.index("FunctionDefinitionAst]"), name


def test_a_recorded_download_is_marked_before_anything_goes():
    ps = PS[PS.index("function Remove-Cinder {"):]
    assert ps.index("{ Mark-Recorded $script:CinderHome }") < ps.index("Act ")
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    assert cpp.index("mark_recorded(home)") < cpp.index("CopyFileW(") < cpp.index("ReplaceFileW(") < cpp.index("MoveFileExW(") < cpp.index("undo_script_install(")
    assert PS.count("'.cinder-keep'") == 1 and PS.count('\\.cinder-keep"') == 2 and CPP.count('\\.cinder-keep"') == 2


def test_the_exe_writes_the_settings_when_nothing_else_does():
    """install_app: looked at before anything is unpacked or stopped, written after the watcher is stopped and before
    anything is replaced. The pause ends once the new files are in place."""
    cpp = CPP[CPP.index("std::wstring install_app(bool desktop) {"):]
    cpp = cpp[:cpp.index("\n}\n")]
    steps = ["remember_phoenix(&big, true)", "find_phoenix(S.channel, cfg)", "unpack(fresh", "stop_cinder_watcher()", "remember_phoenix(&big))",
             "set_aside(home, away)", 'rename_in(home, L"app", away)', 'rename_in(home, L"app.setup", L"app")', 'old_copy_goes(home, L"app.old")', "end_pause()", "--build-only"]
    at = [cpp.index(s) for s in steps]
    assert at == sorted(at), dict(zip(steps, at))


def test_the_uninstall_entry_goes_last():
    """A file in use can stop an uninstall halfway: Windows' settings must still offer it then, with the
    record and the program it starts."""
    ps = PS[PS.index("function Remove-UninstallEntry {"):]
    ps = ps[:ps.index("\n}\n")]
    assert ps.index("{ Remove-Ours $json }") < ps.index("{ Remove-Item -LiteralPath $script:UninstallKey") < ps.index("{ Remove-Ours $ps }")
    # (a failed install takes back the one it made, and only when there was none before)
    undo = body(PS, "function Undo-Install(")
    assert undo.count("Remove-Item -LiteralPath $script:UninstallKey") == 1 and "Remove-Item -LiteralPath $script:UninstallKey" not in PS.replace(ps, "").replace(undo, "")
    assert undo.index("if ($null -eq $Was.entry) {") < undo.index("Remove-Item -LiteralPath $script:UninstallKey") < undo.index("} else {", undo.index("if ($null -eq $Was.entry) {"))
    steps = PS[PS.index("function Do-Uninstall {"):]
    assert steps.index("Run-Step $sRm") < steps.index("Run-Step $sPx") < steps.index("Run-Step $sLast { Remove-UninstallEntry }") < steps.index("End-Plan")
    last = CPP[CPP.index("std::wstring remove_entry("):]
    last = last[:last.index("\n}\n")]
    assert last.index('delete_files(home, L"install.json")') < last.index("RegDeleteKeyW(HKEY_CURRENT_USER, key") < last.index('delete_files(home, L"install.ps1")')
    assert "RegDeleteKeyW(HKEY_CURRENT_USER, uninstall_key()" not in CPP
    cpp = CPP[CPP.index("std::wstring do_uninstall(bool purge, bool discord_goes) {"):CPP.index("struct Job {")]
    entry = cpp.index("stuck = remove_entry(held)")
    # after it only the program that the entry started, and a failure there is told too
    assert re.findall(r"gone\w*\([^;]*;", cpp[entry:]) == ["gone_file(in, path_leaf(entry_exe));"]
    assert entry < cpp.index("gone_file(in, path_leaf(entry_exe))") < cpp.index("if (!stuck.empty()) {\n        back_in_app()")
    assert len(re.findall(r"(?<!stuck \+= )delete_files\(|(?<!if \(!)remove_(?:tree|ours)\(", cpp)) == 0, "a delete whose failure nobody hears of"
    assert "remove_tree(" not in cpp[entry:] and "remove_ours(" not in cpp[entry:] and "delete_files(" not in cpp[entry:]


def test_the_last_files_helper_needs_no_module():
    """For a command of a module PowerShell first looks through all modules that are installed, which can take it most of a minute."""
    helper = CPP[CPP.index("std::wstring helper = "):CPP.index("std::wstring cmd = ", CPP.index("std::wstring helper = "))]
    assert "::Delete(" in helper and "WaitForExit()" in helper
    assert re.findall(r"\b[A-Za-z]+-[A-Z]\w+", helper) == []


def gone(name, purge=False):
    return is_name(name, [*FILES, *DIRS, *APPS, "install.json", "install.ps1", *(DATA if purge else ())])


def test_every_file_of_the_updater_and_launcher_is_removed():
    paths = updater.Paths("home")
    names = {os.path.basename(v) for k, v in vars(paths).items() if k != "home"}
    src = "".join((ROOT / "launcher" / f).read_text(encoding="utf-8") for f in ("updater.py", "cinder.py"))
    names |= set(re.findall(r'join\((?:CINDER_HOME|paths\.home|os\.path\.dirname\(STATE_PATH\)), "([^"]+)"\)', src))
    names |= {"update.json.lock", "launcher-state.json.lock", "app.new", "app.new-2", "app.setup", "app.failed", "update.json.ab_d3fgh.tmp",
              "launcher-state.ab_d3fgh.tmp", "install.ps1.ab_d3fgh.tmp", "progress.txt.tmp",
              example("update-request.json.<seconds>.<guid>.taking"),
              example("update-request.json.<seconds>.<guid>.taking.<mkstemp>.tmp")}
    assert len(names) > 20
    assert [n for n in sorted(names) if not gone(n)] == ["launcher.log", "phoenix"]   # kept without "purge"; phoenix is Discord's copy


def launcher_files(source):
    """What a file of the launcher names in Cinder's folder, and which of these it writes with updater.write_json."""
    tree = ast.parse(source)

    def text(e, env):
        if isinstance(e, ast.Constant) and isinstance(e.value, str):
            return {e.value}
        if isinstance(e, ast.Call) and ast.unparse(e.func) == "os.path.join" and len(e.args) == 2:
            return text(e.args[1], env) if ast.unparse(e.args[0]) in ("home", "paths.home", "CINDER_HOME", "os.path.dirname(STATE_PATH)") else set()
        return env.get(getattr(e, "id", None) or getattr(e, "attr", None), set())

    def names_in(nodes, env):
        env = {**env}
        for n in nodes:
            for t in n.targets if isinstance(n, ast.Assign) else ():
                pairs = zip(t.elts, n.value.elts) if isinstance(t, ast.Tuple) and isinstance(n.value, ast.Tuple) else [(t, n.value)]
                for to, value in pairs:
                    if key := getattr(to, "id", None) or getattr(to, "attr", None):
                        env[key] = text(value, env)
        return env

    top = names_in(tree.body, {k: {os.path.basename(v)} for k, v in vars(updater.Paths("home")).items() if k != "home"})
    named, written = set(), set()
    for part in tree.body:
        env = names_in(ast.walk(part), top)
        for n in ast.walk(part):
            if isinstance(n, ast.Call):
                named |= text(n, env)
                if ast.unparse(n.func) in ("write_json", "updater.write_json"):
                    written |= text(n.args[0], env)
    return named, written


def test_every_file_cinder_names_in_its_folder_is_in_a_list():
    """Taken from the code of the launcher and the runtime, so a new file there needs its place in both uninstallers."""
    named, written = set(), set()
    for f in [*(ROOT / "launcher").glob("*.py"), ROOT / "patcher/keep.py"]:
        if f.name not in ("cinder_mac.py", "mac_takeover.py"):
            found = launcher_files(f.read_text(encoding="utf-8"))
            named, written = named | found[0], written | found[1]
    assert named >= {"discord-end.json", "discord-request.json", "launcher-state.json", "watch.lock", "update-stage.lock", "progress.txt"}
    assert written >= {"discord-end.json", "launcher.json", "install.json", "update.json", "update-request.json"}
    names = named | {n + ".ab_d3fgh.tmp" for n in written}   # (updater.write_json: tempfile's name beside the file)
    assert 'tempfile.mkstemp(prefix=os.path.basename(path) + ".", suffix=".tmp"' in (ROOT / "launcher/updater.py").read_text(encoding="utf-8")

    sources = {f: f.read_text(encoding="utf-8") for d in ("core", "ui", "plugins") for f in sorted((ROOT / "runtime" / d).rglob("*")) if f.suffix in (".cpp", ".h")}
    # What dev_files.h writes one folder deeper: into plugin-types (dir), userplugins (plugins) and a plugin's own folder there.
    dev = ROOT / "runtime/core/dev_files.h"
    assert 'dir = cinder / "plugin-types"' in sources[dev] and 'plugins = cinder / "userplugins"' in sources[dev]
    assert gone("plugin-types", purge=True)
    for deeper in ('dir / "files.json"', 'plugins / "tsconfig.json"', 'ok = put(p / "tsconfig.json"',
                   'plugins / name / "index.tsx"', 'plugins / name / "tsconfig.json"'):
        assert deeper in sources[dev], deeper
        sources[dev] = sources[dev].replace(deeper, "")
    for deeper in ('folder / ".vscode"', 'folder / "compile_flags.txt"', 'code / "c_cpp_properties.json"'):
        assert deeper in sources[dev], deeper
        sources[dev] = sources[dev].replace(deeper, "")
    # Everything of user plugins with C++ is in a folder of its own.
    own = ROOT / "runtime/core/native_plugins.cpp"
    assert 'plugins.parent_path() / "plugin-builds"' in sources[own] and gone("plugin-builds", purge=True)
    sources[own] = sources[own].replace('g_state->dir() / "running.json"', "")
    del sources[ROOT / "runtime/core/user_native.cpp"]
    src = "".join(sources.values())
    runtime = set(re.findall(r'[\w)] / L?"([\w-]+\.[\w.-]+)"', src))
    puts = set(re.findall(r'(?:write_file_atomic|cinder_file_put)\([\w().]+ / L?"([^"]+)"', src))
    assert runtime >= puts | {"settings.json", "core.lock", "msglog.jsonl"} and puts >= {"discord-request.json", "update-request.json", "datastore.json", "health.json"}
    writer = sources[ROOT / "runtime/core/platform_win.cpp"]
    assert 'name = L".cinder-save-"' in writer and 'name + L".tmp"' in writer and "CoCreateGuid(&id)" in writer
    pending = example(".cinder-save-<guid>.tmp")
    assert gone(pending, purge=True) and not gone(pending)
    for other in (pending + ".mine", pending.replace("0123", "abc"), pending.replace("0123", "ABCD"), "notes.tmp"):
        assert not gone(other, purge=True)
    # Visual Studio owns the version file beside vcvars64.bat. We read it only to locate cl.exe.
    version_file = "Microsoft.VCToolsVersion.default.txt"
    assert 'const auto build = tool.parent_path();' in sources[dev]
    assert f'const auto file = build / "{version_file}";' in sources[dev] and 'std::ifstream(file) >> version' in sources[dev]
    assert src.count(f'"{version_file}"') == 1 and not gone(version_file, purge=True)
    not_written = {"linux.json", "install.sh", "blocked.json", version_file}
    assert not_written <= runtime - puts
    names |= runtime - not_written | {n + ".tmp" for n in puts}   # keep covering older versions
    # The updater also reads the original shortcut backups. Leave any that could not be restored.
    assert "takeover" in named - written and not gone("takeover")
    assert [n for n in sorted(names) if not gone(n, purge=True)] == ["kept-files", "phoenix", "takeover"]


def test_what_cinder_says_about_the_end_of_a_discord_goes_with_and_without_the_data():
    for n in ("discord-end.json", "discord-end.json.ab_d3fgh.tmp", "discord-request.json", "discord-request.json.tmp"):
        assert gone(n) and n not in DATA, n
    assert [n for n in ("discord-end.json.bak", "discord-request.json.mine.tmp", "my discord-end.json") if gone(n, purge=True)] == []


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


def test_the_answers_about_user_plugins_go_with_the_data():
    src = (ROOT / "runtime/core/js.cpp").read_text(encoding="utf-8")
    assert 'parent_path() / "user-plugins.json"' in src
    assert 'parent_path() / "user-plugins-running.json"' in src
    for n in ("user-plugins.json", "user-plugins.json.tmp", "user-plugins-running.json"):
        assert gone(n, purge=True) and not gone(n), n
    assert [n for n in ("user-plugins.json.bak", "user-plugins", "my user-plugins.json") if gone(n, purge=True)] == []


def test_only_the_temporary_name_of_an_interrupted_request_matches():
    name = example("update-request.json.<seconds>.<guid>.taking.<mkstemp>.tmp")
    assert gone(name)
    for other in (name + ".bak", name.replace("ab_d3fgh", "ab_d3fg"), name.replace("ab_d3fgh", "notes"),
                  name.replace("1700000000", "123"), name.replace("01234567", "not-a-guid")):
        assert not gone(other, purge=True)


def test_what_belongs_to_the_user_is_never_matched():
    for n in ("settings.json", "settings.json.bak", "datastore.json", "plugins", "themes", "cindercore.log", "vpcore.log", "launcher.log",
              "launcher.log.1", "ptb", "canary", "phoenix", "map-signing", "update.txt", "install.tmp", "my update.json"):
        assert not gone(n), n
    for n in ("map-signing", "ptb", "canary", "phoenix", "notes.txt", "my settings.json", "settings.json2", "takeover",
              "settings.json.bak", "launcher.json.mine.tmp", "launcher.json.broken-mine", "launcher.json.broken-1000", "vpcore.log.10", "cindercore.log.10", "cindercore.log.user", "datastore.json.bad-mine"):
        assert not gone(n, purge=True), n
    assert all(gone(n, purge=True) for n in ("settings.json", "settings.json.tmp", "userplugins", "themes", "cindercore.log", "cindercore.log.1", "vpcore.log", "launcher.log.1"))


def test_the_tests_that_delete_know_githubs_runners_by_three_things(monkeypatch):
    """GITHUB_ACTIONS alone can be set on any PC, and a runner of one's own sets it too."""
    import only_vm
    said = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted", "USERNAME": "runneradmin"}
    monkeypatch.delenv("CINDER_TEST_VM", raising=False)
    for n, v in said.items():
        monkeypatch.setenv(n, v)
    allowed = only_vm.allowed.__wrapped__   # (without its cache)
    assert allowed()
    for n, v in said.items():
        monkeypatch.setenv(n, "somebody")
        assert not allowed(), n
        monkeypatch.delenv(n)
        assert not allowed(), n
        monkeypatch.setenv(n, v)
    guard = ("if (-not ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted' -and $env:USERNAME -eq 'runneradmin') -and\n"
             "    ((Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or $env:USERNAME -ne 'cinder')) {\n")
    for n in ("uninstall_files", "uninstall_setup", "restore_shortcuts", "download_folder", "swap_recovery", "failed_download", "map_permission", "running_discord"):
        text = (ROOT / f"install/tests/test_{n}.ps1").read_text(encoding="utf-8-sig")
        assert guard in text and all(x.startswith("#") for x in text[:text.index(guard)].splitlines()), n
    for n in ("kept", "newest", "pe", "phoenix", "wait"):
        text = (ROOT / f"installer/tests/{n}_test.cmd").read_text(encoding="utf-8")
        first = [x for x in text.splitlines() if not x.startswith("rem ")][:3]
        assert first == ["@echo off", "setlocal", 'call "%~dp0only_vm.cmd" || exit /b 2'], n
    rule = (ROOT / "installer/tests/only_vm.cmd").read_text(encoding="utf-8")
    assert 'if /i "%GITHUB_ACTIONS%"=="true" if /i "%RUNNER_ENVIRONMENT%"=="github-hosted" if /i "%USERNAME%"=="runneradmin" exit /b 0' in rule


def test_the_window_asks_what_opens_cinder():
    """Two real radio buttons, for stable only, and install.ps1 makes the shortcuts. Screen readers and tests find them by these."""
    assert "constexpr int kChoiceId[2] = {201, 202};" in CPP and "AUTORADIOBUTTON" in CPP
    assert 'L"Replace (suggested): Use Cinder for standard Discord shortcuts and Windows startup if enabled."' in CPP
    assert 'L"Alongside: Cinder gets its own icon, and Discord\'s shortcuts stay as they are."' in CPP
    script = body(CPP, "Icons set_icons(const Choice& c, bool saved) {")
    for option in re.findall(r"-(\w+)", " ".join(re.findall(r'L"([^"]*)"', script))):
        assert re.search(r"\[(?:switch|string)\]\$%s\b" % option, PS), option
    starts = body(CPP, "void start(bool install) {")
    # the box for the desktop counts only where Cinder has its own icon, and an update is one over another version
    assert "desktop = S.desktop && !(stable && S.replace)" in starts and "!S.installed.empty() && S.installed != S.version" in starts
    # only for a Cinder that is ready: install.ps1 refuses one whose install isn't finished
    does = body(CPP, "std::wstring install_app(bool desktop) {")
    assert does.index("install_done(previous)") < does.rindex("add_entries(") < does.index("set_icons(wants, asks)")
    ended = body(CPP, "LRESULT CALLBACK wnd_proc(")
    ended = ended[ended.index("case kMsgSetup: {"):]
    assert ended.index("install_done(e.before)") < ended.index("finisher, f")
    assert "set_icons(f.wants, true)" in body(CPP, "DWORD WINAPI finisher(LPVOID p) {")


def test_powershell_starts_without_the_modules_of_another_one():
    """PowerShell 7 puts its modules in PSModulePath, and Windows PowerShell can't use those. The user's own variable stays."""
    starts = body(CPP, "bool start_powershell(std::wstring cmd, const wchar_t* folder, PROCESS_INFORMATION* pi) {")
    assert starts.index('SetEnvironmentVariableW(L"PSModulePath", nullptr)') < starts.index("CreateProcessW(") < starts.index('SetEnvironmentVariableW(L"PSModulePath", modules.c_str())')
    assert CPP.count("WindowsPowerShell") == CPP.count("start_powershell(cmd, ") == 2   # (each one goes through it)


def test_what_the_window_says_at_the_end():
    says = body(CPP, "std::wstring setup_said(DWORD code, bool watcher, bool awake, bool asks, const Icons& icons = {}) {")
    assert 'L"+Cinder is ready. "' in says
    assert 'Icons::kReplace ? L"Open Discord as usual." : icons.how == Icons::kAlongside ? L"Open it with its own icon."' in says
    assert says.count("icons_said(icons)") == 4   # (every way a setup can end well says when the shortcuts are not the chosen ones)

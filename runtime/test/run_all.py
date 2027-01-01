#!/usr/bin/env python3
"""Builds and runs Cinder's native tests on Windows (Visual Studio's C++ tools), one after the other.

    python runtime\\test\\run_all.py              every test that is harmless on any PC
    python runtime\\test\\run_all.py NAME...      only these (one that is skipped then counts as bad)
    python runtime\\test\\run_all.py --vm         also those that delete or strain something: only in a virtual machine
                                               for tests (installer\\tests\\only_vm.cmd decides)
    python runtime\\test\\run_all.py --check      builds nothing: is every test file in the lists below? (on any system)

One line per test: green, RED, NOT BUILT, built (not run), or skipped with the reason. What each one said is in
runtime\\out\\native-tests. Exit code 0: nothing is red, not built or unknown. 1: something is. 2: it did not start.

qjs_smoke, first_events_win_test, js_timezone_test and user_await_test need runtime\\build.cmd first. A new test needs a script (NAME.cmd, or NAME.sh when it only works on Linux)
and a line here. test/native_list_test.sh checks that in CI too.
"""
import argparse, ctypes, os, re, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / "runtime"
LOGS = RUNTIME / "out" / "native-tests"
MINUTES = 15   # for one test, with its build
STUDIO = r"C:\Program Files\Microsoft Visual Studio\18\Community"   # as in the scripts
T, L, I = "runtime/test/", "runtime/plugins/messageLogger/test/", "installer/tests/"

# Harmless on any PC: they write at most into runtime\out.
RUN = {T + n for n in """
    arm64_reasons_test broken_test character_counter_test composer_picker_test connections_random_test connections_test crashlog_test deleted_text_test drawn_messages_test experiment_override_test features_test fetch_policy_test
    fetch_win_test first_events_win_test gateway_events_test gateway_frame_test hook_batch_test hook_names_test http_private_test http_url_test
    identify_state_test inline_images_test js_lock_test memberrow_native_test mention_color_test menu_items_test noserveremojis_filter_test nounblocktojump_check_test
    oneko_test page_parts_test phoenix_version_test plugin_authors_test presence_guard_test qjs_smoke ready_watch_test request_opts_test rest_hold_test http_refuse_test rest_sent_test rest_test
    js_timezone_test
    sent_frames_test session_marker_test settings_visible_test symbols_reloc_test theme_colours_test theme_icons_test theme_table_test token_guard_test translate_test tree_window_test typing_runs_test native_plugins_test user_await_test user_native_test user_plugins_test user_zips_test watch_folder_test
""".split()}
# Only with --vm, and why.
VM = {
    T + "dev_files_test": "makes and deletes a folder in the temporary folder",
    T + "data_dir_test": "makes and deletes folders and a junction in the temporary folder",
    T + "display_name_test": "makes and deletes a folder in the temporary folder",
    T + "minhook_detours_test": "a stress test: changes its own code while other threads run it",
    T + "minhook_far_test": "changes its own code; ARM64 only (an x64 machine only builds it)",
    T + "settings_test": "writes and deletes many settings files",
    T + "theme_start_test": "makes and deletes a folder in the temporary folder",
    I + "kept_test": "makes and deletes folders in the temporary folder",
    I + "newest_test": "makes and deletes folders in the temporary folder",
    I + "pe_test": "makes and deletes a folder in the temporary folder",
    I + "phoenix_test": "makes and deletes folders and a registry key",
    I + "wait_test": "makes and deletes a folder in the temporary folder",
}
# Built, and not run without --vm (LOGGER) or at all (SETTINGS_UI).
LOGGER, SETTINGS_UI = L + "logger_test", T + "settings_ui_test"
BUILD = {
    LOGGER: "deletes and writes its log and settings in its own folder",
    SETTINGS_UI: "opens a window and waits until somebody closes it",
}
SCRIPTS = {LOGGER: L + "build.cmd", SETTINGS_UI: T + "build_settings_ui_test.cmd"}   # the others: NAME.cmd
# Where a script puts its program, when that isn't runtime\out\NAME.exe. None: it is gone after the run.
PROGRAMS = {
    T + "watch_folder_test": "runtime/out/watch_folder_test_*/watch_folder_test.exe",
    LOGGER: L + "logger_test.exe", SETTINGS_UI: T + "settings_ui_test.exe",
    T + "broken_test": "runtime/out/broken_test_*/broken_test.exe",
    T + "minhook_detours_test": "runtime/test/out/mhd/minhook_detours_test.exe",
    T + "minhook_far_test": "runtime/test/out/mhf-arm64/minhook_far_test.exe",
    I + "kept_test": None, I + "newest_test": None, I + "pe_test": None, I + "phoenix_test": None, I + "wait_test": None,
}
# No Windows script: NAME.sh runs them on Linux (CI: every runtime/test/*.sh) or, fetch_mac_test, on a Mac.
ELSEWHERE = {T + n for n in """
    accountpanel_native_test authorcolor_native_test autostart_test channelclick_native_test composer_native_test
    alwaystrust_native_test
    composersticker_native_test disablecallidle_native_test enter_guard_test error_log_test exe_segments_test exit_test
    linux_early_hooks_test
    favoriteemojifirst_native_test noserveremojis_native_test
    linux_no_thread_test menu_click_test nav_menu_open_test seh_rust_test toast_test url_handler_test
    fetch_mac_test fetch_test flux_slices_test gateway_main_test grey_rules_test guarded_test held_keys_test
    hook_stack_args_test hover_colors_test http_guard_test image_policy_test js_budget_test json_get_test
    imagelink_native_test
    linux_crash_trace_test
    js_lacks_test js_busy_test js_bytes_test js_identify_test
    json_head_test json_parts_test key_settle_test linux_image_test linux_minhook_test linux_modes_test linux_notify_test linux_spawn_test
    modal_early_test modal_options_test nav_opens_test navigate_path_test tooltip_listeners_test tooltip_native_test
    linux_vcnarrator_test log_clean_test log_file_test menu_item_style_test menu_layout_test modal_queue_test name_colors_test
    stores_memory_test js_memory_test sign_in_memory_test kept_frames_test ready_rewrite_test
    nosystembadge_native_test
    js_message_menu_test
    linux_start_test
    linux_links_test
    nounblocktojump_native_test
    update_mode_test update_quit_test
    message_popover_native_test nopendingcount_native_test notice_id_test notice_native_test notificationvolume_native_test
    overrideforumdefaults_native_test painting_view_test chat_panes_test pane_list_test redraw_plan_test refresh_gate_test relaunch_test render_lines_test
    nomaskedurlpaste_native_test
    replytimestamp_linux_test
    owned_body_test
    rest_request_test secretringtone_native_test seh_test smolstr_test spoilers_native_test symbols_test user_modules_test
    entity_slot_test frame_wake_test ui_task_test plugin_texts_test
    pindms_native_test
    safe_mode_test safe_mode_themes_test
    notypinganimation_native_test
    utf8_text_test wayland_keys_test
    a11y_text_test card_colors_test dm_row_test rail_heights_test user_look_layout_test voice_name_test role_names_test replytimestamp_native_test
    open_channel_test
    page_title_test
    oneko_stroll_test over_window_test
    layout_keys_test linux_clipboard_test linux_filedialog_test linux_open_test x11_windows_test
    file_writer_test log_queue_test login_first_test no_throw_test settings_slow_test slider_track_test text_pool_test theme_assets_test theme_boost_test theme_cases_test theme_files_test theme_home_test theme_lottie_test theme_pages_test theme_sounds_test theme_tray_test
""".split()}
# Not tests of their own: parts of others (mention_color_test runs the two header tests), and the website's example (website/check_examples.py runs it).
NOT_TESTS = {L + "linux_stubs.cpp", T + "fake_libcurl.cpp", T + "fake_libxcb.c", T + "header_color_test.cpp", T + "header_paint_test.cpp", "website/examples/test/byteCount_test.cpp",
             "install/tests/distros/standin.c"}   # (Discord's stand-in in the containers of install/tests/distros)
NOT_SCRIPTS = {I + "only_vm.cmd"}
SKIP_FOLDERS = {".git", "node_modules", "third_party", "out", "target", "_ref", "build"}


def script(name):
    return SCRIPTS.get(name, name + ".cmd")


def source(name):
    return next((name + e for e in (".cpp", ".mm", ".c") if (ROOT / (name + e)).is_file()), None)


def problems():
    """What the lists above don't say, or say wrongly."""
    out = []
    lists = [RUN, set(VM), set(BUILD), ELSEWHERE]
    known = set().union(*lists)
    out += [f"{n}: in more than one list" for n in sorted(known) if sum(n in x for x in lists) > 1]
    for n in sorted(known):
        if not source(n):
            out.append(f"{n}: in the lists, but there is no such test file")
        need = n + ".sh" if n in ELSEWHERE else script(n)
        if not (ROOT / need).is_file():
            out.append(f"{n}: its script {need} is missing")
    scripts = {script(n) for n in known - ELSEWHERE} | NOT_SCRIPTS
    for folder, folders, files in os.walk(ROOT):
        folders[:] = sorted(d for d in folders if d not in SKIP_FOLDERS)
        at = Path(folder).relative_to(ROOT)
        in_tests = "test" in at.parts or "tests" in at.parts
        for f in sorted(files):
            path, (stem, ext) = (at / f).as_posix(), os.path.splitext(f)
            if ext in (".cpp", ".mm", ".c") and (in_tests or stem.endswith("_test")):
                if path not in NOT_TESTS and path[:-len(ext)] not in known:
                    out.append(f"{path}: a test file nobody runs: give it a script and a line in runtime/test/run_all.py")
            elif ext == ".cmd" and in_tests and path not in scripts:
                out.append(f"{path}: a script that is not in runtime/test/run_all.py")
    return out


def visual_studio(vm):
    """The scripts name one folder. In the virtual machine, where the checkout is a copy to throw away, they get the
    folder Visual Studio is really in. False: there is none where they look."""
    if (Path(STUDIO) / r"VC\Auxiliary\Build\vcvars64.bat").is_file():
        return True
    where = os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe")
    found = ""
    if os.path.isfile(where):
        found = subprocess.run([where, "-latest", "-products", "*", "-property", "installationPath"],
                               capture_output=True, text=True).stdout.strip()
    if not vm or not found:
        print(f"The scripts look for Visual Studio in {STUDIO}, and it is " + (f"in {found}." if found else "not there."))
        return False
    for n in sorted(RUN | set(VM) | set(BUILD)):
        file = ROOT / script(n)
        if file.is_file():
            old = file.read_bytes()
            new = old.replace(STUDIO.encode(), found.encode())
            if new != old:
                file.write_bytes(new)
    print(f"The scripts in this copy now use {found}")
    return True


def programs(name):
    """{program: when it was written}, for the places its script puts it."""
    pattern = PROGRAMS.get(name, f"runtime/out/{Path(name).name}.exe")
    return {p: p.stat().st_mtime_ns for p in ROOT.glob(pattern)} if pattern else None


def run(command, out):
    """Its exit code, or None after MINUTES. It starts inside a job object, so what is stopped then is exactly what it started."""
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = ctypes.c_void_p
    job = ctypes.c_void_p(k.CreateJobObjectW(None, None))
    p = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=out, stderr=out, cwd=RUNTIME, creationflags=0x4)   # CREATE_SUSPENDED
    handle = ctypes.c_void_p(int(p._handle))
    try:
        if not k.AssignProcessToJobObject(job, handle):
            p.kill()
            raise ctypes.WinError(ctypes.get_last_error())
        status = ctypes.WinDLL("ntdll").NtResumeProcess(handle)
        if status:   # it still stands still: stopped below
            raise OSError(f"NtResumeProcess said 0x{status & 0xFFFFFFFF:08X}")
        return p.wait(MINUTES * 60)
    except subprocess.TimeoutExpired:
        return None
    finally:
        if p.poll() is None:   # too long, not resumed, or Ctrl+C
            k.TerminateJobObject(job, 1)
            p.wait()
        k.CloseHandle(job)


def one(name, vm):
    """(state, what more there is to say, the script's output)"""
    log = LOGS / (Path(name).name + ".txt")
    run_it = name not in BUILD or (vm and name == LOGGER)
    command = ["cmd", "/c", str(ROOT / script(name))] + (["run"] if name == LOGGER and run_it else [])
    before = programs(name)
    with open(log, "wb") as f:
        try:
            code = run(command, f)
        except OSError as e:
            return "RED", f"it could not be started: {e}", ""
    text = log.read_text(encoding="utf-8", errors="replace").strip()
    # A new program, or else exit code 0 would say nothing; where it is gone by now, what the compiler said.
    built = programs(name) != before if before is not None else not re.search(r"\berror (C|D|LNK)\d+", text)
    if code is None:
        return "RED", f"not done after {MINUTES} minutes", text
    if not built:
        return "NOT BUILT", f"exit code {code}", text
    if code:
        return "RED" if run_it else "NOT BUILT", f"exit code {code}", text
    if not run_it:
        return "built", "not run: " + BUILD[name], text
    return "green", text.splitlines()[-1].strip()[:110] if text else "", text


def main():
    ap = argparse.ArgumentParser(description="Builds and runs Cinder's native tests on Windows.")
    ap.add_argument("names", nargs="*", metavar="NAME", help="only these tests")
    ap.add_argument("--vm", action="store_true", help="also those that delete or strain something (virtual machine only)")
    ap.add_argument("--check", action="store_true", help="only check that every test file is in the lists")
    a = ap.parse_args()
    wrong = problems()
    for w in wrong:
        print(f"UNKNOWN    {w}")
    if a.check:
        print(f"{len(wrong)} problems with the list of native tests" if wrong else "every native test file has a script and is in the list")
        return 1 if wrong else 0
    if os.name != "nt":
        print("The scripts are for Windows. On Linux: sh runtime/test/NAME.sh")
        return 2
    if a.vm and subprocess.run(["cmd", "/c", str(ROOT / I / "only_vm.cmd")], stdin=subprocess.DEVNULL).returncode:
        return 2
    todo = sorted(RUN | set(VM) | set(BUILD), key=lambda n: Path(n).name)
    if a.names:
        missing = set(a.names) - {Path(n).name for n in todo}
        if missing:
            print("no such test here: " + ", ".join(sorted(missing)))
            return 2
        todo = [n for n in todo if Path(n).name in a.names]
    if not visual_studio(a.vm):
        return 2
    ctypes.windll.kernel32.SetErrorMode(0x8003)   # a test that crashes ends, without a window that waits (its children too)
    LOGS.mkdir(parents=True, exist_ok=True)
    count, bad = {}, []
    for n in todo:
        start = time.monotonic()
        if n in VM and not a.vm:
            state, more, text = "skipped", "only with --vm: " + VM[n], ""
        elif not (ROOT / script(n)).is_file():
            state, more, text = "NOT BUILT", "no script", ""
        else:
            state, more, text = one(n, a.vm)
        count[state] = count.get(state, 0) + 1
        print(f"{state:<10} {Path(n).name:<28} {time.monotonic() - start:6.1f} s  {more}", flush=True)
        if state in ("RED", "NOT BUILT") or a.names and state == "skipped":   # (asked for by name, and it didn't run)
            bad.append((n, text or more))
    for n, text in bad:
        print(f"\n---- {Path(n).name} ----\n" + "\n".join(text.splitlines()[-40:]))
    if not a.names:
        print(f"\n{len(ELSEWHERE)} more have no Windows script: their .sh runs them on Linux or macOS")
    print(", ".join(f"{v} {k}" for k, v in sorted(count.items())) + (f", {len(wrong)} unknown" if wrong else ""))
    return 1 if bad or wrong else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="replace")
    sys.exit(main())

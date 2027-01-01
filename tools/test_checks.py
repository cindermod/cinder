"""Tests for tools/checks.py and tools/lint.py: python -m pytest tools/test_checks.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import ast
import io
import json
import os
import re
import shutil
import subprocess
import sys
import textwrap
import threading
import time
from types import SimpleNamespace
from typing import Optional

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import checks  # noqa: E402
import checks_answer  # noqa: E402
import lint  # noqa: E402


def picked(*files, gone=()):
    return checks.pick(list(files), list(gone))[0]


def test_a_change_picks_the_tests_that_reach_it():
    assert "tools/test_version.py" in picked("tools/version.py")
    assert "launcher/tests/test_updater.py" in picked("launcher/updater.py")
    assert "patcher/tests/test_set_click.py" in picked("patcher/phxpatch.py")
    assert "runtime/test/petpet_test.mjs" in picked("runtime/plugins/petpet/index.ts")
    assert "installer/tests/newest_test.cmd" in picked("installer/newest.h")
    assert "runtime/test/rest_test.cmd" in picked("runtime/test/rest_test.cpp")
    assert "scanner/tests/query.rs" in picked("scanner/src/dis.rs")


def test_one_plugin_leaves_the_others_out():
    tests = picked("runtime/plugins/petpet/index.ts")
    assert "runtime/test/spotifycontrols_test.mjs" not in tests
    assert not [t for t in tests if checks.tests()[t] == "native"]


def test_native_plugin_switches_use_their_own_definitions():
    test = "runtime/test/native_controls_test.mjs"
    sample = {"runtime/test/user_native_test.cmd", "runtime/test/user_native_test.sh"}
    for folder in ("betterUploadButton", "dontRoundMyTimestamps", "forceOwnerCrown"):
        source = f"runtime/plugins/{folder}/index.ts"
        selected, notes = checks.pick([source], [])
        assert test in selected and not notes
        assert not sample.intersection(selected)
    all_runtime = {t for t, kind in checks.tests().items() if kind in ("js", "sh", "native")}
    for folder in ("betterUploadButton", "dontRoundMyTimestamps"):
        # The switch test reads TypeScript. It cannot cover a C++ implementation.
        native = f"runtime/plugins/{folder}/native.cpp"
        assert native not in checks.closure(test)
        selected, notes = checks.pick([native], [])
        assert notes and all_runtime | sample <= set(selected)
    # No test reads this entry yet. Keep the broad fallback for it.
    assert all_runtime <= set(picked("runtime/plugins/experiments/index.ts"))


def test_native_plugin_sources_keep_the_sample_builds():
    sample = {"runtime/test/user_native_test.cmd", "runtime/test/user_native_test.sh"}
    source = "runtime/plugins/volumeBooster/native.cpp"
    assert sample <= set(picked(source))
    mixed = picked("runtime/plugins/betterUploadButton/index.ts", source)
    assert sample | {"runtime/test/native_controls_test.mjs"} <= set(mixed)
    for suffix in ("cpp", "cc", "cxx", "h", "HPP", "hh", "hxx", "inl", "ipp", "inc"):
        path = "runtime/plugins/example/sub/input." + suffix
        assert checks.NATIVE_PLUGIN_INPUT.fullmatch(path)
        selected, notes = checks.pick([path], [])
        assert sample <= set(selected) and notes   # a sample build alone cannot count as full coverage
    assert not sample.intersection(picked("website/build.py"))


def test_the_core_of_the_plugins_picks_every_js_test():
    alone = {"runtime/test/" + n + "_test.mjs" for n in "url plugin_diagnostics progress_counts".split()}      # they start no Cinder
    js = {t for t, k in checks.tests().items() if k == "js"} - alone
    assert js <= set(picked("runtime/js/cinder.js")) and js <= set(picked("runtime/core/js.cpp"))


@pytest.mark.parametrize("file", [".github/workflows/checks.yml", "conftest.py", "tools/checks.py", "runtime/test/harness.mjs",
                                  "patcher/requirements-test.txt", "a-folder-nobody-knows/x.py"])
def test_in_doubt_everything(file):
    assert set(picked(file)) == set(checks.tests())


def test_a_tool_that_builds_the_plugins_picks_every_js_test():
    assert {t for t, k in checks.tests().items() if k == "js"} <= set(picked("runtime/tools/embed_js.py"))


def test_a_deleted_file_picks_everything():
    assert set(picked(gone=["launcher/gone.py"])) == set(checks.tests())


def test_only_text_picks_only_what_reads_it():
    readable = {t: f for t, f in picked("docs/the" + "mes.md").items() if t not in checks.UNREAD}
    site = {t for t, kind in checks.tests().items() if kind == "website"}
    assert set(readable) == site     # the site reads its title through AGENTS.md
    assert 0 < len(set(picked("docs/install.md")) - site) < 40


def planned(*files, gone=()):
    selection = checks.plan(picked(*files, gone=gone), [*files, *gone])
    return {name for name, due in selection["jobs"].items() if due}


def test_only_independent_github_files_skip_the_workers():
    for path in (".github/workflows/discord-events.yml", ".github/workflows/discord-push.yml", ".github/dependabot.yml",
                 ".github/ISSUE_TEMPLATE/bug.yml", ".github/ISSUE_TEMPLATE/new.yaml", ".github/pull_request_template.md"):
        assert not planned(path) and not planned(gone=[path]), path
    notify = ".github/workflows/discord-push.yml"
    for path in (notify + ".old", ".github/actions/run/action.yml", ".github/ISSUE_TEMPLATE/test.py", ".github/workflows/new.yml"):
        assert set(picked(path, gone=[notify])) == set(checks.tests()), path
    assert set(picked(notify, gone=["launcher/gone.py"])) == set(checks.tests())
    assert planned("launcher/cinder.py", notify) == planned("launcher/cinder.py")
    assert planned("website/app/page.tsx", gone=[notify]) == {"website", "lint"}
    assert planned(".github/workflows/website.yml") == {"website"}


def test_site_inputs_and_only_the_cinder_tests_that_read_them():
    for path in ("website/build.py", "website/app/page.tsx", "website/package-lock.json"):
        assert planned(path) == planned(gone=[path]) == {"website", "lint"}, path
    for path in ("website/docs/themes/night-harbour.json", "website/docs/themes/plum-evening.css"):
        assert planned(path) == planned(gone=[path]) == {"linux", "website", "lint"}
        assert [t for t in picked(path) if checks.tests()[t] != "website"] == [checks.THEMES]
    for path in ("AGENTS.md", "docs/releases/next.txt", "docs/releases/1.2.3.md", "docs/patch-maps.md",
                 "runtime/ui/themes.cpp", "runtime/test/theme_cases.json", "install/install.sh", "patcher/linux.py"):
        assert "website" in planned(path), path
    for path in ("scanner/Cargo.lock", "launcher/updater.py", "patcher/net.py", "runtime/core/settings.cpp"):
        assert "website" not in planned(path), path
    assert planned("website/build.py", "scanner/Cargo.lock") == planned("scanner/Cargo.lock") | {"website", "lint"}


def test_the_site_never_counts_as_coverage_of_an_unseen_plugin():
    plugin = "runtime/plugins/newPlugin/index.ts"
    want = {t for t, k in checks.tests().items() if k in ("js", "sh", "native")}
    assert want <= set(picked(plugin))
    assert want <= set(picked("PROGRESS.md", plugin))


def test_the_plan_includes_builds_without_tests_and_only_runnable_shards():
    plugin = "runtime/plugins/petpet/index.ts"
    work = checks.plan(picked(plugin), [plugin])
    assert work["windows_build"] and work["linux_build"] and work["jobs"]["windows-native"]
    assert not work["jobs"]["scanner"] and not work["linux_install"]
    for test, jobs in (("launcher/tests/test_second_start.py", {"windows-longest"}),
                       ("launcher/tests/test_app_swap.py", {"windows-python"}),
                       ("install/tests/test_no_terminal.py", {"linux-python"}),
                       ("scanner/tests/query.rs", {"scanner"})):
        assert {k for k, due in checks.plan([test], [])["jobs"].items() if due} == jobs
    assert all(checks.plan(checks.tests(), [])["jobs"].values())


def test_plan_and_workers_compare_a_pr_with_the_target_it_was_merged_into(monkeypatch):
    assert "  PR_HEAD: ${{ github.event.pull_request.head.sha }}" in checks.text(".github/workflows/checks.yml")
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")
    monkeypatch.setenv("GITHUB_REF", "refs/pull/42/merge")
    monkeypatch.setenv("GITHUB_SHA", "merge")
    monkeypatch.setenv("PR_HEAD", "topic")
    monkeypatch.setenv("BASE", "old")
    calls = []

    def git(*args):
        calls.append(args)
        if args[0] == "rev-list":
            return "merge target topic" if args[-1] == "HEAD" else ""
        return {"merge-base": args[1], "ls-files": "", "diff": "M" + chr(0) + ".github/dependabot.yml" + chr(0), "log": ""}[args[0]]

    monkeypatch.setattr(checks, "git", git)
    assert checks.changed("old") == ([".github/dependabot.yml"], [], {".github/dependabot.yml"})
    assert ("rev-list", "--max-count=1", "target..old") in calls
    assert next(c for c in calls if c[0] == "diff")[-1] == "target"
    assert next(c for c in calls if c[0] == "log")[-1] == "target..HEAD"
    def lint_git(*args):
        calls.append(args)
        return SimpleNamespace(returncode=0, stdout="{}" if args[0] == "show" else "")

    monkeypatch.setattr(lint, "git", lint_git)
    lint.known_list("old")
    assert ("show", "target:" + lint.KNOWN) in calls
    monkeypatch.setenv("PR_HEAD", "wrong")
    lint.known_list("old")
    assert ("show", "old:" + lint.KNOWN) in calls
    monkeypatch.setenv("PR_HEAD", "topic")
    assert checks.pr_base("origin/main") == "origin/main"   # an explicit local comparison
    monkeypatch.setenv("BASE", "target")
    assert checks.pr_base("target") == "target"
    monkeypatch.setenv("GITHUB_EVENT_NAME", "push")
    monkeypatch.setenv("BASE", "old")
    assert checks.pr_base("old") == "old"


def test_an_unexpected_pr_checkout_never_reduces_the_test_set(monkeypatch):
    monkeypatch.setenv("GITHUB_EVENT_NAME", "pull_request")
    monkeypatch.setenv("GITHUB_REF", "refs/pull/42/merge")
    monkeypatch.setenv("GITHUB_SHA", "merge")
    monkeypatch.setenv("PR_HEAD", "topic")
    monkeypatch.setenv("BASE", "old")
    for record in ("merge target", "merge target topic more", "stale target topic", "merge target other", "merge topic target", "merge target topic"):
        monkeypatch.setattr(checks, "git", lambda *args: record if args[-1] == "HEAD" else "unrelated")
        assert checks.changed("old") is None
    monkeypatch.setenv("GITHUB_REF", "refs/heads/topic")
    assert checks.changed("old") is None


def test_milestones_are_site_inputs_even_when_no_page_changed(monkeypatch):
    def git(*args):
        return {"merge-base": "base", "ls-files": "", "diff": "M\0.github/dependabot.yml\0", "log": "New feature\n"}[args[0]]
    monkeypatch.setattr(checks, "git", git)
    assert checks.changed("base") == ([".github/dependabot.yml", "website/milestones.json"], [], {".github/dependabot.yml"})


def test_a_sentence_is_no_import(monkeypatch):
    """Words like "import" and "from" in a comment or a docstring connect nothing; what a file really uses does, however it names it."""
    said = {"tools/a.py": '"""It imports from next to itself. tools/release.py checks it, docs/install.md says how."""\n# from tools/version.py\n',
            "tools/b.py": 'def f():\n    import release\n    run([sys.executable, "tools/version.py"])\n    open(os.path.join(REPO, "docs", "install.md"))\n'
                          '    open(SITE + "/static/night.css")\n'
                          'CL = "cl /nologo ..\\\\installer\\\\installer.cpp"\n',
            "runtime/tools/a.mjs": '// import it from tools/progress-counts.mjs, see PROGRESS.md (and night.css)\nimport { x } from "./core_facts";\n'}
    real = checks.text
    monkeypatch.setattr(checks, "text", lambda path: said.get(path) or real(path))
    found = {f: set(checks.reaches.__wrapped__(f, False)) for f in said}
    assert found == {"tools/a.py": set(), "tools/b.py": {"tools/release.py", "tools/version.py", "docs/install.md", "installer/installer.cpp",
                                                         "website/static/night.css"},
                     "runtime/tools/a.mjs": {"runtime/tools/core_facts.mjs"}}


def test_a_page_counts_for_who_reads_it():
    near = picked("docs/install.md")
    assert "tools/test_release.py" in near          # it uses release.py, which reads the page
    assert "tools/test_mapsign.py" not in near      # and this only something that names release.py
    assert "tools/test_mapai.py" in picked("docs/ai-maps-guide.md") and "runtime/test/progress_counts_test.mjs" in picked("PROGRESS.md")
    assert "patcher/tests/test_notices.py" in picked("THIRD_PARTY_NOTICES.md") and "tools/test_dl_page.py" in picked("docs/development.md")


def test_the_website_alone_starts_nothing_of_cinder():
    """A module or a file with the same name elsewhere is not the website's, and a test that lists its own folder doesn't read it."""
    near = [t for t in picked("website/components/pages.json", "website/app/page.tsx", "website/seo.py", "website/build.py") if t not in checks.UNREAD]
    assert [t for t in near if t.startswith(("launcher/", "patcher/", "install/", "installer/", "scanner/"))] == []
    assert {"website/test_seo.py", "website/test_site.py", "website/test_publish.py"} <= set(near)
    assert all(checks.tests()[t] == "website" for t in near)
    assert "runtime/test/portable_plugin_test.mjs" in picked("docs/portable-plugin/example_test.mjs")
    assert "launcher/tests/test_uninstall_last.py" in picked("installer/build.py") and "tools/test_release.py" in picked("installer/build.py")
    two = ["installer/build.py", "website/build.py"]
    assert checks.meant(two, ['sys.path.insert(0, str(ROOT / "installer"))']) == {two[0]} and checks.meant(two[:1], []) == two[:1]
    assert checks.meant(two, []) == checks.meant(two, ["import build"]) == checks.meant(two, ['"website", "build.py"', "build.py"]) == two     # it can't be told


def test_a_page_and_its_pictures_pick_the_website_only():
    """What pull request 732 changed: nothing of Cinder reads any of it."""
    said = picked(*("website/" + n for n in ("README.md", "app/not-found.tsx", "check_export.py", "static/404.svg", "static/camp.svg", "static/embers.svg", "static/night.css", "test_site.py")))
    assert {t for t in said if t not in checks.UNREAD} == {t for t, k in checks.tests().items() if k == "website"}


@pytest.mark.parametrize("file, wants", [
    ("runtime/plugins/petpet/index.ts", ["runtime/test/petpet_test.mjs", "website/test_site.py"]),
    ("launcher/updater.py", ["launcher/tests/test_updater.py", "launcher/tests/test_updater_stage.py", "launcher/tests/test_launcher.py", "patcher/tests/test_net.py"]),
    ("tools/release.py", ["tools/test_release.py", "patcher/tests/test_net.py", "runtime/test/replay_test.mjs"]),
    ("install/install.ps1", ["launcher/tests/test_uninstall_last.py", "launcher/tests/test_app_swap.py", "install/tests/test_https_only.py"])])
def test_what_reads_a_file_is_still_picked(file, wants):
    said = picked(file)
    assert [t for t in wants if t not in said] == []


@pytest.mark.parametrize("file, tests", [
    ("launcher/a_new_one.py", ["patcher/tests/test_net.py", "tools/test_frozen.py", "runtime/test/replay_test.mjs"]),
    ("installer/a_new_one.py", ["patcher/tests/test_net.py", "runtime/test/replay_test.mjs"]),
    ("tools/a_new_one.py", ["patcher/tests/test_net.py"]),
    ("install/tests/a_new_one.ps1", ["launcher/tests/test_uninstall_lists.py"]),
    ("scanner/src/finders/a_new_one.rs", ["patcher/tests/test_symbol_decls.py"]),
    ("runtime/core/a_new_one.cpp", ["patcher/tests/test_symbol_decls.py", "tools/test_mapneeds.py", "runtime/test/private_core_logs_test.mjs"])])
def test_who_goes_through_a_part_of_the_repository_still_does(file, tests):
    assert [t for t in tests if t not in picked(file)] == []


def test_runtime_in_a_temporary_installation_does_not_read_script_sources(monkeypatch):
    plugin = "runtime/plugins/messageLinkEmbeds/index.tsx"
    test = "runtime/test/messagelinkembeds_test.mjs"
    data = "patcher/tests/test_linux_discord.py"
    assert test in picked(plugin)
    near = picked(plugin, test)
    assert test in near and data not in near and "launcher/tests/test_launcher.py" not in near
    assert {"linux", "windows-native", "website"} <= planned(plugin, test)
    assert data in picked(plugin, "patcher/linux.py")
    assert checks.comes_past(data, "runtime/core/settings.cpp")
    assert not checks.comes_past("tools/test_checks.py", plugin)
    assert checks.comes_past(test, plugin)
    for reader in ("launcher/tests/test_uninstall_lists.py", "patcher/tests/test_symbol_decls.py", "tools/test_release.py", "tools/test_mapneeds.py"):
        assert checks.comes_past(reader, "runtime/plugins/newPlugin/native.cpp"), reader
    monkeypatch.setattr(checks, "text", lambda _: 'for folder in os.walk(REPO):')
    assert checks.comes_past(data, plugin)
    monkeypatch.setattr(checks, "text", lambda _: 'for name in os.listdir(ROOT / "runtime" / "plugins"):')
    assert checks.comes_past("tools/test_new_reader.py", plugin)


def test_windows_shortcut_does_not_run_the_linux_launcher(monkeypatch):
    shortcut, updater = "launcher/shortcut.py", "launcher/updater.py"
    tests = ["launcher/tests/test_shortcuts.py", "launcher/tests/test_uninstall_lists.py"]
    linux = "patcher/tests/test_linux_discord.py"
    fixtures = {"patcher/tests/test_linux_" + n + ".py" for n in
                ("check_deadline", "crash", "discord", "launcher_starts", "modules", "replace", "start_lock", "whole_files")}
    files = [shortcut, *tests]
    chosen, notes = checks.pick(files, [], set(files))
    assert not notes and not fixtures & set(chosen)
    assert {*tests, "launcher/tests/test_icon_after_update.py", "patcher/tests/test_net.py", "tools/test_checks.py"} <= set(chosen)
    # These two also reach shortcut.py through the installer fixtures.
    for name in ("steps", "update"):
        fixture = f"patcher/tests/test_linux_{name}.py"
        assert fixture in chosen
        assert not checks.comes_past(fixture, tests[0], set(tests))
    # The crash test also names the updater documentation.
    doc = "docs/updater.md"
    assert "patcher/tests/test_linux_crash.py" in checks.pick([*files, doc], [], set(files) | {doc})[0]
    assert linux in checks.pick([*files, updater], [], set(files) | {updater})[0]
    assert linux in picked(shortcut)
    assert linux in picked(gone=[shortcut])
    assert linux in checks.pick(["patcher/linux.py"], [], {"patcher/linux.py"})[0]

    # Another path to the same module still counts, including an explicit import in the test.
    normal = checks.reaches
    monkeypatch.setattr(checks, "reaches", lambda f, m: normal(f, m) | ({shortcut} if f == linux else set()))
    # Read the new import without saving that artificial result in the planner's cache.
    closure = checks.closure
    monkeypatch.setattr(checks, "closure", lambda t, **kw: (closure.__wrapped__ if t == linux else closure)(t, **kw))
    assert linux in checks.pick([shortcut], [], {shortcut})[0]


def test_a_launcher_test_edit_keeps_its_readers(monkeypatch):
    inventory = "launcher/tests/test_uninstall_lists.py"
    linux = "patcher/tests/test_linux_discord.py"
    for name in ("shortcuts", "uninstall_lists", "uninstall_app", "uninstall_matching"):
        path = f"launcher/tests/test_{name}.py"
        chosen, _ = checks.pick([path], [], {path})
        assert {path, inventory, "tools/test_checks.py"} <= set(chosen)
        assert linux not in chosen
        assert linux in picked(path)   # a new file
    monkeypatch.setattr(checks, "text", lambda _: 'for n in os.listdir(ROOT / "launcher" / "tests"):')
    assert checks.comes_past("patcher/tests/test_new.py", path, {path})
    monkeypatch.setattr(checks, "text", lambda _: 'for folder in os.walk(REPO):')
    assert checks.comes_past(linux, path, {path})


def test_native_test_body_keeps_its_scripts_and_actual_readers(monkeypatch):
    tests = ["runtime/test/translate_test.cpp", "runtime/test/user_native_test.cpp"]
    launcher, inventory = "launcher/tests/test_uninstall_lists.py", "tools/test_checks.py"
    for files in ([tests[0]], [tests[1]], tests):
        chosen, _ = checks.pick(files, [], set(files))
        for source in files:
            assert {source[:-4] + ".cmd", source[:-4] + ".sh"} <= set(chosen)
        assert not {launcher, inventory, "launcher/tests/test_updater.py"} & set(chosen)
        assert "tools/test_mapai.py" in chosen
        assert {"linux", "windows-native"} <= {k for k, due in checks.plan(chosen, files)["jobs"].items() if due}
    plan = checks.plan(chosen, tests)
    assert plan["linux_build"] and plan["windows_build"] and not plan["jobs"]["windows-launcher"]
    assert {launcher, inventory} <= set(picked(*tests))   # addition or unknown status
    assert set(picked(gone=tests)) == set(checks.tests())
    assert checks.comes_past(launcher, "runtime/test/unknown_test.cpp", {"runtime/test/unknown_test.cpp"})
    mixed = [*tests, "launcher/cinder.py"]
    assert checks.plan(checks.pick(mixed, [], set(mixed))[0], mixed)["jobs"]["windows-launcher"]
    original = checks.closure
    monkeypatch.setattr(checks, "closure", lambda f: original(f) | {tests[0]} if f == launcher else original(f))
    assert launcher in checks.pick(tests, [], set(tests))[0]
    monkeypatch.setattr(checks, "text", lambda _: 'for path in os.listdir(ROOT / "runtime" / "test"):')
    assert checks.comes_past("tools/test_new_reader.py", tests[0], set(tests))
    monkeypatch.setattr(checks, "text", lambda _: "for folder in os.walk(REPO):")
    assert checks.comes_past(launcher, tests[0], set(tests))


def test_planner_examples_do_not_count_as_executable_inputs():
    assert planned("docs/writing-plugins.md") == {"website"}
    assert "launcher/tests/test_uninstall_lists.py" in picked("runtime/core/js.cpp")
    assert "patcher/tests/test_support_report.py" in picked("runtime/js/cinder.js")
    assert "tools/test_update_levels.py" in picked("tools/update_levels.py")
    assert "tools/test_checks.py" in picked("tools/checks_answer.py")
    assert "tools/test_checks.py" in picked("runtime/tools/check-plugin/linux.mjs")
    credits = "runtime/js/cinder/credits.js"
    test = "runtime/test/credit_arrival_test.mjs"
    for files in ([credits], [credits, test]):
        near, _ = checks.pick(files, [], set(files))
        assert {test, "runtime/test/userlook_test.mjs", checks.START, "website/test_site.py"} <= set(near)
        assert not [t for t in near if checks.kind_of(t) == "py"]
        plan = checks.plan(near, files)
        assert plan["linux_build"] and plan["windows_build"]
        assert {name for name, due in plan["jobs"].items() if due} == {"linux", "windows-native", "website", "lint"}
    assert "tools/test_checks.py" in picked(test)    # addition or unknown status
    assert "tools/test_checks.py" in picked("runtime/test/a_new_test.mjs")
    assert "tools/test_checks.py" in picked("runtime/test/a_new_test.cmd")
    assert "tools/test_checks.py" in checks.pick(["tools/test_version.py"], [], {"tools/test_version.py"})[0]
    assert set(picked(credits, gone=[test])) == set(checks.tests())
    assert planned(credits, "launcher/cinder.py") == planned(credits) | planned("launcher/cinder.py")


def test_changed_script_still_checks_the_inventory_when_needed(monkeypatch):
    selector = "tools/test_checks.py"
    lint = "runtime/test/sehlint_test.mjs"
    assert selector in checks.pick([lint], [], {lint})[0]   # this test is run directly by the selector's test
    script = "runtime/test/credit_arrival_test.mjs"
    for status in ("M", "A"):
        def git(*args):
            return {"merge-base": "base", "ls-files": "", "diff": status + chr(0) + script + chr(0), "log": ""}[args[0]]

        monkeypatch.setattr(checks, "git", git)
        since = checks.changed("base")
        assert since is not None
        assert (selector in checks.pick(*since)[0]) == (status == "A")
    monkeypatch.setattr(checks, "closure", lambda f: {"runtime/core/js.cpp"})
    assert checks.comes_past(selector, script, {script})


def test_the_website_uses_the_plugin_checkers_linux_inputs():
    for path in ("runtime/build.sh", "patcher/cinder_symbols.py", "runtime/tools/check-plugin/child.cjs", "runtime/tools/build_plugins.mjs"):
        assert "website" in planned(path), path
    cpp = re.findall(r'\["([\w/]+\.cpp)",', checks.text("runtime/tools/check-plugin/linux.mjs"))
    assert cpp and all("website" in planned("runtime/" + name) for name in cpp)
    for path in ("runtime/tools/test_cl_build.py", "runtime/tools/build_linux_release.sh"):
        assert "website" not in planned(path), path


def test_who_goes_through_all_of_it_comes_past_everything(monkeypatch):
    said = {}
    monkeypatch.setattr(checks, "text", said.__getitem__)
    for line, everything in (("for d, _, f in os.walk(REPO):", True), ("ROOT.rglob('*')", True), ("git('ls-files')", True), ("os.listdir(tmp_path)", False),
                             ('os.listdir(os.path.join(REPO, "website"))', True), ("glob(ROOT + '/website/*.py')", True), ("# the website\nos.listdir(home)", False)):
        said["tools/test_x.py"] = line
        assert checks.comes_past("tools/test_x.py", "website/build.py") == everything, line
    assert checks.comes_past("tools/test_x.py", "tools/y.py") and checks.comes_past("tools/test_x.py", "a-folder-nobody-knows/x.py")


def test_a_list_with_the_names_of_tests_runs_none_of_them():
    assert "launcher/tests/test_uninstall_last.py" in checks.reaches("tools/checks.py", False)
    near = checks.closure("runtime/test/sehlint_test.mjs")
    assert "tools/checks.py" in near
    assert "launcher/updater.py" not in near and "launcher/cinder.py" not in near


def test_a_deleted_text_picks_everything():
    assert set(picked(gone=["docs/a-page-that-is-gone.md"])) == set(checks.tests())


def test_a_first_push_has_nothing_to_compare_with(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)
    assert checks.changed("0" * 40) is None
    assert checks.main(["pick", "--base", "0" * 40, "--only", "cargo"]) == 0
    assert "Left out: 0." in capsys.readouterr().out


def test_the_website_is_tested_when_what_it_shows_changes():
    site = {t for t, k in checks.tests().items() if k == "website"}
    for f in ("LICENSE", "runtime/plugins/petpet/index.ts", "runtime/js/@api/Http.js", "runtime/core/js.cpp", "runtime/tools/core_facts.mjs", "website/build.py"):
        assert site & set(picked(f)), f
    assert checks.commands("website", ["website/examples/test/wave_test.mjs"])[0][0] == "website examples"
    assert [c[0] for c in checks.commands("website", sorted(site))] == ["website tests", "website examples"]


def test_a_job_runs_every_test():
    assert checks.nobody_runs(checks.tests()) == []
    listed = set(checks.ELSEWHERE) | set(checks.NIGHTLY) | set(checks.SYSTEM)
    assert listed <= set(checks.tests())          # and no entry outlives its test


def test_a_test_for_one_system_runs_there_and_is_named_elsewhere():
    linux = "discord install launcher_recovery replace start_lock steps".split()      # (a Mac has no /proc, and its stat and sh are others)
    for t in ("runtime/test/sehlint_test.mjs", "patcher/tests/test_sanitize_preload.py", "patcher/tests/test_url_handler.py",
              *(f"patcher/tests/test_linux_{n}.py" for n in linux)):
        kind = checks.tests()[t]
        assert [checks.why_not(t, kind, on) for on in ("linux", "windows", "mac")] == [None, "for Linux", "for Linux"], t
        assert checks.wanted(t, checks.JOBS["linux-python" if kind == "py" else "linux"][1].split(","), ""), t
    unix, windows = "install/tests/test_no_terminal.py", "launcher/tests/test_app_swap.py"
    assert [checks.why_not(unix, "py", on) for on in ("linux", "windows", "mac")] == [None, "for Linux and the Mac", None]
    assert [checks.why_not(windows, "py", on) for on in ("linux", "windows", "mac")] == ["for Windows", None, "for Windows"]


def for_one_system(source):
    """Whether the file skips itself as a whole where the system is another one: by its pytestmark, or while it is read."""
    system = re.compile(r"sys\.platform|os\.name|only_vm")
    for s in ast.parse(source).body:
        said = ast.get_source_segment(source, s) or ""
        if isinstance(s, ast.Assign) and said.startswith("pytestmark") and system.search(said):
            return True
        if isinstance(s, ast.If) and system.search(ast.unparse(s.test)) and re.search(r"SkipTest|pytest\.skip\(", said):
            return True
    return False


def test_a_file_for_one_system_is_listed():
    """Else it is red on the others, and only the nightly run has all of them."""
    files = [t for t, kind in checks.tests().items() if kind == "py" and for_one_system(checks.text(t))]
    assert len(files) > 10 and [t for t in files if t not in checks.SYSTEM] == []
    assert for_one_system('import os\nif os.name == "nt":\n    raise unittest.SkipTest("x")\n')
    assert not for_one_system('import os\nif os.name == "nt":\n    import winreg\n\ndef test_a():\n    raise unittest.SkipTest("x")\n')
    assert checks.wanted("patcher/tests/test_linux_discord.py", {"py"}, "all")   # it asks sys.platform: the checks on Windows read it


def test_every_launcher_test_runs_on_windows():
    """The launcher and its updater are above all for Windows. Which words its tests use decides nothing."""
    jobs = {name: job for name, job in checks.JOBS.items() if job[2]}
    assert {on for on, _, _ in jobs.values()} == {"windows"}

    def where(t):
        return [name for name, (_, only, windows_py) in jobs.items() if checks.wanted(t, only.split(","), windows_py)]
    ours = [t for t, kind in checks.tests().items() if kind == "py" and t.startswith("launcher/tests/")]
    assert len(ours) > 20 and "launcher/tests/test_updater_stage.py" in ours
    assert {t: where(t) for t in ours if where(t) != ["windows-launcher"]} == \
        {**{t: ["windows-python"] for t in checks.WITH_THE_REST}, **{t: ["windows-longest"] for t in checks.LONGEST}}
    assert [t for t in ours if checks.why_not(t, "py", "windows") and checks.SYSTEM.get(t) in (None, "windows")] == []
    assert checks.WINDOWS_TOO | checks.WITH_THE_REST | checks.LONGEST <= set(checks.tests())            # no entry outlives its test
    assert [t for t in sorted(checks.WINDOWS_TOO) if where(t) != ["windows-python"] or checks.why_not(t, "py", "windows")] == []
    # every other one that differs there is in one of the three jobs, and in one only
    assert [t for t, kind in checks.tests().items() if kind == "py" and len(where(t)) != checks.wanted(t, ["py"], "all")] == []


def test_the_log_names_what_counts_as_the_same_everywhere(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)

    def said(*args):
        assert checks.main(["pick", "--files", "tools/checks.py", "--only", "py", *args]) == 0
        return capsys.readouterr().out
    parts = {p: set(re.findall(r"^  (\S+\.py)   \(", said("--windows-py", p), flags=re.M)) for p in ("launcher", "longest", "rest", "all")}
    assert parts["launcher"] and parts["rest"] and parts["longest"] == checks.LONGEST
    assert sorted(t for p in ("launcher", "longest", "rest") for t in parts[p]) == sorted(parts["all"])        # each in one part
    assert f"\n{len(parts['all'] - parts['launcher'])} picked Python test files that differ on Windows are in the other parts" in said("--windows-py", "launcher")
    log, ran = said("--windows-py", "all"), parts["all"]
    named = {f"{folder}/{n}" for folder, names in re.findall(r"^  the same everywhere, (\S+): (.*)$", log, flags=re.M) for n in names.split(", ")}
    assert "patcher/tests/test_set_click.py" in named and not ran & named
    assert ran | named == {t for t, kind in checks.tests().items() if kind == "py"}
    assert f"\n{len(named)} picked Python test files are not for this run" in log
    assert "the same everywhere" not in said() and "the same everywhere" not in said("--windows-py", "rest", "--only", "js")
    assert checks.the_same(["launcher/tests/test_updater.py"]) == []


def test_a_test_that_no_job_runs_is_red(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)
    monkeypatch.setitem(checks.JOBS, "website", ("linux", "js", ""))
    assert checks.main(["plan", "--files", "website/build.py"]) == 1
    assert "FAILED: website/test_site.py" in capsys.readouterr().out


def test_the_jobs_are_those_of_the_workflow():
    jobs = re.split(r"^  ([\w-]+):[^\n]*\n", checks.text(".github/workflows/checks.yml").split("\njobs:\n")[1], flags=re.M)
    found = {}
    for name, body in zip(jobs[1::2], jobs[2::2]):
        for only, windows_py in re.findall(r"checks\.py run --base \S+ --only (\S+)(?: --windows-py (\w+))?", body):
            assert name not in found
            found[name] = ("windows" if "runs-on: windows" in body else "linux", only, windows_py)
        minutes = re.search(r"checks\.py run .*--within (\d+)", body)
        limit = re.search(r"timeout-minutes: (\d+)", body)
        assert name not in found or minutes and limit and int(minutes[1]) + 7 <= int(limit[1]), name    # time for the steps before it
    assert found == checks.JOBS
    gate = dict(zip(jobs[1::2], jobs[2::2]))["checks"]
    needs = re.search(r"needs: \[(.*)\]", gate)
    assert needs and needs[1].split(", ") == [n for n in jobs[1::2] if n != "checks"]
    assert set(needs[1].split(", ")) == {"plan", *checks.plan({}, [])["jobs"]}
    assert "toJSON(needs)" in gate
    plan = jobs[2]
    assert "tools/commit-title.mjs" in plan and "tools/private-check.mjs" in plan
    assert 'tools/checks.py plan --base "$BASE"' in plan and "npm ci" not in plan
    for output in checks.plan({}, []):
        assert "steps.pick.outputs." + output in plan


def test_the_gate_requires_exactly_the_planned_results(monkeypatch):
    """Run the actual final step with the results GitHub would supply."""
    gate = checks.text(".github/workflows/checks.yml").split("\n  checks:\n")[1]
    code = textwrap.dedent(gate.split("        run: |\n", 1)[1].split("\n      - ", 1)[0])
    jobs = checks.plan(picked("website/build.py"), ["website/build.py"])["jobs"]
    results = {name: {"result": "success" if due else "skipped"} for name, due in jobs.items()}
    plan = {"result": "success", "outputs": {"jobs": json.dumps(jobs)}}

    def red(state):
        monkeypatch.setenv("RESULTS", json.dumps(state))
        try:
            exec(code, {})
        except (SystemExit, ValueError, KeyError):
            return True
        return False

    good = dict(results, plan=plan)
    assert not red(good)
    for name in good:
        assert red({k: r for k, r in good.items() if k != name})
        for end in ("success", "failure", "cancelled", "skipped", ""):
            if good[name]["result"] != end:
                assert red({**good, name: {**good[name], "result": end}}), (name, end)
    assert red(dict(good, extra={"result": "skipped"}))
    assert red(dict(good, plan={"result": "success", "outputs": {}}))
    for raw in ("", "{}", json.dumps(dict(jobs, website="true"))):
        assert red(dict(good, plan={"result": "success", "outputs": {"jobs": raw}}))


def test_only_a_new_description_tests_nothing_and_stops_nothing():
    """Such a run stops no other one and skips every job. Its "checks" doesn't pass by itself: it asks for the full run's answer."""
    whole = checks.text(".github/workflows/checks.yml")
    only = "github.event.action == 'edited' && github.event.changes.body && !github.event.changes.title && !github.event.changes.base"
    jobs = re.split(r"^  ([\w-]+):[^\n]*\n", whole.split("\njobs:\n")[1], flags=re.M)
    for name, body in zip(jobs[1::2], jobs[2::2]):
        first = "    if: ${{ !(" + only + ") }}\n" if name == "plan" else "    if: always()\n"
        if name not in ("plan", "checks"):
            first = "    needs: plan\n    if: ${{ needs.plan.result == 'success' && fromJSON(needs.plan.outputs.jobs)['" + name + "'] }}\n"
        assert body.startswith(first), name
    steps = jobs[-1].split("    steps:\n")[1].split("      - ")[1:]
    assert ["        if: ${{ always() && !(" + only + ") }}\n" in s for s in steps] == [True, False, False]
    assert ["        if: ${{ " + only + " }}\n" in s for s in steps] == [False, True, False]
    assert ["        if: ${{ always() && (" + only + ") }}\n" in s for s in steps] == [False, False, True]
    assert 'os.environ["RESULTS"]' in steps[0] and steps[2].endswith("        run: python3 tools/checks_answer.py\n") and "continue-on-error" not in whole
    assert not re.search(r"^    name:", jobs[-1], flags=re.M)       # the rules ask for "checks", in every run
    assert "\nrun-name: \"${{ github.event.pull_request && format((" + only + ") && '#{0}, only the description: {2}' || '#{0} into {1}: {2}', " \
        "github.event.pull_request.number, github.base_ref, github.event.pull_request.title) || '' }}\" " in whole


def test_a_stopped_run_does_not_hold_the_new_one_back():
    """Each job stops its own older one. "checks" is in no group and is never skipped: in a stopped run it is red, whenever it gets a machine."""
    whole = checks.text(".github/workflows/checks.yml")
    only = "github.event.action == 'edited' && github.event.changes.body && !github.event.changes.title && !github.event.changes.base"
    key = "${{ " + only + " && github.run_id || github.event.pull_request.number || github.ref == 'refs/heads/main' && github.sha || github.ref }}"
    head, rest = whole.split("\njobs:\n")
    assert "\nconcurrency:" not in head
    jobs = re.split(r"^  ([\w-]+):[^\n]*\n", rest, flags=re.M)
    for name, body in zip(jobs[1::2], jobs[2::2]):
        own = f"    concurrency:\n      group: checks-{key}-{name}\n      cancel-in-progress: true\n"
        assert body.count("concurrency:") == (name != "checks") and (name == "checks" or own in body), name
    assert jobs[-2] == "checks" and jobs[-1].startswith("    if: always()\n") and "cancelled()" not in rest


def full(n, name="#5 into develop: fix: x", status="completed", conclusion: Optional[str] = "success", head="c1", event="pull_request"):
    return {"id": n, "display_title": name, "status": status, "conclusion": conclusion, "head_sha": head, "event": event}


def answered(*looks):
    """The answer for #5 into develop at commit c1, and how often it looked. looks: what GitHub lists each time, the last one from then on."""
    now, count = [0.0], [0]

    def look():
        count[0] += 1
        got = looks[min(count[0], len(looks)) - 1]
        if isinstance(got, Exception):
            raise got
        return got
    code = checks_answer.answer(look, 5, "develop", "c1", clock=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s))
    return code, count[0]


def test_a_new_description_passes_only_with_the_full_run(capsys):
    assert answered([full(10)]) == (0, 1)
    for end in ("failure", "cancelled", "timed_out", "skipped", "neutral", "action_required", None):
        assert answered([full(10, conclusion=end)]) == (1, 1), end
    going = full(10, status="in_progress", conclusion=None)
    assert answered([going], OSError(), [going], [full(10)]) == (0, 4)
    assert answered([going], [full(10, conclusion="failure")]) == (1, 2)
    assert answered([full(10), full(20, conclusion="failure")]) == (1, 1)            # the newest one counts, in any order
    assert answered([full(20), full(10, conclusion="failure")]) == (0, 1)
    assert answered([full(10), full(20, status="queued", conclusion=None)], [full(10), full(20, conclusion="failure")]) == (1, 2)
    capsys.readouterr()


@pytest.mark.parametrize("other", [full(10, head="c0"), full(10, "#5 into main: fix: x"), full(10, "#55 into develop: fix: x"), full(10, event="push"),
                                   full(10, "#5, only the description: #5 into develop: x"), full(10, "fix: x (#5 into develop: )"),
                                   full(100, "#5, only the description: fix: x"), full(101, "#5, only the description: fix: x")])
def test_no_other_run_answers_for_it(other, capsys):
    code, looks = answered([other])
    assert code == 1 and 1 < looks < 10
    assert answered([other, full(9, conclusion="failure")]) == (1, 1)
    assert "ended with: failure" in capsys.readouterr().out


def test_the_full_run_may_have_the_higher_number(capsys):
    """A push and a new description at nearly the same moment, a new title, a run that a newer one stopped: the newest full run counts."""
    mine = full(100, "#5, only the description: fix: x", status="in_progress", conclusion=None)
    later = full(101, status="in_progress", conclusion=None)
    assert answered([mine, full(101)]) == (0, 1)
    assert answered([mine, full(101, conclusion="failure")]) == (1, 1)
    assert answered([mine], [mine, later], [mine, full(101)]) == (0, 3)              # it shows up a little later
    assert answered([mine, full(10), later], [mine, full(10), full(101, conclusion="failure")]) == (1, 2)      # a green one from before doesn't count
    stopped, renamed = full(10, conclusion="cancelled"), "#5 into develop: fix: y"
    going = full(10, status="in_progress", conclusion=None)
    assert answered([mine, going], [mine, stopped, full(101, renamed, "queued", None)], [mine, stopped, full(101, renamed)]) == (0, 3)
    assert answered([mine, full(10), full(101, conclusion="cancelled")]) == (1, 1)   # stopped by hand: nobody knows its answer
    capsys.readouterr()


def test_it_does_not_wait_for_ever(capsys):
    for looks in ([full(10, status="in_progress", conclusion=None)],), (OSError(),), ([{}],):
        code, count = answered(*looks)
        assert code == 1 and count < 120
    limit = re.search(r"\n  checks:\n.*?timeout-minutes: (\d+)", checks.text(".github/workflows/checks.yml"), flags=re.S)
    assert limit and checks_answer.LONGEST / 60 + 5 <= int(limit[1])
    capsys.readouterr()


def test_the_dry_runs_of_the_installer(monkeypatch, tmp_path, capsys):
    def due(*files, gone=()):
        return checks.needs_dry_runs(picked(*files, gone=gone), [*files, *gone])
    for f in ("install/install.ps1", "install/compat.json", "install/tests/run_windows.ps1", "install/tests/make_fixtures.py", ".github/workflows/checks.yml",
              "patcher/cinder_symbols.py", "patcher/progress_text.py"):
        assert due(f), f
    assert due(gone=["docs/a-page-that-is-gone.md"])
    for path in ("install/install.sh", "install/dl_page.py", "patcher/buildinfo.py", "install/linux-pkg/make_deb.py", "install/tests/make_fixtures.py"):
        work = checks.plan(picked(path), [path])
        assert work["linux_install"] and work["jobs"]["linux"] and work["jobs"]["windows-install"], path
    assert due("launcher/cinder.py") and not due("install/tests/run_sh.sh", "docs/install.md")
    assert "launcher/inherited.py" in checks.fixture_modules("windows") - checks.fixture_modules("linux")
    assert checks.plan([], ["install/tests/own_home.sh"])["linux_install"]
    assert not checks.plan([], ["install/tests/run_windows.ps1"])["linux_install"]
    out = tmp_path / "out"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    checks.main(["plan", "--files", "install/install.ps1"])
    outputs = {key: json.loads(value) for key, value in (line.split("=", 1) for line in out.read_text().splitlines())}
    assert outputs["jobs"]["windows-install"] and outputs["linux_install"]
    workflow = checks.text(".github/workflows/checks.yml")
    assert "if: needs.plan.outputs.linux_install != 'false'" in workflow
    job = workflow.split("\n  windows-install:\n")[1].split("\n  website:\n")[0]
    assert "        if: " not in job
    assert "run_windows.ps1" in job and "'pwsh', 'powershell.exe'" in job
    capsys.readouterr()


@pytest.mark.parametrize("code, says, red", [(0, "3 passed in 0.1s", False), (0, "2 skipped in 0.1s", True), (5, "1 skipped in 0.1s", True),
                                             (5, "no tests ran in 0.1s", True), (0, "1 passed, 2 skipped in 0.1s", False), (1, "1 failed, 1 passed in 1s", True),
                                             (0, "3 passed in 7.72s\ncould not delete the tests' folder x", False),
                                             (0, "== 3 passed, 1 warning in 67.72s (0:01:07) ==\nx", False),
                                             (0, "2 skipped in 0.1s\ncould not delete the tests' folder x", True)])
def test_a_file_that_only_skips_is_red(monkeypatch, capsys, code, says, red):
    monkeypatch.setattr(checks, "commands", lambda kind, tests: [(t, [sys.executable, "-c", f"print({says!r}); raise SystemExit({code})"], None) for t in tests])
    bad, not_run = checks.run(["tools/test_version.py"], 1)
    assert bool(bad) == red and not not_run
    capsys.readouterr()


def test_native_plugin_numbers_reach_the_job_summary(monkeypatch, capsys):
    for name, result in (("translate_test", "738/738 passed, 136/136 plugins match, 172 files, 26544 lines, 83.0 ms/1k lines, first file 20 ms"),
                         ("user_native_test", "83/83 checks passed, 18/18 selected native plugins built, 33 native.cpp folders in total"),
                         ("native_plugins_test", "7/7 checks passed, exit marker on every normal start"),
                         ("user_await_test", "11/11 checks passed, user plugin await")):
        path = "runtime/test/" + name + ".cmd"
        log = f"green      {name:<28}   20.0 s  {result}\n1 green\n"
        assert checks.plugin_counts(path, log) == result
        assert not checks.plugin_counts(path, log.replace("1 green", "1 RED"))
        assert not checks.plugin_counts(path, log.replace(name, "other_test"))
        assert not checks.plugin_counts("runtime/test/other_test.cmd", log)
        monkeypatch.setattr(checks, "why_not", lambda *args: None)
        monkeypatch.setattr(checks, "start", lambda *args, log=log: (0, log))
        assert checks.run([path], 1) == ([], [])
        assert result in capsys.readouterr().out
        if name in ("native_plugins_test", "user_await_test"):
            incomplete = log.replace(result, "stopped before the final check")
            monkeypatch.setattr(checks, "start", lambda *args, out=incomplete: (0, out))
            assert checks.run([path], 1) == ([f"{path}: missing final plugin test result"], [])
            assert "FAILED" in capsys.readouterr().out


def test_a_sign_that_the_code_page_lacks_stops_nothing(monkeypatch):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)
    says = r"import sys; sys.stdout.buffer.write('want \u2192 this'.encode()); raise SystemExit(1)"
    monkeypatch.setattr(checks, "commands", lambda kind, tests: [(t, [sys.executable, "-c", says], None) for t in tests])
    log = io.BytesIO()
    monkeypatch.setattr(sys, "stdout", io.TextIOWrapper(log, encoding="cp1252", errors="strict"))
    assert checks.main(["run", "--files", "tools/test_version.py", "--only", "py"]) == 1
    said = log.getvalue().decode("cp1252")
    assert "want ? this" in said and "\nFAILED: tools/test_version.py" in said


@pytest.mark.parametrize("within, expected", [(1, [60]), (3, [120, 120])])
def test_timeout_with_a_clock_that_has_not_ticked(monkeypatch, within, expected):
    calls = []

    def timeout(command, folder, seconds):
        calls.append(seconds)
        return None, ""

    monkeypatch.setattr(checks, "time", SimpleNamespace(monotonic=lambda: 10))
    monkeypatch.setattr(checks, "start", timeout)
    bad, _ = checks.run(["tools/test_checks.py", "tools/test_version.py"], 2, within=within)
    assert calls == expected
    assert len(bad) == 2 and "stopped after" in bad[0]
    assert ("not started" if within == 1 else "stopped after") in bad[1]


def test_what_failed_is_listed_when_the_time_is_over(monkeypatch, capsys):
    """The first one leaves a program behind that keeps its output open: that must not hold us up."""
    left = ("import subprocess, sys, time; print('so far', flush=True); "
            "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(20)']); time.sleep(20)")
    monkeypatch.setattr(checks, "commands", lambda kind, tests: [(t, [sys.executable, "-c", left], None) for t in tests])
    began = time.monotonic()
    bad, _ = checks.run(["tools/test_version.py", "tools/test_checks.py"], 15, within=3 / 60)
    assert time.monotonic() - began < 15
    assert len(bad) == 2 and "stopped after" in bad[0] and "not started" in bad[1]
    assert "so far" in capsys.readouterr().out


def test_sh_tests_run_side_by_side(monkeypatch, capsys):
    """Three at once really overlap (each waits for two others), the log keeps its order, and a failure keeps its text."""
    shell = [t for t, kind in checks.tests().items() if kind == "sh"][:6]
    together, busy, most = threading.Barrier(3, timeout=20), [], []

    def start(command, folder, seconds, meet=True):
        busy.append(1)
        most.append(len(busy))
        if meet:
            together.wait()
        busy.pop()
        return (1, "why it failed") if command[1] == sorted(shell)[1] else (0, "fine")

    monkeypatch.setattr(checks, "why_not", lambda *args: None)
    monkeypatch.setattr(checks, "start", start)
    assert checks.run(shell, 1, at_once=3) == ([sorted(shell)[1]], [])
    lines = capsys.readouterr().out.splitlines()
    assert [x.split()[3] for x in lines if x.startswith(("ok ", "FAILED "))] == sorted(shell) and "why it failed" in lines
    assert max(most) == 3
    most.clear()
    monkeypatch.setattr(checks, "start", lambda *a: start(*a, meet=False))
    checks.run(shell, 1)
    checks.run(["tools/test_checks.py", "tools/test_version.py"], 1)
    assert set(most) == {1}
    assert len(checks.run(shell, 1, within=-1, at_once=3)[0]) == 6 and len(most) == 8      # the time was over
    capsys.readouterr()


def test_python_files_run_side_by_side(monkeypatch, capsys):
    """Three at once really overlap, those in ALONE run with nothing beside them at the end, and each file runs once."""
    alone = sorted(checks.ALONE)
    others = [t for t, kind in checks.tests().items() if kind == "py" and t not in checks.ALONE and t not in checks.SLOWEST][:5]
    picked, bad_one = [*alone, *others, checks.SLOWEST[0]], others[1]
    together, busy, seen = threading.Barrier(3, timeout=20), [], []

    def start(command, folder, seconds):
        t = command[-1]
        busy.append(t)
        seen.append((t, len(busy)))
        if t not in checks.ALONE:
            together.wait()
        busy.remove(t)
        return (1, "why it failed\n1 failed in 0.1s") if t == bad_one else (0, "1 passed in 0.1s")

    monkeypatch.setattr(checks, "why_not", lambda *args: None)
    monkeypatch.setattr(checks, "start", start)
    assert checks.run(picked, 1, at_once=3) == ([bad_one], [])
    lines = capsys.readouterr().out.splitlines()
    assert sorted(x.split()[3] for x in lines if x.startswith(("ok ", "FAILED "))) == sorted(picked) and "why it failed" in lines
    assert sorted(t for t, _ in seen) == sorted(picked) and max(n for _, n in seen) == 3
    assert seen[-len(alone):] == [(t, 1) for t in alone]


def test_every_python_file_has_one_turn():
    """Also one that no list knows, which is what a new file is. The slowest start first."""
    new = "tools/test_that_is_new.py"
    every = [*(t for t, kind in checks.tests().items() if kind == "py"), new]
    (shared, side_by_side), (alone, one) = checks.turns("py", every, 3)
    assert sorted([*shared, *alone]) == sorted(every) and (side_by_side, one) == (3, 1)
    assert shared[:len(checks.SLOWEST)] == checks.SLOWEST and new in shared and set(alone) == checks.ALONE
    assert checks.turns("py", every, 1) == [(every, 1)]           # one after another: nothing changes its place
    assert checks.turns("py", [new], 3) == [([new], 3)] and checks.turns("py", alone, 3) == [(alone, 1)] and checks.turns("py", [], 3) == []
    assert checks.turns("js", ["a"], 3) == [(["a"], 1)] and checks.turns("sh", ["a"], 3) == [(["a"], 3)]
    assert not set(checks.SLOWEST) & checks.ALONE and {*checks.SLOWEST, *checks.ALONE} <= set(every)      # no entry outlives its test
    assert len(set(checks.SLOWEST)) == len(checks.SLOWEST)


@pytest.mark.parametrize("kind", ["sh", "py"])
def test_after_ctrl_c_no_other_test_starts(monkeypatch, capsys, kind):
    shell = [t for t, k in checks.tests().items() if k == kind][:20]
    started = []

    def start(command, folder, seconds):
        started.append(command)
        if len(started) == 1:
            raise KeyboardInterrupt
        time.sleep(0.2)
        return 0, "fine"

    monkeypatch.setattr(checks, "why_not", lambda *args: None)
    monkeypatch.setattr(checks, "start", start)
    with pytest.raises(KeyboardInterrupt):
        checks.run(shell, 1, at_once=3)
    assert len(started) < 10
    capsys.readouterr()


def test_a_failure_is_said_when_it_happens(monkeypatch, capsys, tmp_path):
    """Of a file that is stopped halfway too: the first failure, with its reason and what it printed."""
    test = tmp_path / "test_x.py"
    test.write_text("import time\ndef test_a():\n    print('what it printed')\n    assert 'the first reason' == ''\n"
                    "def test_b():\n    time.sleep(60)\n")
    real = checks.commands
    monkeypatch.setattr(checks, "commands", lambda kind, tests: [("x", [*real("py", [str(test)])[0][1], "-p", "conftest"], checks.REPO)])   # (it is not below ours)
    bad, _ = checks.run(["tools/test_version.py"], 20 / 60)
    said = capsys.readouterr().out
    assert len(bad) == 1 and "stopped after" in bad[0]
    assert "the first reason" in said and "what it printed" in said
    test.write_text("def test_a():\n    assert 'only once' == ''\n")
    assert checks.run(["tools/test_version.py"], 1)[0] == ["x"]
    said = capsys.readouterr().out
    assert said.count("def test_a():") == 1 and "1 failed" in said
    test.write_text("import a_module_that_is_not_there\n")
    assert checks.run(["tools/test_version.py"], 1)[0] == ["x"]
    assert "No module named 'a_module_that_is_not_there'" in capsys.readouterr().out


def test_the_slowest_tests_of_a_green_file_are_named(monkeypatch, capsys, tmp_path):
    """Real pytest: its lines are what slowest() looks for."""
    test = tmp_path / "test_slow.py"
    test.write_text("import time\ndef test_quick():\n    print('1.00s call said by a test')\n"
                    + "".join(f"def test_a{n}():\n    time.sleep(0.05)\n" for n in range(7)))
    [(_, command, folder)] = checks.commands("py", [str(test)])
    command = ["--durations-min=0.04" if x.startswith("--durations-min") else x for x in command] + ["-p", "conftest"]   # (as above)
    code, said = checks.start(command, folder, 60)
    lines = checks.slowest(said)
    assert code == 0 and len(lines) == 5 and all("::test_a" in x for x in lines), said

    monkeypatch.setattr(checks, "start", lambda *a: (0, said))
    assert checks.run(["tools/test_checks.py"], 1) == ([], [])
    out = capsys.readouterr().out.splitlines()
    assert out[0].startswith("ok ") and [x.strip() for x in out[1:]] == lines


def test_the_log_says_how_many_of_the_scanner_s_tests_ran(monkeypatch, capsys):
    one = "running 2 tests\ntest a ... ok\n\ntest result: {}. {} passed; {} failed; {} ignored; 0 measured; 0 filtered out; finished in 0.01s\n"
    said = one.format("ok", 40, 0, 0) + one.format("ok", 1, 0, 2) + one.format("ok", 0, 0, 0)
    for code, more, line in ((0, "", "41 passed, 0 failed, 2 ignored"), (101, one.format("FAILED", 3, 1, 0), "44 passed, 1 failed, 2 ignored")):
        monkeypatch.setattr(checks, "start", lambda *a, r=(code, said + more): r)
        bad, not_run = checks.run(["scanner/tests/query.rs"], 1)
        assert not_run == [] and bad == (["scanner tests"] if code else [])
        first = capsys.readouterr().out.splitlines()[0]
        assert first.startswith("FAILED " if code else "ok ") and first.endswith("scanner tests  " + line)
    monkeypatch.setattr(checks, "start", lambda *a: (101, "error: could not compile `cinder-scan`\n"))     # no test ran
    assert checks.run(["scanner/tests/query.rs"], 1)[0] == ["scanner tests"]
    assert "scanner tests  error: could not compile" in capsys.readouterr().out


def test_the_nightly_run_tests_the_scanner_where_linux_maps_are_made():
    kinds = {name: only.split(",") for name, only in re.findall(r"name: ([\w-]+), os: \S+, only: \"([\w,]+)\"", checks.text(".github/workflows/nightly.yml"))}
    assert set(kinds) == {"linux-x64", "windows-x64", "windows-arm64", "mac-arm64"} and set().union(*kinds.values()) <= set(checks.KINDS)
    assert [name for name in kinds if "cargo" in kinds[name]] == ["linux-x64", "windows-x64"]
    for on in ("linux", "windows"):
        assert [t for t, kind in checks.tests().items() if kind == "cargo" and checks.why_not(t, kind, on) and t not in checks.ELSEWHERE] == []


def test_a_long_output_keeps_the_first_failure():
    said = "first" + "x" * 100000 + "last"
    assert checks.shortened(said).startswith("first") and checks.shortened(said).endswith("last") and len(checks.shortened(said)) < 41000
    assert checks.shortened("short") == "short"


def test_more_time_only_on_arm(monkeypatch):
    monkeypatch.setattr(checks, "system", lambda: "windows")
    for machine, minutes in (("ARM64", 40), ("AMD64", 15)):
        monkeypatch.setattr(checks.platform, "machine", lambda m=machine: m)
        assert checks.limit("launcher/tests/test_uninstall_last.py", 15) == minutes and checks.limit("tools/test_version.py", 15) == 15
    assert set(checks.LONGER_ON_ARM) <= set(checks.tests())
    for file, machines in (("nightly", 4), ("before-release", 2)):
        times = re.findall(r"within: (\d+), limit: (\d+)", checks.text(f".github/workflows/{file}.yml"))
        assert len(times) == machines
        for within, limit in times:
            assert int(within) + 30 <= int(limit)    # time for the builds before it and the programs after it


@pytest.mark.parametrize("file, only", [("nightly", "matrix.name == 'windows-arm64'"), ("before-release", "runner.arch == 'ARM64'")])
def test_windows_on_arm_builds_capstone_first(file, only):
    """There is no ready one for it, and pip can't build it without the compiler's environment."""
    job = next(j for j in re.split(r"\n(?=  [\w-]+:\n)", checks.text(f".github/workflows/{file}.yml")) if "windows-11-vs2026-arm" in j)
    steps = job.split("\n      - ")
    build = next(i for i, s in enumerate(steps) if "run: tools\\capstone_arm64.cmd" in s)
    assert f"        if: {only}\n        shell: cmd\n" in steps[build] and "continue-on-error" not in steps[build]
    assert steps[build + 1].startswith("name: Install packages\n") and "patcher/requirements-test.txt" in steps[build + 1]
    assert "-r patcher/requirements-test.txt || exit /b 1" in checks.text("tools/capstone_arm64.cmd")


def test_the_runtime_is_built_only_for_what_goes_into_it(monkeypatch):
    def built(on, *files):
        monkeypatch.setattr(checks, "system", lambda: on)
        return checks.needs_build(picked(*files), files)
    assert built("windows", "runtime/core/js.cpp") and built("linux", "runtime/core/js.cpp")
    assert built("windows", "runtime/build.cmd") and built("windows", "runtime/test/qjs_smoke.cmd")
    assert not built("windows", "installer/newest.h") and not built("windows", "patcher/phxpatch.py") and not built("windows", "docs/install.md")
    for f in ("runtime/platform/linux/fetch.cpp", "runtime/build.sh"):
        assert built("linux", f)
    assert built("linux", "runtime/test/linux_early_hooks_test.cpp")   # it loads out/libcinder.so
    assert built("linux", "runtime/test/init_last_test.sh") and built("linux", "runtime/test/qjs_smoke.sh")
    assert not built("linux", "runtime/test/linux_minhook_test.sh")
    assert checks.needs_build({"runtime/test/js_lacks_test.sh": 1}, ["docs/a.md"]) == (checks.system() == "linux")   # links out/obj
    assert not checks.needs_build([], ["runtime/plugins/petpet/README.md"])


def test_the_finished_linux_library_is_started_after_every_change_to_it(monkeypatch):
    for f in ("runtime/js/@api/Http.js", "runtime/plugins/petpet/index.ts", "runtime/platform/linux/fetch.cpp", "runtime/build.sh"):
        assert checks.START in picked(f), f
        assert checks.goes_into_build(f, "linux"), f
    for f in ("runtime/plugins/petpet/README.md", "patcher/phxpatch.py", "docs/building.md"):
        assert checks.START not in picked(f), f
    for f in ("runtime/platform/win_arm64/include/MinHook.h", "runtime/build.cmd", "runtime/test/linux_start_test.cpp"):
        assert not checks.goes_into_build(f, "linux"), f
    monkeypatch.setattr(checks, "system", lambda: "linux")
    assert checks.needs_build([checks.START], [])


def test_every_test_file_has_a_kind():
    """A new test in a shape that kind_of doesn't know would never run."""
    looks = [f for f in checks.files() if not f.startswith("docs/") and re.search(r"(^|/)(test_\w+\.(py|ps1|sh)|\w+_test\.(mjs|cmd|sh|ps1))$", f)]
    assert len(looks) > 300
    assert [f for f in looks if checks.kind_of(f) is None] == []
    for f in ("installer/mac/tests/uninstall_keeps.sh", "installer/mac/tests/uninstall_names.sh"):
        assert f in picked("installer/mac/CinderInstaller.swift") and "by hand" in (checks.why_not(f, "sh") or "")


def test_a_test_that_takes_its_helpers_from_another_one():
    assert "patcher/linux_update.py" in checks.closure("patcher/tests/test_linux_sync.py")


def test_away_from_github_nothing_that_deletes(monkeypatch):
    for n in ("GITHUB_ACTIONS", "RUNNER_ENVIRONMENT"):
        monkeypatch.delenv(n, raising=False)
    monkeypatch.setattr(checks, "system", lambda: "windows")
    for t in ("launcher/tests/test_launcher.py", "launcher/tests/test_regular_discord.py", "launcher/tests/test_second_start.py",
              "launcher/tests/test_update_content.py", "launcher/tests/test_updater.py"):
        assert checks.why_not(t, checks.tests()[t]) == checks.THERE, t
    for t in ("install/tests/test_uninstall_files.ps1", "installer/tests/kept_test.cmd", "runtime/test/settings_test.cmd",
              "runtime/plugins/messageLogger/test/build.cmd"):
        assert checks.why_not(t, checks.tests()[t]), t
    assert checks.ONLY_THERE <= set(checks.tests())


@pytest.mark.skipif(not shutil.which("node") or not os.path.isdir(os.path.join(checks.REPO, "runtime/tools/node_modules/esbuild")), reason="no node, or no npm ci in runtime/tools")
def test_a_js_test_without_a_check_is_not_passed():
    env = {k: v for k, v in os.environ.items() if k != "CI"} | {"PATH": "/nothing"}   # no clang++ there
    r = subprocess.run([shutil.which("node") or "node", "runtime/test/run_all.mjs", "sehlint"], cwd=checks.REPO, env=env, capture_output=True, text=True)
    assert r.returncode == 0 and r.stdout.startswith("SKIP  sehlint_test.mjs"), r.stdout + r.stderr
    why = "clang++ not found" if sys.platform.startswith("linux") else "it needs Linux's headers"
    assert f"0/1 test files passed, 1 skipped: sehlint_test.mjs (sehlint: {why})" in r.stdout


def test_what_cannot_run_is_said():
    for name in ("check_golden", "rust_only"):
        assert "Discord" in (checks.why_not(f"scanner/tests/{name}.rs", "cargo") or "")
    assert "Discord" in (checks.why_not("patcher/tests/test_build_scans.py", "py") or "")


# ---- lint.py

OLD = {"a.py": {"F401": 2}}


def found(n, path="a.py", rule="F401"):
    return [(path, i, rule, "text") for i in range(n)]


def test_only_more_findings_than_before_count():
    assert lint.compare(found(2), OLD, {}) == []
    assert lint.compare(found(1), OLD, {}) == []
    assert lint.compare(found(3), OLD, {}) == [("a.py", "F401", 2, 3)]
    assert lint.compare(found(1, rule="F811"), OLD, {}) == [("a.py", "F811", 0, 1)]
    assert lint.compare(found(1, "b.py"), OLD, {}) == [("b.py", "F401", 0, 1)]
    assert lint.compare(found(2, "b.py"), OLD, {"b.py": "a.py"}) == []


def test_a_renamed_file_takes_its_findings_along(monkeypatch, tmp_path, capsys):
    (tmp_path / "tools").mkdir()
    own = tmp_path / lint.KNOWN
    own.write_text(json.dumps({"ruff": OLD}), encoding="utf-8")
    monkeypatch.setattr(lint, "REPO", str(tmp_path))
    monkeypatch.setitem(lint.TOOLS, "ruff", lambda: found(2, "b.py") + found(1, "b.py", "F811"))
    real = lint.known_list
    monkeypatch.setattr(lint, "known_list", lambda base: ({"ruff": OLD}, {"b.py": "a.py"}) if base else real(None))
    assert lint.main(["--only", "ruff", "--base", "x"]) == 1                      # F811 is new
    assert lint.main(["--only", "ruff", "--base", "x", "--write"]) == 0
    assert json.loads(own.read_text(encoding="utf-8")) == {"ruff": {"b.py": {"F401": 2}}}   # moved, and not longer
    monkeypatch.setitem(lint.TOOLS, "ruff", lambda: found(2, "b.py"))
    assert lint.main(["--only", "ruff", "--base", "x"]) == 0
    own.write_text(json.dumps({"ruff": OLD}), encoding="utf-8")
    assert lint.main(["--only", "ruff", "--base", "x"]) == 1                      # the next change would trip over it
    assert "not up to date" in capsys.readouterr().out


def test_the_list_only_gets_shorter(monkeypatch, tmp_path, capsys):
    assert lint.longer({"ruff": OLD}, {"ruff": OLD}, {}) == []
    assert lint.longer({"ruff": {"a.py": {"F401": 1}}}, {"ruff": OLD}, {}) == []
    assert lint.longer({"ruff": {"b.py": {"F401": 2}}}, {"ruff": OLD}, {"b.py": "a.py"}) == []
    assert lint.longer({"ruff": {"a.py": {"F401": 3}}}, {"ruff": OLD}, {})
    assert lint.longer({"ruff": {**OLD, "b.py": {"F401": 2}}}, {"ruff": OLD}, {"b.py": "a.py"})     # counted twice
    (tmp_path / "tools").mkdir()
    (tmp_path / lint.KNOWN).write_text(json.dumps({"ruff": {"a.py": {"F401": 9}}}), encoding="utf-8")
    monkeypatch.setattr(lint, "REPO", str(tmp_path))
    monkeypatch.setitem(lint.TOOLS, "ruff", lambda: found(1))
    real = lint.known_list
    monkeypatch.setattr(lint, "known_list", lambda base: ({"ruff": OLD}, {}) if base else real(None))
    assert lint.main(["--only", "ruff", "--base", "x"]) == 1
    assert "may only get shorter" in capsys.readouterr().out


def test_a_message_cannot_give_github_a_command(monkeypatch, capsys):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    lint.say("a.py", 1, "x\n::set-output name=a::b")
    out = capsys.readouterr().out
    assert out.count("\n") == 1 and "::set-output" not in out


def test_warnings_of_both_compilers(tmp_path):
    log = tmp_path / "log.txt"
    log.write_text("core\\js.cpp(12,3): warning C4456: hides\ncore\\js.cpp(12,3): warning C4456: hides\n"
                   "third_party\\json\\x.hpp(1): warning C4100: not ours\n", encoding="utf-8")
    assert lint.compiler(str(log), "msvc") == [("runtime/core/js.cpp", 12, "C4456", "hides")]
    log.write_text("core/js.cpp:12:3: warning: unused 'x' [-Wunused-variable]\n", encoding="utf-8")
    assert lint.compiler(str(log), "gcc") == [("runtime/core/js.cpp", 12, "-Wunused-variable", "unused 'x'")]


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))

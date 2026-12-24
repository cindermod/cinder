"""Tests for tools/checks.py, tools/lint.py and the beta's version number: python -m pytest tools/test_checks.py"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import json
import os
import re
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import checks  # noqa: E402
import lint  # noqa: E402
import version  # noqa: E402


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


def test_the_core_of_the_plugins_picks_every_js_test():
    js = {t for t, k in checks.tests().items() if k == "js"}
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
    assert readable == {}   # (in two parts: this file would name it otherwise)
    assert 0 < len(picked("docs/install.md")) < 40


def test_every_test_file_has_a_kind():
    """A new test in a shape that kind_of doesn't know would never run."""
    looks = [f for f in checks.files() if not f.startswith("docs/") and re.search(r"(^|/)(test_\w+\.(py|ps1|sh)|\w+_test\.(mjs|cmd|sh|ps1))$", f)]
    assert len(looks) > 300
    assert [f for f in looks if checks.kind_of(f) is None] == []


def test_away_from_github_nothing_that_deletes(monkeypatch):
    for n in ("GITHUB_ACTIONS", "RUNNER_ENVIRONMENT"):
        monkeypatch.delenv(n, raising=False)
    for t in ("launcher/tests/test_updater.py", "install/tests/test_uninstall_files.ps1", "installer/tests/kept_test.cmd", "runtime/test/settings_test.cmd",
              "runtime/plugins/messageLogger/test/build.cmd"):
        assert checks.why_not(t, checks.tests()[t]), t
    assert checks.ONLY_THERE <= set(checks.tests())


def test_what_cannot_run_is_said():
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


# ---- the beta's version number

def repo_with(tmp_path, monkeypatch, *steps):
    def git(*args):
        subprocess.run(["git", "-C", str(tmp_path), "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
                        "-c", "tag.gpgsign=false", *args], check=True, capture_output=True)
    git("init", "-q")
    for s in steps:
        if s.startswith("v"):
            git("tag", s)
        else:
            git("commit", "-q", "--allow-empty", "-m", s)
    monkeypatch.setattr(version, "REPO", str(tmp_path))
    monkeypatch.setenv("CINDER_CHANNEL", "beta")
    monkeypatch.delenv("CINDER_VERSION", raising=False)


def test_a_beta_is_between_two_stable_versions(tmp_path, monkeypatch):
    repo_with(tmp_path, monkeypatch, "chore: a", "v0.96.0", "feat: b", "docs: c", "v0.96.1", "feat!: d")
    assert version.version() == "0.97.3"      # a hotfix's tag doesn't start the count again


def test_a_beta_without_a_stable_release_stops(tmp_path, monkeypatch):
    repo_with(tmp_path, monkeypatch, "chore: a", "v0.95.0", "feat: b")
    with pytest.raises(SystemExit):
        version.version()


def test_an_unknown_channel_stops(monkeypatch):
    monkeypatch.setenv("CINDER_CHANNEL", "Beta ")
    with pytest.raises(SystemExit):
        version.is_beta()


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q"]))

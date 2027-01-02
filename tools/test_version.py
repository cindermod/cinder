"""Tests for tools/version.py: python -m pytest tools/test_version.py (or python tools/test_version.py)"""
import testguard
testguard.start_alone()   # before the code under test works out its paths
import contextlib
import io
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import version as v  # noqa: E402


def test_bump_of():
    cases = {
        "feat: add a thing": v.MINOR,
        "feat(installer): add a thing": v.MINOR,
        "fix(mac): keep the map": v.PATCH,
        "perf: faster": v.PATCH,
        "plugin(NoTrack): block science": v.PATCH,
        "plugins(NoTrack): block science": v.PATCH,   # older spelling, still counted
        "plugin(A,B): share a helper": v.PATCH,
        'Revert "feat: add a thing"': v.PATCH,
        "revert: undo x": v.PATCH,
        "docs: explain": v.NONE,
        "chore: tidy": v.NONE,
        "ci: drop a workflow": v.NONE,
        "Merge pull request #1 from x/y": v.NONE,
        "Some old style title": v.NONE,
        "feat!: drop the old api": v.MAJOR,
        "fix(core)!: change the settings format": v.MAJOR,
        "fix: x\n\nBREAKING CHANGE: settings move": v.MAJOR,
        "refactor: y\n\nBREAKING-CHANGE: z": v.MAJOR,
    }
    for message, want in cases.items():
        assert v.bump_of(message) == want, message


def test_apply():
    assert v.apply((0, 1, 3), v.PATCH) == (0, 1, 4)
    assert v.apply((0, 1, 3), v.MINOR) == (0, 2, 0)
    assert v.apply((0, 2, 1), v.MAJOR) == (1, 0, 0)
    assert v.apply((0, 2, 1), v.NONE) == (0, 2, 1)


def _commit(repo, title, body=""):
    msg = title + ("\n\n" + body if body else "")
    subprocess.run(["git", "-C", repo, "commit", "-q", "--allow-empty", "--no-verify", "-m", msg], check=True)


def test_history(tmp_path):
    repo = str(tmp_path)
    git = lambda *a: subprocess.run(["git", "-C", repo, *a], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q", "-b", "main")
    git("config", "user.name", "t")
    git("config", "user.email", "t@t")
    git("config", "commit.gpgsign", "false")
    _commit(repo, "feat: before the base")      # not counted
    _commit(repo, "ci: the base")
    base = git("rev-parse", "HEAD")
    git("checkout", "-q", "-b", "topic")
    _commit(repo, "fix: one")
    _commit(repo, "feat: two")                  # the branch's biggest change
    git("checkout", "-q", "main")
    git("merge", "-q", "--no-ff", "--no-edit", "topic")          # 0.2.0
    _commit(repo, "fix(mac): three")                             # 0.2.1
    _commit(repo, "docs: four")                                  # 0.2.1
    saved = v.REPO, v.BASE_COMMIT, os.environ.pop("CINDER_VERSION", None)
    v.REPO, v.BASE_COMMIT = repo, base
    try:
        assert v.compute() == "0.2.1"
        _commit(repo, "chore: release", "Release-As: 1.0.0")        # 1.0.0
        _commit(repo, "plugin(NoTrack): five")                      # 1.0.1
        assert v.compute() == "1.0.1"
        # a number that is out already: nobody who has it would get this build
        assert "no v* tag is here" in v.release_problem() and "no v* tag is here" in v.release_problem(linux=True)
        git("tag", "v1.0.0")
        git("tag", "v1.0.0-test")                                   # (no release)
        assert v.release_problem() == ""
        git("tag", "v1.0.1")
        assert v.release_problem().startswith("1.0.1 is out already, and this would be 1.0.1.")
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            assert v.main(["--release"]) == 1 and v.main([]) == 0
        assert out.getvalue() == "1.0.1\n" * 2 and "Setting the version" in err.getvalue()
        git("tag", "v1.0.10")                                       # numbers, not text
        _commit(repo, "chore: merge", "Release-As: 1.0.9")
        assert "1.0.10 is out already, and this would be 1.0.9." in v.release_problem()
        _commit(repo, "chore: merge", "Release-As: 1.1.0")
        with contextlib.redirect_stdout(io.StringIO()) as out:
            assert v.release_problem() == "" and v.main(["--release"]) == 0
        assert out.getvalue() == "1.1.0\n"
        # Linux has releases of its own: each kind only has to be above its own last one
        assert v.release_problem(linux=True) == ""                  # the first
        git("tag", "v1.1.0-linux")
        assert v.release_problem() == "" and "1.1.0 is out already" in v.release_problem(linux=True)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            assert v.main(["--release", "--linux"]) == 1 and v.main(["--release"]) == 0
        git("tag", "v1.1.0")
        assert "1.1.0 is out already" in v.release_problem()
        os.environ["CINDER_VERSION"] = "9.9.9"
        assert v.version() == "9.9.9"
    finally:
        v.REPO, v.BASE_COMMIT = saved[0], saved[1]
        os.environ.pop("CINDER_VERSION", None)
        if saved[2] is not None:
            os.environ["CINDER_VERSION"] = saved[2]


def test_the_newest_release_as_counts(tmp_path):
    """main goes back into develop after a release, and with it every Release-As since the last time."""
    repo, clock = str(tmp_path), [1_700_000_000]

    def git(*a):
        clock[0] += 60
        env = dict(os.environ, GIT_COMMITTER_DATE=f"{clock[0]} +0000", GIT_AUTHOR_DATE="1600000000 +0000")
        return subprocess.run(["git", "-C", repo, *a], check=True, capture_output=True, text=True, env=env).stdout.strip()

    def commit(*message):
        git("commit", "-q", "--allow-empty", "--no-verify", *(x for m in message for x in ("-m", m)))

    def merge(branch, *message):
        git("merge", "-q", "--no-ff", "--no-verify", branch, *(x for m in message for x in ("-m", m)))
    git("init", "-q", "-b", "main")
    for k, x in (("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false")):
        git("config", k, x)
    commit("ci: the base")
    saved = v.REPO, v.BASE_COMMIT
    v.REPO, v.BASE_COMMIT = repo, git("rev-parse", "HEAD")
    try:
        git("checkout", "-q", "-b", "develop")
        commit("feat: one")
        commit("feat: two")
        git("checkout", "-q", "main")
        merge("develop", "chore: merge the release", "Release-As: 1.1.0")
        commit("fix: late", "Release-As: 1.1.0")
        git("checkout", "-q", "develop")
        commit("feat: three")
        assert (v.compute("main"), v.compute("develop")) == ("1.1.0", "0.4.0")
        git("checkout", "-q", "main")
        merge("develop", "chore: merge the next release", "Release-As: 1.2.0")
        assert v.compute("main") == "1.2.0"
        # several at once: the newest, not the first
        git("checkout", "-q", "develop")
        commit("feat: four")
        merge("main", "chore: merge main back")
        assert v.compute("develop") == "1.2.0"
        commit("fix: five")
        assert v.compute("develop") == "1.2.1"
        # the merge's own one is above all it brings in
        git("checkout", "-q", "-b", "other", "main")
        commit("fix: six", "Release-As: 1.2.5")
        git("checkout", "-q", "main")
        merge("other", "chore: merge six", "Release-As: 1.2.3")
        assert v.compute("main") == "1.2.3"
        # both sides have one: an older one that comes in later doesn't set the number back
        git("checkout", "-q", "-b", "old", "develop")
        commit("fix: seven", "Release-As: 1.1.9")
        git("checkout", "-q", "develop")
        commit("chore: a number of its own", "Release-As: 2.0.0")
        merge("old", "chore: merge seven")
        assert v.compute("develop") == "2.0.1"                       # (its fix still counts)
        git("checkout", "-q", "-b", "new", "develop")
        commit("docs: eight", "Release-As: 2.3.0")
        git("checkout", "-q", "develop")
        merge("new", "chore: merge eight")                           # a newer one does
        assert v.compute("develop") == "2.3.0"
        with contextlib.redirect_stdout(io.StringIO()) as out:
            v.main(["--explain"])
        assert out.getvalue().splitlines()[-1].startswith("2.3.0  ") and "Release-As 2.3.0" in out.getvalue()
    finally:
        v.REPO, v.BASE_COMMIT = saved


if __name__ == "__main__":   # without pytest
    import pathlib, tempfile
    test_bump_of()
    test_apply()
    test_history(pathlib.Path(tempfile.mkdtemp()))
    test_the_newest_release_as_counts(pathlib.Path(tempfile.mkdtemp()))
    print("4 passed")

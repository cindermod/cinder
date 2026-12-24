"""The runtime was called vpcore.dll once (buildinfo.OLD_RUNTIME_DLL): a PC with it updates, and can go back.

Only temp folders and made-up files, as test_launcher.py and test_updater.py, whose helpers these are."""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_launcher as L  # noqa: E402
import test_updater as U  # noqa: E402
import buildinfo  # noqa: E402

NEW, OLD = buildinfo.RUNTIME_DLL, buildinfo.OLD_RUNTIME_DLL


def old_named(folder):
    os.replace(os.path.join(folder, NEW), os.path.join(folder, OLD))


def test_the_runtime_in_cinders_folder(tmp_path):
    d = str(tmp_path)
    assert buildinfo.runtime_in(d) == os.path.join(d, NEW)        # none: the message names the new one
    L.write(os.path.join(d, OLD))
    assert buildinfo.runtime_in(d) == os.path.join(d, OLD)
    L.write(os.path.join(d, NEW))
    assert buildinfo.runtime_in(d) == os.path.join(d, NEW)


def test_a_build_with_the_old_name_is_made_again_once(tmp_path):
    e = L.Env(tmp_path)
    L.make_build(e.build, e.src_dir, e.runtime, phash="an older Cinder's")
    old_named(e.build)
    assert e.run() == 0 and e.run() == 0
    assert e.patcher_calls == [("phoenix-2.0.7", False)] and e.boxes == []
    assert e.started == [os.path.join(e.build, "Discord.exe")] * 2


def test_the_old_name_in_cinders_folder_gives_a_good_build(tmp_path):
    # what an updater from before the new name leaves: the new Cinder.exe beside the old name
    e = L.Env(tmp_path)
    old_named(str(tmp_path))
    e.runtime = buildinfo.runtime_in(str(tmp_path))
    assert os.path.basename(e.runtime) == OLD
    assert e.run() == 0 and e.run() == 0
    assert len(e.patcher_calls) == 1 and os.path.isfile(os.path.join(e.build, NEW))


def staged_by_an_old_updater():
    h, w = U.Home(), U.Web()
    L.write(os.path.join(h.paths.app, OLD), b"MZ the old runtime")
    assert h.tick(w) == "exit"
    stage = h.paths.stage("0.15.0")
    old_named(os.path.join(stage, "app"))
    receipt = os.path.join(stage, "staged.json")      # an old updater lists the files under the names it gave them
    s = U.updater.read_json(receipt)
    s["payload"]["app/" + OLD] = s["payload"].pop("app/" + NEW)
    U.updater.write_json(receipt, s)
    assert U.updater.save_state(h.paths, {**h.state(), "stage_sha256": U.updater._digest(receipt)})
    return h, w


def test_an_old_updater_puts_the_new_cinder_in():
    h, w = staged_by_an_old_updater()
    seen = []
    assert U.updater.apply_update(h.paths, "0.15.0", run=lambda c: seen.append(buildinfo.runtime_in(h.paths.app)) or 0, start=h.start, procs={}) == 0
    assert seen == [os.path.join(h.paths.app, OLD)] and h.read("app", OLD) == w.files["cindercore-windows-x86_64.dll"]
    assert h.read("app", "Cinder.exe") == b"MZ Cinder new"


def test_the_old_name_goes_at_the_first_run(tmp_path):
    app, prev = str(tmp_path / "app"), str(tmp_path / "app.prev")
    for d in (app, prev):
        L.write(os.path.join(d, OLD), b"MZ " + os.path.basename(d).encode())
    use = lambda name, folder=app: buildinfo.rename_old_runtime(os.path.join(folder, name), app)        # noqa: E731
    assert use(OLD, prev) == os.path.join(prev, OLD) and os.listdir(prev) == [OLD]                       # not Cinder's app folder
    assert use(OLD) == os.path.join(app, NEW) and os.listdir(app) == [NEW]
    assert use(OLD) == use(NEW) == os.path.join(app, NEW)       # a watcher that still has the old path


def test_nothing_is_deleted_or_replaced_when_both_names_are_there(tmp_path):
    app = tmp_path / "app"
    L.write(str(app / OLD), b"MZ one")
    L.write(str(app / NEW), b"MZ two")
    assert buildinfo.rename_old_runtime(str(app / OLD), str(app)) == str(app / NEW)      # the new name counts
    assert (app / OLD).read_bytes() == b"MZ one" and (app / NEW).read_bytes() == b"MZ two"


def test_a_folder_with_the_new_name_stays(tmp_path):
    app = tmp_path / "app"
    L.write(str(app / OLD), b"MZ one")
    L.write(str(app / NEW / "theirs.txt"), b"theirs")
    assert buildinfo.rename_old_runtime(str(app / OLD), str(app)) == str(app / OLD)
    assert (app / OLD).read_bytes() == b"MZ one" and (app / NEW / "theirs.txt").read_bytes() == b"theirs"


@pytest.mark.parametrize("channel, which", [("", "Cinder"), ("", "app"), ("", OLD), ("ptb", "Cinder"), ("ptb", "ptb"), ("canary", "Cinder"), ("canary", "app")])
def test_nothing_is_renamed_through_a_link(tmp_path, monkeypatch, channel, which):
    app = tmp_path / "Cinder" / channel / "app"
    L.write(str(app / OLD), b"MZ one")
    monkeypatch.setattr(buildinfo, "_is_link", lambda p: os.path.basename(p) == which)
    assert buildinfo.rename_old_runtime(str(app / OLD), str(app)) == str(app / OLD) and os.listdir(app) == [OLD]


@pytest.mark.parametrize("channel", ["ptb", "canary"])
def test_the_other_channels_runtime_gets_the_new_name_too(tmp_path, channel):
    app = tmp_path / "Cinder" / channel / "app"
    L.write(str(app / OLD), b"MZ one")
    assert buildinfo.rename_old_runtime(str(app / OLD), str(app)) == str(app / NEW) and os.listdir(app) == [NEW]


@pytest.mark.skipif(os.environ.get("CINDER_TEST_VM") != "1" or os.name != "nt", reason="makes a junction: only in the test VM")
@pytest.mark.parametrize("link, app", [("Cinder", "Cinder/app"), ("Cinder/app", "Cinder/app"), ("Cinder", "Cinder/ptb/app"), ("Cinder/ptb", "Cinder/ptb/app")])
def test_nothing_is_renamed_through_a_real_junction(tmp_path, link, app):
    import _winapi
    link, app, theirs = tmp_path / link, tmp_path / app, tmp_path / "theirs"
    file = theirs / app.relative_to(link) / OLD
    L.write(str(file), b"MZ theirs")
    link.parent.mkdir(exist_ok=True)
    _winapi.CreateJunction(str(theirs), str(link))
    assert buildinfo._is_link(str(link)) and not buildinfo._is_link(str(theirs))
    assert buildinfo.rename_old_runtime(str(app / OLD), str(app)) == str(app / OLD)
    assert os.listdir(file.parent) == [OLD] and file.read_bytes() == b"MZ theirs"


def test_the_old_name_stays_while_it_cannot_be_renamed(tmp_path, monkeypatch):
    app = str(tmp_path)
    L.write(os.path.join(app, OLD))

    def refused(*_):
        raise PermissionError("in use")
    monkeypatch.setattr(buildinfo.os, "rename", refused)
    assert buildinfo.rename_old_runtime(os.path.join(app, OLD), app) == os.path.join(app, OLD)


def test_cinder_exe_renames_it_before_it_builds(tmp_path, monkeypatch):
    app = tmp_path / "Cinder" / "app"
    L.write(str(app / OLD))
    seen = []
    monkeypatch.setattr(L.cinder, "use_channel", lambda ch: None)
    monkeypatch.setattr(L.cinder, "setup_logging", lambda *a: True)
    monkeypatch.setattr(L.cinder, "CINDER_HOME", str(tmp_path / "Cinder"))
    monkeypatch.setattr(L.cinder, "launch", lambda a: seen.append(a.runtime) or setattr(a, "started", None) or 0)
    monkeypatch.setattr(L.cinder, "show_notes", lambda a: None)
    assert L.cinder.main(["--build-only", "--runtime", str(app / OLD)]) == 0
    assert seen == [str(app / NEW)] and os.listdir(app) == [NEW]


def test_going_back_after_the_first_run_brings_the_old_name_back():
    h, _ = staged_by_an_old_updater()
    left = []

    def run(cmd):      # the new Cinder.exe --build-only: it renames the runtime, then the patch fails
        buildinfo.rename_old_runtime(buildinfo.runtime_in(h.paths.app), h.paths.app)
        left.extend(n for n in os.listdir(h.paths.app) if n in (NEW, OLD))
        return 2
    assert U.updater.apply_update(h.paths, "0.15.0", run=run, start=h.start, procs={}) == 1
    assert left == [NEW]
    assert h.read("app", OLD) == b"MZ the old runtime" and h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert not os.path.exists(os.path.join(h.paths.app, NEW))


def test_going_back_brings_the_old_name_back():
    h = U.Home()
    L.write(os.path.join(h.paths.app, OLD), b"MZ the old runtime")
    assert h.tick(U.Web()) == "exit"
    during = []
    assert U.updater.apply_update(h.paths, "0.15.0", run=lambda c: during.extend(sorted(os.listdir(h.paths.app))) or 2, start=h.start, procs={}) == 1
    assert NEW in during and OLD not in during
    assert h.read("app", OLD) == b"MZ the old runtime" and h.read("app", "Cinder.exe") == b"MZ Cinder old"
    assert not os.path.exists(os.path.join(h.paths.app, NEW))

"""The helpers several files share: one copy where Python can import it, and the same package
hints where it cannot (install/install.sh and install-linux.sh are standalone shell).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_pkg_hints.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import hashlib, os, re, shutil, subprocess, sys, tempfile, unittest

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(PATCHER)
sys.path.insert(0, PATCHER)
sys.path.insert(0, os.path.join(REPO, "install"))
import buildinfo, linux, make_manifest  # noqa: E402

PM_EXE = {"apt": "apt-get", "pacman": "pacman", "dnf": "dnf", "zypper": "zypper"}


def stub_path(t, pm):
    """A PATH with only this package manager on it (a stand-in that does nothing)."""
    d = os.path.join(t, pm)
    os.makedirs(d)
    exe = os.path.join(d, PM_EXE[pm])
    with open(exe, "w") as f:
        f.write("#!/bin/sh\nexit 0\n")
    os.chmod(exe, 0o755)
    return d


def install_sh(path, script):
    """install.sh's functions (its last line, the call of main, left out), then script, under PATH, on a system
    with a package manager of its own (a sandbox can have a read-only /usr; test_linux_needs.py has those)."""
    if os.name == "nt":
        raise unittest.SkipTest("runs install.sh with /bin/sh")
    with open(os.path.join(REPO, "install", "install.sh"), encoding="utf-8") as f:
        lib, entry = f.read().rstrip("\n").rsplit("\n", 1)
    if entry != 'main "$@"':
        raise AssertionError("install.sh must end with the call of main")
    # The installer can exceed Linux's limit for a single argument to sh -c.
    return subprocess.run(["/bin/sh", "-s"], input=lib + "\nfixed_system() { :; }\n" + script + "\n", capture_output=True, text=True,
                          env={"HOME": os.environ["HOME"], "PATH": path}).stdout


def install_linux_sh(path):
    """install-linux.sh's pkgs_for, on its own (the script itself builds and installs)."""
    with open(os.path.join(REPO, "install-linux.sh"), encoding="utf-8") as f:
        fn = re.search(r"^pkgs_for\(\) \{.*?^\}", f.read(), re.M | re.S).group(0)
    return subprocess.run(["/bin/sh", "-c", fn + "\npkgs_for"], capture_output=True, text=True,
                          env={"HOME": os.environ["HOME"], "PATH": path}).stdout.strip()


def test_the_compiler_in_the_settings():
    """The switch "Native code (C++)" names the same package (runtime/core/user_native.cpp compiler_package)."""
    with open(os.path.join(REPO, "runtime", "core", "user_native.cpp"), encoding="utf-8") as f:
        table = "".join(re.findall(r"kPackages\[\]\[2\] = \{(.*)\};", f.read()))
    assert dict(re.findall(r'\{"([^"]+)", "([^"]+)"\}', table)) == {PM_EXE[pm]: linux.PKGS[pm]["cxx"] for pm in PM_EXE}


def test_package_hints_agree():
    """linux.py PKGS/INSTALL_CMD, install.sh (pkg_hint, the prerequisites offer) and install-linux.sh
    name the same packages and the same command for each package manager."""
    import linux_needs
    from unittest import mock
    if os.name == "nt":
        return   # (runs the shell scripts with /bin/sh)
    saved = os.environ.get("PATH", "")
    with tempfile.TemporaryDirectory() as t, mock.patch.object(linux_needs, "fixed_system", lambda: ""):
        for pm in PM_EXE:
            path = stub_path(t, pm)
            os.environ["PATH"] = path
            try:
                assert linux.package_manager() == pm
                for feature in ("dialog", "brotli"):
                    assert install_sh(path, f"pkg_hint {feature}") == linux.install_hint([feature]), (pm, feature)
                for miss, features in ((" brotli", ["python", "brotli"]),
                                       (" python3 tar", ["python", "tar"]),
                                       (" python3 brotli tar", ["python", "brotli", "tar"])):
                    got = install_sh(path, f"miss='{miss}'; preflight_cmds; printf '%s|%s' \"$h\" \"$pf_cmd\"")
                    hint, cmd = got.split("|")
                    want = linux.install_hint(features)
                    assert hint == want, (pm, hint, want)
                    # what sudo runs installs the same packages, without questions
                    packages = want[len(linux.INSTALL_CMD[pm]):].split()
                    assert cmd.split()[-len(packages):] == packages, (pm, cmd)
                assert install_linux_sh(path) == linux.install_hint(["cxx", "node", "npm", "python", "cargo", "git"]), pm
            finally:
                os.environ["PATH"] = saved


def test_the_build_script_names_no_command_with_a_read_only_usr():
    if os.name == "nt":
        return
    with tempfile.TemporaryDirectory() as t:
        path = stub_path(t, "dnf")
        for options, named in (("rw,relatime", True), ("ro,relatime", False)):
            with open(os.path.join(path, "findmnt"), "w") as f:
                f.write(f"#!/bin/sh\necho {options}\n")
            os.chmod(os.path.join(path, "findmnt"), 0o755)
            assert ("sudo dnf install" in install_linux_sh(path)) == named, options


def fake_tools(t, python=True, py_brotli=False, py_venv=False, decoder=None):
    """A PATH with sh's tools, a python3 that has (or lacks) brotli and venv, and maybe a brotli
    command or node. `python3 -m venv DIR` makes DIR/bin/python, which can import brotli."""
    d = os.path.join(t, "bin")
    os.makedirs(d)
    for tool in ("mkdir", "cat", "rm", "printf", "tar", "chmod", "grep", "cut", "head", "sed", "tr",
                 "dirname", "mktemp", "rmdir"):
        real = subprocess.run(["sh", "-c", f"command -v {tool}"], capture_output=True, text=True).stdout.strip()
        if real.startswith("/"):
            try:
                os.symlink(real, os.path.join(d, tool))
            except OSError as e:
                if getattr(e, "winerror", None) != 1314:   # anything but Windows' missing privilege
                    raise
                # Windows without Developer Mode: no symlinks for this user
                raise unittest.SkipTest(f"this system cannot make symlinks for the stand-in tools ({e.strerror})")
    if python:
        with open(os.path.join(d, "python3"), "w") as f:
            f.write(f"""#!/bin/sh
case "$*" in
  *"import brotli"*) exit {0 if py_brotli else 1} ;;
  *"import venv"*) exit {0 if py_venv else 1} ;;
  *"import sys"*) exit 0 ;;
  "-I -m venv "*) mkdir -p "$4/bin"; printf '#!/bin/sh\nexit 0\n' > "$4/bin/python"; chmod +x "$4/bin/python"; exit 0 ;;
esac
exit 1
""")
        os.chmod(os.path.join(d, "python3"), 0o755)
    if decoder:
        with open(os.path.join(d, decoder), "w") as f:
            f.write("#!/bin/sh\nexit 0\n")
        os.chmod(os.path.join(d, decoder), 0o755)
    return d


def preflight_miss(t, want_phoenix, **tools):
    path = fake_tools(t, **tools)
    return install_sh(path, f"os=linux; want_phoenix={want_phoenix}; pf_missing; printf '%s' \"$miss\"")


def test_brotli_only_when_a_download_has_no_other_decoder():
    cases = [
        # (download?, tools, what pf_missing reports)
        ("1", dict(py_brotli=False, py_venv=False), " brotli"),
        ("", dict(py_brotli=False, py_venv=False), ""),                  # no download: no decoder needed
        ("1", dict(py_brotli=True, py_venv=False), ""),                   # python3's brotli decodes it
        ("1", dict(py_brotli=False, py_venv=False, decoder="brotli"), ""),
        ("1", dict(py_brotli=False, py_venv=False, decoder="node"), ""),
        ("1", dict(py_brotli=False, py_venv=True), ""),                   # venv there: nothing to install
        ("1", dict(python=False), " python3 brotli"),
        ("", dict(python=False), " python3"),
    ]
    for want, tools, miss in cases:
        with tempfile.TemporaryDirectory() as t:
            assert preflight_miss(t, want, **tools) == miss, (want, tools)


def test_the_same_file_is_known_without_cmp():
    """Fedora's and Arch's small systems have no cmp: the user's own `discord` was then never saved and the install failed."""
    with tempfile.TemporaryDirectory() as t:
        path = fake_tools(t)
        os.symlink(shutil.which("sha256sum") or shutil.which("shasum") or "none", os.path.join(path, "sha256sum"))
        for name, text in (("a", "one"), ("b", "one"), ("c", "two")):
            with open(os.path.join(t, name), "w") as f:
                f.write(text)
        out = install_sh(path, f"sha_cmd=sha256sum; cd '{t}'; for f in a b c none; do keep_same a $f && echo $f; keep_same none $f && echo no; done; "
                               "sha_cmd=; keep_same a b && echo b; keep_same a c && echo no; sha_cmd=true; keep_same a b && echo no; :")
        assert out == "a\nb\nb\n", out


def test_a_late_discord_download_checks_for_brotli_first():
    """--check-update can download Discord too (install_offered, after "Update Discord"): the same
    preflight runs before it, so a missing brotli stops it before the download, with the
    command that installs it, not in the middle of unpacking."""
    with tempfile.TemporaryDirectory() as t:
        path = fake_tools(t, py_brotli=False, py_venv=False)
        offers = os.path.join(t, "offers")
        with open(offers, "w") as f:
            f.write("Latest|2.0.1|https://example.invalid/full.distro|abc\n")
        stubs = ("head_size() { echo 1; }; phoenix_room() { :; }; draw_plan() { :; }; end_plan() { :; }; "
                 "get_phoenix() { echo DOWNLOADED; }; say() { printf '%s\\n' \"$*\"; }; ")
        out = install_sh(path, f"{stubs} os=linux dry_run= gui=1 yes=1 want_phoenix= offers={offers} "
                               f"channel=stable state_dir={t}/state; install_offered 2>&1")
        assert "DOWNLOADED" not in out and "Cinder needs: brotli." in out, out


def test_the_brotli_venv_is_not_in_the_temp_folder():
    """brotli_python's venv is a new folder beside Discord's app, not in $work: on a /tmp mounted noexec
    its brotli module (a C extension) cannot load. Nothing of it is in the data folder, which can be a
    link to a shared one. A dry run would have it in $work, and makes none."""
    with tempfile.TemporaryDirectory() as t:
        path = fake_tools(t, py_brotli=False, py_venv=True)
        work, state, apps = (os.path.join(t, n) for n in ("work", "state", "apps"))
        os.makedirs(work)
        folders = f"work={work}; state_dir={state}; owned_default={apps}/cinder-phoenix"
        got = install_sh(path, f"{folders}; dry_run=; brotli_python")
        assert re.fullmatch(re.escape(apps) + r"/\.cinder-brotli\.\w{6}/bin/python", got) and os.path.isfile(got), got
        assert not os.path.exists(state) and not os.path.exists(os.path.join(work, "brotli-venv"))
        os.remove(os.path.join(work, "brotli-venv.made"))      # (that run ends here; its folder is now another run's)
        got = install_sh(path, f"{folders}; dry_run=1; brotli_venv")
        assert got == os.path.join(work, "brotli-venv"), got
        marker = os.path.join(state, ".brotli-venv", "marker")
        os.makedirs(os.path.dirname(marker))
        open(marker, "w").close()
        before = os.listdir(apps)
        got = install_sh(path, f"{folders}; dry_run=1; brotli_python || echo refused; cleanup")
        assert got == "refused\n" and os.path.isfile(marker) and os.listdir(apps) == before == [before[0]], got
        assert not os.path.exists(os.path.join(work, "brotli-venv"))
    with tempfile.TemporaryDirectory() as t:
        assert install_sh(fake_tools(t, py_brotli=True), "brotli_python") == "python3"


def test_the_module_from_pypi_is_one_known_file():
    """Both copies take the same version by the same hashes, and pip runs no code to build it."""
    import linux_discord
    from unittest import mock
    if os.name == "nt":
        return
    must = ["--only-binary", ":all:", "--require-hashes", "--no-deps", "-r"]
    asked = []

    def quiet(cmd, timeout=None):
        if "venv" in cmd:
            os.makedirs(cmd[-1])
        if "pip" in cmd:
            with open(cmd[-1]) as f:
                asked.append((cmd, f.read()))
        return 1 if linux_discord.IMPORT_BROTLI in cmd else 0

    with tempfile.TemporaryDirectory() as t:
        with mock.patch.object(linux_discord, "_quiet", quiet), mock.patch.object(linux_discord.shutil, "which", lambda n: None):
            linux_discord.decoder(os.path.join(t, "discord"))
        path = fake_tools(t, py_brotli=False)
        with open(os.path.join(path, "python3"), "w") as f:       # (its venv has a python that writes down what pip is asked)
            f.write(f"""#!/bin/sh
[ "$3" = venv ] || exit 1
mkdir -p "$4/bin"
printf '%s\\n' '#!/bin/sh' 'printf "%s " "$@" >"{t}/args"; for f in "$@"; do :; done; cat "$f" >"{t}/file"' >"$4/bin/python"
chmod +x "$4/bin/python"
""")
        os.makedirs(os.path.join(t, "work"))
        assert install_sh(path, f"work={t}/work state_dir={t}/state owned_default={t}/apps/phoenix dry_run=; brotli_python").endswith("/bin/python")
        (cmd, wants), = asked
        with open(os.path.join(t, "args")) as a, open(os.path.join(t, "file")) as f:
            args, file = a.read().split(), f.read()
        assert "--no-cache-dir" in cmd and "--no-cache-dir" in args       # (nothing is left in the home)
    assert cmd[-6:-1] == must and args[-6:-1] == must, (cmd, args)
    assert wants == file and re.fullmatch(r"brotli==[\d.]+( \\\n +--hash=sha256:[0-9a-f]{64}){7}\n", file), file


def test_the_deb_needs_no_venv():
    sys.path.insert(0, os.path.join(REPO, "install", "linux-pkg"))
    import make_deb
    deps = [d.strip() for d in make_deb.DEPENDS.split(",")]
    assert not any("venv" in d for d in deps), deps
    assert "python3-brotli | brotli" in deps, deps   # Discord's package needs a decoder
    assert "openssh-client" in deps, deps            # ssh-keygen checks the release's signature


def test_one_sha256_file():
    """One copy: buildinfo's, which linux.py and make_manifest.py (and make_fixtures.py) use."""
    assert linux.sha256_file is buildinfo.sha256_file
    assert make_manifest.sha256_file is buildinfo.sha256_file
    # (a closed file in a temporary folder: Windows won't open a NamedTemporaryFile a second time)
    data = os.urandom(5_000_000)
    with tempfile.TemporaryDirectory() as t:
        path = os.path.join(t, "data")
        with open(path, "wb") as f:
            f.write(data)
        assert buildinfo.sha256_file(path) == hashlib.sha256(data).hexdigest()


def test_patcher_hashes_keep_their_values():
    """One hasher, two file lists, each keying its own cache (symbols-cache.json; build.json): the
    digests are plain SHA-256 over name, NUL, content, so another hasher is no reason to rescan or rebuild."""
    h = hashlib.sha256()
    for name in linux.app_modules():
        with open(os.path.join(PATCHER, name), "rb") as f:
            h.update(name.encode() + b"\0" + f.read())
    saved = linux.scanner_binary
    try:
        linux.scanner_binary = lambda: None
        assert linux.patcher_hash() == h.hexdigest()
        # with a scanner its hash joins in: a new cinder-scan rescans
        # delete=False: Windows cannot open a NamedTemporaryFile a second time while it is open
        with tempfile.NamedTemporaryFile(delete=False) as f:
            f.write(b"\x7fELF scanner")
        try:
            linux.scanner_binary = lambda: f.name
            joined = hashlib.sha256(f"{h.hexdigest()}\0{buildinfo.sha256_file(f.name)}".encode()).hexdigest()
            assert linux.patcher_hash() == joined
        finally:
            os.unlink(f.name)
    finally:
        linux.scanner_binary = saved
    h = hashlib.sha256()
    for name in buildinfo.PATCHER_FILES:
        h.update(name.encode() + b"\0")
        with open(os.path.join(PATCHER, name), "rb") as f:
            h.update(f.read())
    assert buildinfo.patcher_hash() == h.hexdigest()


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
            except unittest.SkipTest as e:
                print("skipped", name, "-", e)
                continue
            print("ok", name)

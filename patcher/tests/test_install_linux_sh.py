"""install-linux.sh, the installer of a checkout: which build of the runtime it installs. The builds themselves
and linux.py are stand-ins.

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_install_linux_sh.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import os, shutil, subprocess, sys, tempfile, unittest

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def write(path, text, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    os.chmod(path, mode)


@unittest.skipUnless(sys.platform == "linux" and os.uname().machine == "x86_64" and all(map(shutil.which, ("gcc", "g++", "objcopy", "strip"))),
                     "needs Linux on x86-64 with gcc and binutils")
class InstallLinux(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = os.path.join(tmp.name, "checkout")
        bin_dir = os.path.join(tmp.name, "bin")
        for name in ("install-linux.sh", "runtime/tools/strip_lib.sh"):
            os.makedirs(os.path.dirname(os.path.join(self.repo, name)), exist_ok=True)
            shutil.copy(os.path.join(REPO, name), os.path.join(self.repo, name))
        write(os.path.join(self.repo, "runtime/third_party/quickjs/quickjs.c"), "")
        write(os.path.join(self.repo, "runtime/build.sh"), 'cd "$(dirname "$0")"; mkdir -p out; echo "int f(void) { return 1; }" | gcc -x c -g -shared -fPIC - -o out/libcinder.so\n')
        write(os.path.join(self.repo, "patcher/linux.py"), "import os, sys\nif '--find-phoenix' in sys.argv and os.environ.get('NO_PHOENIX'): sys.exit('cinder: no Phoenix')\nprint(*sys.argv[1:], sep='\\n')\n")
        for name, says in (("rustc", "rustc 1.90.0"), ("cargo", ""), ("node", "26"), ("npm", ""), ("git", "")):
            write(os.path.join(bin_dir, name), f"#!/bin/sh\necho {says}\n", 0o755)
        self.env = dict(os.environ, PATH=bin_dir + os.pathsep + os.environ["PATH"])
        self.env.pop("CINDER_SANITIZE", None)

    def run_it(self, *args, **env):
        r = subprocess.run(["sh", os.path.join(self.repo, "install-linux.sh"), *args], env=dict(self.env, **env),
                           capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.split("--install\n", 1)[1].split()

    def test_installs_a_copy_without_debug_information(self):
        args = self.run_it("--desktop-id", "none")
        self.assertEqual(args, ["--runtime", "runtime/out/stripped/libcinder.so", "--desktop-id", "none"])
        sections = [subprocess.run(["readelf", "-S", "-W", os.path.join(self.repo, "runtime/out", so)], capture_output=True, text=True).stdout
                    for so in ("libcinder.so", "stripped/libcinder.so")]
        self.assertEqual([".debug_info" in s for s in sections], [True, False])

    def test_dev_and_sanitizer_builds_keep_theirs(self):
        self.assertEqual(self.run_it("--dev"), ["--dev"])
        self.assertEqual(self.run_it(CINDER_SANITIZE="address"), [])

    def test_a_runtime_that_was_named_wins(self):
        self.assertEqual(self.run_it("--runtime", "/mine.so")[-2:], ["--runtime", "/mine.so"])   # argparse takes the last

    def test_without_phoenix_nothing_is_built(self):
        r = subprocess.run(["sh", os.path.join(self.repo, "install-linux.sh")], env=dict(self.env, NO_PHOENIX="1"), capture_output=True, text=True, timeout=60)
        self.assertEqual((r.returncode, r.stdout, r.stderr), (1, "", "cinder: no Phoenix\n"))
        self.assertFalse(os.path.exists(os.path.join(self.repo, "runtime/out")))

    def test_without_a_strip_that_works_the_build_is_installed_as_it_is(self):
        self.assertEqual(self.run_it(STRIP="false"), [])


if __name__ == "__main__":
    unittest.main()

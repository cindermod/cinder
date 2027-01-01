import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import release_day

GOOD = {'version': '1.2.3', 'installer': 'https://cinder.inimi.dev/dl/1.2.3/CinderInstaller-windows-x86_64.exe',
        'installerSize': 26_000_000, 'installerSha256': 'ab' * 32}


def manifest(**changes):
    file = {'name': release_day.NAME, 'os': 'windows', 'arch': 'x86_64', 'role': 'gui-installer',
            'size': 27_000_000, 'sha256': 'cd' * 32, 'url': '1.2.4/' + release_day.NAME} | changes
    return {'version': '1.2.4', 'files': [{'os': 'windows', 'arch': 'x86_64', 'role': 'app'}, file]}


class LinuxComparison(unittest.TestCase):
    def setUp(self):
        self.release = dict(GOOD, linuxVersion='1.1.0', systems=['windows', 'linux'])
        self.bundle = {'name': 'cinder-linux-x86_64.tar.gz', 'url': '1.1.0/cinder-linux-x86_64.tar.gz',
                       'os': 'linux', 'arch': 'x86_64', 'role': 'bundle', 'size': 6000000, 'sha256': '34' * 32}
        self.script = {'name': 'install.sh', 'url': 'install.sh', 'os': 'any', 'arch': 'any',
                       'role': 'script', 'size': 42000, 'sha256': '56' * 32}
        self.linux = {'name': 'cinder', 'version': '1.1.0', 'systems': ['linux'], 'files': [self.bundle, self.script]}

    def test_linux_can_ship_first_or_share_the_windows_version(self):
        for version in ('1.0.1', '1.1.0', '1.2.3'):
            site = dict(self.release, version=version, installer=GOOD['installer'].replace('1.2.3', version))
            before = json.dumps(site)
            self.assertEqual(release_day.check_linux(site, self.linux), '1.1.0')
            self.assertEqual(json.dumps(site), before)

    def test_linux_check_never_edits_windows(self):
        with mock.patch.object(release_day, 'RELEASE') as site, mock.patch.object(release_day, 'Path') as path:
            site.read_text.return_value = json.dumps(self.release)
            path.return_value.read_text.return_value = json.dumps(self.linux)
            with contextlib.redirect_stdout(io.StringIO()):
                release_day.main(['--check-linux', 'linux/manifest.json'])
            path.return_value.read_text.return_value = json.dumps(manifest())
            with self.assertRaisesRegex(SystemExit, 'Linux manifest'):
                release_day.main(['--check-linux', 'windows/manifest.json'])
            site.write_bytes.assert_not_called()
            site.write_text.assert_not_called()

    def test_different_release_or_missing_linux(self):
        for change in ({'systems': ['windows']}, {'systems': ['windows', 'linux']}, {'name': 'other'}, {'version': '1.0.1'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                release_day.check_linux(self.release, self.linux | change)
        for change in ({'systems': ['windows']}, {'linuxVersion': ''}, {'linuxVersion': '1.1.1'}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                release_day.check_linux(self.release | change, self.linux)

    def test_missing_duplicated_and_inconsistent_entries(self):
        for files in ([], [self.bundle, self.script, {'os': 'windows'}], [self.script], [self.bundle], [self.bundle, self.script, self.bundle],
                      [self.bundle, self.script | {'url': '1.1.0/install.sh'}], [self.bundle, self.script | {'size': True}],
                      [self.bundle | {'sha256': ''}, self.script], [self.bundle | {'arch': 'aarch64'}, self.script],
                      [self.bundle | {'url': '1.0.1/cinder-linux-x86_64.tar.gz'}, self.script]):
            with self.subTest(files=files), self.assertRaises(ValueError):
                release_day.check_linux(self.release, self.linux | {'files': files})


class ReleaseDay(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.release = self.folder / 'release.json'
        self.before = json.dumps({'released': True, **GOOD}, indent=2).replace('true,', 'true,\n  "systems": ["windows"],')
        self.release.write_text(self.before, encoding='utf-8')
        patch = mock.patch.object(release_day, 'RELEASE', self.release)
        patch.start()
        self.addCleanup(patch.stop)

    def run_with(self, content, *options):
        path = self.folder / 'manifest.json'
        path.write_text(json.dumps(content), encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()):
            release_day.main([*options, str(path)])

    def test_the_site_now(self):
        release_day.check(json.loads((release_day.HERE / 'components/release.json').read_text(encoding='utf-8')))

    def test_refuses_what_is_missing_or_wrong(self):
        self.assertEqual(release_day.check(GOOD), GOOD)
        for key in GOOD:
            with self.subTest(missing=key), self.assertRaisesRegex(ValueError, key):
                release_day.check({name: value for name, value in GOOD.items() if name != key})
        for key, wrong in [('version', '1.2'), ('version', '1.2.4'), ('installer', GOOD['installer'].replace('https', 'http')),
                           ('installer', GOOD['installer'].replace('1.2.3', '1.2.2')), ('installerSize', '26000000'),
                           ('installerSize', 26.1), ('installerSize', True), ('installerSize', -5),
                           ('installerSha256', 'AB' * 32), ('installerSha256', 'ab' * 31), ('installerSha256', 'ab' * 32 + '\n'),
                           ('installerSha256', 'sha256:' + 'ab' * 32)]:
            with self.subTest(key=key, wrong=wrong), self.assertRaises(ValueError):
                release_day.check(GOOD | {key: wrong})

    def test_writes_all_four_together(self):
        self.run_with(manifest())
        after = self.release.read_text(encoding='utf-8')
        self.assertEqual({key: json.loads(after)[key] for key in GOOD}, {
            'version': '1.2.4', 'installer': GOOD['installer'].replace('1.2.3', '1.2.4'),
            'installerSize': 27_000_000, 'installerSha256': 'cd' * 32})
        self.assertIn('"systems": ["windows"],\n', after)
        self.run_with(manifest(), '--check')

    def test_check_changes_nothing(self):
        with self.assertRaisesRegex(SystemExit, 'installerSha256'):
            self.run_with(manifest(), '--check')
        self.assertEqual(self.release.read_text(encoding='utf-8'), self.before)

    def test_refuses_an_old_checksum_beside_the_new_file(self):
        self.run_with(manifest())
        self.release.write_text(self.release.read_text(encoding='utf-8').replace('cd' * 32, 'ab' * 32), encoding='utf-8')
        with self.assertRaisesRegex(SystemExit, 'installerSha256'):
            self.run_with(manifest(), '--check')

    def test_refuses_a_bad_manifest(self):
        for wrong in ({'files': []}, {}, manifest(sha256='x'), manifest(size=0), manifest(arch='aarch64'),
                      manifest(url=release_day.NAME), manifest(url='1.2.3/' + release_day.NAME)):
            with self.subTest(wrong=wrong), self.assertRaisesRegex(SystemExit, 'FAILED'):
                self.run_with(wrong)
            self.assertEqual(self.release.read_text(encoding='utf-8'), self.before)

    def test_the_file_beside_the_manifest_has_to_be_the_same(self):
        installer = self.folder / '1.2.4' / release_day.NAME
        installer.parent.mkdir()
        data = b'x' * 1_000_001
        installer.write_bytes(data)
        with self.assertRaisesRegex(SystemExit, 'is not the file'):
            self.run_with(manifest(size=len(data)))
        self.assertEqual(self.release.read_text(encoding='utf-8'), self.before)
        self.run_with(manifest(size=len(data), sha256=hashlib.sha256(data).hexdigest()))


if __name__ == '__main__':
    unittest.main()

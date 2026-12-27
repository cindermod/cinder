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

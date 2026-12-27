"""Run from website/ with python3 -m unittest."""
from pathlib import Path
import subprocess
import tempfile
import unittest

import build
import changelog
import seo

TEXT = [{'kind': 'text', 'text': 'A thing.', 'to': ''}]
NOTES = 'One sentence.\n\n# New\n- A thing.\n\n# Fixed\n- Another.\n\nHelp: https://example.org\n'
OUT = {'released': True, 'version': '1.0.1'}


class ChangelogTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repo = Path(folder.name)
        self.folder = self.repo / changelog.FOLDER
        self.folder.mkdir(parents=True)
        self.git('init', '-q')
        self.git('-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty',
                 '-m', 'chore: start', '--date=2026-12-25T12:00:00Z')
        self.git('tag', '--no-sign', 'v1.0.0')
        for version in ('1.0.0', '1.0.1', '1.0.2', '1.0.10'):
            (self.folder / f'{version}.txt').write_text(NOTES, encoding='utf-8')
        self.plan('# Planned for 1.0.2\n- More.\n')

    def git(self, *args):
        subprocess.run(['git', '-C', str(self.repo), *args], check=True, capture_output=True)

    def plan(self, text):
        (self.folder / 'next.txt').write_text(text, encoding='utf-8')

    def versions(self, state):
        return [entry['version'] for entry in changelog.changelog(self.repo, state)['released']]

    def test_only_what_is_out(self):
        self.assertEqual(self.versions({'released': False}), [])
        self.assertEqual(self.versions(OUT | {'version': '1.0.0'}), ['1.0.0'])
        self.assertEqual(self.versions(OUT), ['1.0.1', '1.0.0'])
        # 1.0.1 and 1.0.2 have a text and no tag, so they never came out.
        self.assertEqual(self.versions(OUT | {'version': '1.0.10'}), ['1.0.10', '1.0.0'])
        with self.assertRaisesRegex(ValueError, '1.0.3.txt is missing'):
            self.versions(OUT | {'version': '1.0.3'})

    def test_one_version_can_ship_on_each_platform_in_either_order(self):
        for name in ('1.1.0', '1.1.0-linux'):
            (self.folder / f'{name}.txt').write_text(NOTES, encoding='utf-8')
        self.plan('# Planned for 1.1.0\n- More.\n')
        for windows in (False, True):
            for linux in (False, True):
                state = OUT | {'version': '1.1.0' if windows else '1.0.1', 'linuxVersion': '1.1.0' if linux else '',
                               'systems': ['windows', 'linux'] if linux else ['windows']}
                data = changelog.changelog(self.repo, state)
                newest = {e['version'] for e in data['released'] if e['newest']}
                self.assertEqual(newest, {state['version']} | ({'1.1.0-linux'} if linux else set()))
                self.assertEqual(bool(data['planned']), not windows)

    def test_linux_has_releases_of_its_own(self):
        for version in ('1.1.0-linux', '1.1.1-linux', '1.0.1-linux'):
            (self.folder / f'{version}.txt').write_text(NOTES, encoding='utf-8')
        self.git('tag', '--no-sign', 'v1.0.1-linux')
        self.assertEqual(self.versions(OUT | {'systems': ['windows'], 'linuxVersion': ''}), ['1.0.1', '1.0.0'])
        both = OUT | {'systems': ['windows', 'linux'], 'linuxVersion': '1.1.0'}
        shown = changelog.changelog(self.repo, both)['released']
        self.assertEqual([(e['version'], e['title'], e['newest']) for e in shown], [
            ('1.1.0-linux', '1.1.0 for Linux', True), ('1.0.1', '1.0.1', True), ('1.0.1-linux', '1.0.1 for Linux', False), ('1.0.0', '1.0.0', False)])
        self.assertIsNotNone(shown[2]['date'])   # the day of its own tag
        self.assertEqual((changelog.planned(self.repo, both) or {}).get('version'), '1.0.2')    # a higher number for Linux ends no plans
        with self.assertRaisesRegex(ValueError, '1.1.2-linux.txt is missing'):
            self.versions(both | {'linuxVersion': '1.1.2'})
        page = ''.join(f'<section class="version" id="{e["version"]}">' for e in shown)
        changelog.check(page, both)
        for text, state in ((page.replace('1.1.0-linux', '1.1.1-linux'), both), (page, OUT), (page.replace('id="1.0.1"', 'id="1.0.2"'), both)):
            with self.assertRaises(ValueError):
                changelog.check(text, state)

    def test_the_text_of_a_release(self):
        newest, first = changelog.changelog(self.repo, OUT)['released']
        self.assertEqual(newest['parts'], [
            {'title': '', 'texts': [[{'kind': 'text', 'text': 'One sentence.', 'to': ''}]], 'items': []},
            {'title': 'New', 'texts': [], 'items': [TEXT]},
            {'title': 'Fixed', 'texts': [], 'items': [[{'kind': 'text', 'text': 'Another.', 'to': ''}]]}])
        self.assertIsNone(newest['date'])   # prepared before its tag
        self.assertRegex(first['date'], r'^20\d\d-\d\d-\d\d$')
        for text in ('- A thing.', '# New\n\n# Fixed\n- A thing.'):
            with self.assertRaises(ValueError, msg=text):
                changelog.parts('x.txt', text)

    def test_the_three_marks(self):
        def short(text):
            return [(p['kind'], p['text']) + ((p['to'],) if p['to'] else ()) for p in changelog.marked(text)]
        self.assertEqual(short('**New.** Put a `.tsx` file in. [See all](/library#a) now'), [
            ('bold', 'New.'), ('text', ' Put a '), ('code', '.tsx'), ('text', ' file in. '), ('link', 'See all', '/library#a'), ('text', ' now')])
        for text in ('2 ** 3 ** 4', '**open', 'a * b', '` `', '`open', '[x]', '[x] (/a)', '[x](a)', '[x](https://example.org)',
                     '[x](//example.org)', '[x](javascript:alert(1))', '_x_', '# x', '<b>x</b>', '&lt;', '![x]'):
            self.assertEqual(short(text), [('text', text)], text)

    def test_the_page_has_the_words_of_the_release(self):
        page = self.folder / '1.0.1.md'
        page.write_text(NOTES.replace('A thing', '**A** `thing`'), encoding='utf-8')
        newest = changelog.changelog(self.repo, OUT)['released'][0]
        self.assertEqual([p['kind'] for p in newest['parts'][1]['items'][0]], ['bold', 'text', 'code', 'text'])
        page.write_text(NOTES.replace('A thing', '**Another** thing'), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'the same words'):
            changelog.changelog(self.repo, OUT)
        (self.folder / '1.0.1.txt').write_text(NOTES.replace('A thing', '**A** thing'), encoding='utf-8')
        page.unlink()   # the text of a release has no marks
        newest = changelog.changelog(self.repo, OUT)['released'][0]
        self.assertEqual(newest['parts'][1]['items'][0][0]['text'], '**A** thing.')

    def test_plans_end_with_their_release(self):
        self.assertEqual(changelog.planned(self.repo, OUT), {'version': '1.0.2', 'items': [[{'kind': 'text', 'text': 'More.', 'to': ''}]]})
        for version in ('1.0.2', '1.0.10'):
            self.assertIsNone(changelog.planned(self.repo, OUT | {'version': version}))
        for text in ('# Next\n- A', '# Planned for soon\n- A', '# Planned for 1.0.2\nSoon.', '- A'):
            self.plan(text)
            with self.assertRaises(ValueError, msg=text):
                changelog.planned(self.repo, OUT)

    def test_the_finished_page(self):
        def page(*versions, planned='1.0.2'):
            return f'<h2>Planned for <!-- -->{planned}</h2>' + ''.join(f'<section class="version" id="{v}">' for v in versions)
        changelog.check(page('1.0.1', '1.0.0'), OUT)
        for text in (page('1.0.0'), page(), page('1.0.2', '1.0.1'), page('1.0.0', '1.0.1'), page('1.0.1', planned='1.0.1')):
            with self.assertRaises(ValueError, msg=text):
                changelog.check(text, OUT)

    def test_ours(self):
        folder = build.REPO / changelog.FOLDER
        for file in folder.iterdir():
            text, marks = changelog.text_of(folder, file.stem)   # stops when the words differ, also before the release
            for part in changelog.parts(file.name, text, marks):
                for piece in sum(part['texts'] + part['items'], []):
                    self.assertNotRegex(piece['text'], r'\*\*|`|\]\(|\s[-–—]\s', file.name)
        for file in folder.glob('*.txt'):
            self.assertLessEqual(len(file.read_text(encoding='utf-8')), 4000, file.name)   # tools/release.py takes no more
        changelog.changelog(build.REPO, seo.release())

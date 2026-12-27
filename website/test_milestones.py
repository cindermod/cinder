"""Run from website/ with python3 -m unittest."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import milestones


class MilestoneTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repo = Path(folder.name) / 'repo'
        self.repo.mkdir()
        self.git('init', '-q')
        self.file = Path(folder.name) / 'milestones.json'
        self.known()

    def git(self, *args, day='2026-12-01'):
        env = {**os.environ, 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1',
               'GIT_AUTHOR_DATE': f'{day}T12:00:00Z', 'GIT_COMMITTER_DATE': f'{day}T12:00:00Z'}
        return subprocess.run(['git', '-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', *args],
                              cwd=self.repo, env=env, check=True, capture_output=True, encoding='utf-8').stdout.strip()

    def commit(self, message, day='2026-12-01'):
        self.git('commit', '-q', '--allow-empty', '-m', message, day=day)
        return self.git('rev-parse', 'HEAD')

    def known(self, earlier=(), change=None):
        self.file.write_text(json.dumps({'earlier': list(earlier), 'change': change or {}}), encoding='utf-8')

    def shown(self):
        return [(m['day'], m['text']) for m in milestones.milestones(self.repo, self.file)]

    def test_the_line_of_a_commit(self):
        self.commit('feat: a\n\nWhy.\n\nX-Milestone: Themes work on Linux.\nRelease-As: 1.0.0', '2026-12-02')
        self.commit('fix: b\n\nNothing big.', '2026-12-03')
        self.commit('fix: c\n\nX-Milestone: in the middle of a text, so not at the end.\n\nMore text.', '2026-12-04')
        self.known([{'date': '2026-11-30', 'text': 'The first commit.'}])
        self.assertEqual(self.shown(), [('2 Dec 2026', 'Themes work on Linux.'), ('30 Nov 2026', 'The first commit.')])

    def test_a_merge_can_have_one(self):
        self.commit('chore: start')
        self.git('checkout', '-q', '-b', 'other')
        self.commit('feat: a')
        self.git('checkout', '-q', '-')
        self.git('merge', '-q', '--no-ff', 'other', '-m', 'chore: merge\n\nX-Milestone: Cinder 1.0.0 is out.', day='2026-12-05')
        self.assertEqual(self.shown(), [('5 Dec 2026', 'Cinder 1.0.0 is out.')])

    def test_changed_left_out_and_twice(self):
        typo = self.commit('feat: a\n\nX-Milestone: Themse work on Linux.', '2026-12-02')
        gone = self.commit('feat: b\n\nX-Milestone: This was taken back.', '2026-12-03')
        self.commit('feat: c\n\nX-Milestone: 200 plugins work.', '2026-12-04')
        self.commit('feat: d\n\nX-Milestone: 200 Plugins work.', '2026-12-05')
        self.commit('feat: e\n\nX-Milestone: ' + 'long ' * 40, '2026-12-06')
        self.known(change={typo: 'Themes work on Linux.', gone: None})
        self.assertEqual(self.shown(), [('5 Dec 2026', '200 Plugins work.'), ('2 Dec 2026', 'Themes work on Linux.')])

    def test_none_is_dropped(self):
        self.commit('chore: start')
        self.known({'date': f'2026-11-{n:02}', 'text': f'Milestone number {n}.'} for n in range(1, 21))
        self.assertEqual(self.shown()[0], ('20 Nov 2026', 'Milestone number 20.'))
        self.assertEqual(self.shown()[-1], ('1 Nov 2026', 'Milestone number 1.'))
        self.assertEqual(len(self.shown()), 20)

    def test_a_shallow_copy_is_refused(self):
        self.commit('feat: a')
        self.commit('feat: b')
        copy = self.repo.parent / 'copy'
        self.git('clone', '-q', '--depth', '1', self.repo.as_uri(), str(copy))
        with self.assertRaisesRegex(ValueError, 'fetch-depth'):
            milestones.milestones(copy, self.file)

    def test_ours(self):
        for entry in json.loads((milestones.HERE / 'milestones.json').read_text(encoding='utf-8'))['earlier']:
            self.assertTrue(milestones.good(entry['text']), entry)


if __name__ == '__main__':
    unittest.main()

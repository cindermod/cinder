"""Run from website/ with python3 -m unittest."""
import json
from html import unescape
import re
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import build
import build_coverage as coverage
import handbook


class SiteTests(unittest.TestCase):
    def setUp(self):
        self.rows = json.loads((build.HERE / 'data/builds.json').read_text(encoding='utf-8'))

    def test_complete_matrix(self):
        self.assertEqual(len(coverage.matrix(self.rows)), 18)
        for rows in (self.rows[:-1], self.rows[:-1] + self.rows[:1],
                     self.rows[1:] + [dict(self.rows[0], build='../invalid')]):
            with self.assertRaises(ValueError):
                coverage.matrix(rows)

    def test_distinct_feed_and_map_states(self):
        row = dict(platform='linux', arch='x64')
        for field, value, expected in [('map', 'signed', 'signed'), ('map', 'unsigned', 'unsigned'),
                                       ('map', 'missing', 'scan'), ('error', 'HTTP 500', 'unknown'),
                                       ('map', 'invalid-signature', 'unknown')]:
            self.assertEqual(coverage.state({**row, field: value}), expected)
        self.assertEqual(coverage.state(dict(row, arch='arm64', error='HTTP 500')), 'absent')

    def test_guide_examples(self):
        # Listings must show exactly what check_examples.py compiles, even after highlighting.
        examples = build.HERE / 'examples'
        remaining = {f.relative_to(examples).as_posix() for f in examples.rglob('*') if f.is_file()}
        for key in handbook.LESSONS:
            with self.subTest(key=key):
                page = handbook.chapter(key)
                self.assertNotIn('@@file:', page)
                listings = re.findall(r'<figcaption>(.*?)</figcaption><pre><code>(.*?)</code>', page, re.S)
                for caption, code in listings:
                    name = caption.removeprefix('runtime/')
                    self.assertIn(name, remaining)
                    remaining.remove(name)
                    plain = unescape(re.sub(r'<[^>]+>', '', code))
                    self.assertEqual(plain, (examples / name).read_text(encoding='utf-8').strip())
        self.assertFalse(remaining, f'Examples missing from the guide: {remaining}')

    def test_preview(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'preview'
            with patch.object(build, 'OUTPUT', out):
                build.build()
                self.assertEqual((out / 'builds.html').read_text(encoding='utf-8').count('<td>'), 18)
                install = (out / 'install.html').read_text(encoding='utf-8')
                for key in ('windows', 'mac', 'linux'):
                    self.assertIn(f'href="#{key}" id="pick-{key}"', install)
                    self.assertIn(f'<section class="setup-guide" id="{key}">', install)
                    self.assertIn(f'id="{key}-primary" checked', install)
                    self.assertIn(f'for="{key}-other"', install)
                for key in ('updates', 'discord', 'remove'):
                    self.assertIn(f'<details id="{key}">', install)
                dev = (out / 'developers.html').read_text(encoding='utf-8')
                self.assertEqual(dev.count('onBeforeMessageSend(_, msg)'), 2)
                self.assertIn('aria-current="page" href="developers.html"', dev)
                self.assertIn('runtime/plugins/wave/index.ts', dev)
                self.assertIn('src/plugins/wave/index.ts', dev)
                about = (out / 'project.html').read_text(encoding='utf-8')
                self.assertGreaterEqual(about.count('<details>'), 100)
                self.assertIn('Zerebos', about)
                self.assertEqual(about.count('<img width="92"'), 4)
                self.assertEqual(about.count('href="mailto:contact@inimi.dev"'), 1)
                for label in ('Email Inimi at contact@inimi.dev', 'Inimi on GitHub', 'Ray on GitHub', 'SoulThread on GitHub',
                              'nathan on GitHub', 'Inimi&#x27;s website', 'SoulThread&#x27;s website'):
                    self.assertIn(f'aria-label="{label}" title="{label}"><svg', about)
                for html in ['<a href="#missing">', '<a download href="index.html">',
                             '<a href="missing.html">', '<img src="https://example.org/a.png">']:
                    (out / 'extra.html').write_text(html, encoding='utf-8')
                    with self.assertRaises(ValueError):
                        build.check_preview()

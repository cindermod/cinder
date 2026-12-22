"""Run from website/ with python3 -m unittest."""
import json
from html import unescape
import re
from pathlib import Path
import tempfile
import unittest

import build
import build_coverage as coverage
import handbook
from check_export import PreviewCheck


class SiteTests(unittest.TestCase):
    def test_visible_checkbox_prop(self):
        page = PreviewCheck()
        page.feed('<input checked aria-checked="true"><script>{"defaultChecked": true}</script>')
        page.feed('<style>.defaultChecked { color: green }</style><!-- defaultChecked -->')
        with self.assertRaisesRegex(ValueError, 'Visible defaultChecked'):
            page.feed('<p>Leave <strong>this option</strong> defaultChecked.</p>')

    def test_public_ratings(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / 'static').mkdir()
            coverage.export_ratings(out)
            ratings = json.loads((out / 'static/compat.json').read_text())
            self.assertEqual(set(ratings), set(coverage.PORTS))
            for versions in ratings.values():
                self.assertTrue(set(versions.values()) <= {'ok', 'partial'})

    def test_plugin_catalog(self):
        plugins = build.catalog()
        self.assertGreaterEqual(len(plugins), 100)
        self.assertEqual(len(plugins), len(set(name for name, *_ in plugins)))
        self.assertIn('Zerebos', build.plugin_authors(plugins)['authors'])
        self.assertIn('mailto:contact@inimi.dev', build.team())

    def test_plugin_name_differs_from_folder(self):
        # secretRingTone ships under its longer display name in the progress table.
        plugins = build.catalog()
        names = [name for name, *_ in plugins]
        self.assertEqual(names.count('SecretRingToneEnabler'), 1)
        self.assertNotIn('secretRingTone', names)
        self.assertIn('href="/library#SecretRingToneEnabler"', build.plugin_authors(plugins)['authors'])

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

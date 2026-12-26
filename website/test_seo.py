"""Run from website/ with python3 -m unittest."""
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

import handbook
import publish
import seo

PAGES = seo.pages(False)


def html(address, listed=PAGES, **changed):
    page = listed[address]
    title = page['title'] if 'Cinder' in page['title'] else page['title'] + ' · Cinder'
    tags = {
        'og:title': page['title'], 'og:description': page['description'], 'og:type': 'website', 'og:url': seo.SITE + address,
        'og:site_name': 'Cinder', 'og:image': seo.SITE + page['picture'], 'og:image:width': '1200', 'og:image:height': '630',
        'og:image:alt': page['alt'], 'twitter:card': 'summary_large_image', 'description': page['description'],
        'theme-color': '#ffb078', 'canonical': seo.SITE + address,
    } | changed
    head = ''.join(f'<link rel="canonical" href="{value}">' if key == 'canonical' else f'<meta property="{key}" content="{value}">'
                   for key, value in tags.items() if value is not None)
    data = json.dumps(seo.facts(PAGES['/'], ['Windows (x64)'], {'released': False}))
    return (f'<html lang="en"><head><title>{title}</title>{head}</head><body><svg><title>Icon</title></svg><h1>x</h1>'
            f'<img src="a.png" alt=""><script type="application/ld+json">{data}</script></body></html>')


class SeoTests(unittest.TestCase):
    def test_words(self):
        # Every chapter of the guide needs an entry, and the check of the export has to accept all words, also after the release.
        self.assertEqual({a for a in PAGES if a.startswith('/dev-')}, {'/dev-' + key for key in handbook.LESSONS})
        for listed in (PAGES, seo.pages(True)):
            for address in listed:
                with self.subTest(address=address):
                    name = 'index.html' if address == '/' else address[1:] + '.html'
                    found = seo.check_page(name, html(address, listed), seo.HERE)
                    self.assertEqual(found and found[0], address)
        self.assertRegex(PAGES['/install']['description'], 'aren’t available yet')
        self.assertNotRegex(json.dumps(seo.pages(True), ensure_ascii=False), 'yet\\b|still in testing')

    def test_pictures(self):
        drawn = (seo.HERE / 'pictures.mjs').read_text(encoding='utf-8')
        for name, words in seo.PICTURES.items():
            lines = re.findall(rf"^  '?{name}'?: \['(.*)', '(.*)'\],$", drawn, re.M)
            self.assertEqual([' '.join(pair) for pair in lines], [words])
            self.assertEqual(seo.picture_size(seo.HERE / f'static/{name}.png'), (1200, 630))

    def test_wrong_pages(self):
        for changed, message in [
            ({'canonical': None}, '0 × canonical'), ({'canonical': seo.SITE + '/'}, 'canonical address'),
            ({'description': 'Short.', 'og:description': 'Short.'}, '70 to 160'), ({'og:title': 'Other'}, 'something else'),
            ({'og:image': seo.SITE + '/static/none.png'}, 'missing picture'), ({'og:image:width': '600'}, '1200x630'),
            ({'robots': 'noindex'}, 'may not list'), ({'twitter:card': 'summary'}, 'twitter:card'),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                seo.check_page('builds.html', html('/builds', **changed), seo.HERE)
        good = html('/builds')
        for old, new, message in [('<h1>x</h1>', '', '0 × h1'),
                                  ('<h1>x</h1>', '<h1><img src="a.svg" alt="Cinder"></h1>', '1 × h1'), ('<h1>x</h1>', '<h1>x</h1><h1>y</h1>', '2 × h1'),
                                  (' alt=""', '', 'without alt'), (' lang="en"', '', 'no language'),
                                  ('</head>', '<title>Again</title></head>', '2 × title')]:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                seo.check_page('builds.html', good.replace(old, new), seo.HERE)

    def test_hidden_pages(self):
        text = '<html lang="en"><title>Page not found</title><meta name="robots" content="noindex">'
        self.assertIsNone(seo.check_page('404.html', text, seo.HERE))
        with self.assertRaisesRegex(ValueError, 'may list it'):
            seo.check_page('admin.html', text.replace('noindex', 'index'), seo.HERE)
        with self.assertRaisesRegex(ValueError, 'of another page'):
            seo.check_page('404.html', text + '<link rel="canonical" href="/">', seo.HERE)

    def test_site(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            seo.write(out, out / 'generated', ['Windows (x64)', 'macOS (arm64)'])
            made = [file.name for file in out.iterdir() if file.is_file()]
            self.assertEqual(sorted(made), ['robots.txt', 'sitemap.txt'])
            for name in [*made, *(f'static/{name}.png' for name in seo.PICTURES)]:
                self.assertTrue(publish.allowed(name), name)
            (out / 'static').mkdir()
            for name in seo.PICTURES:
                (out / f'static/{name}.png').write_bytes((seo.HERE / f'static/{name}.png').read_bytes())
            listed = json.loads((out / 'generated/pages.json').read_text(encoding='utf-8'))['pages']
            for address in listed:
                (out / ('index.html' if address == '/' else address[1:] + '.html')).write_text(html(address, listed), encoding='utf-8')
            seo.check(out)
            robots = (out / 'robots.txt').read_text(encoding='utf-8')
            (out / 'robots.txt').write_text(robots + 'Disallow: /admin\n', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'names /admin'):
                seo.check(out)
            (out / 'robots.txt').write_text(robots, encoding='utf-8')
            (out / 'builds.html').rename(out / 'later.txt')
            with self.assertRaisesRegex(ValueError, r"differ: \['https://cinder.inimi.dev/builds'\]"):
                seo.check(out)
            (out / 'later.txt').rename(out / 'builds.html')
            copy = html('/privacy', listed).replace(listed['/privacy']['title'], listed['/project']['title'])
            (out / 'privacy.html').write_text(copy, encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'the same title'):
                seo.check(out)

    def test_release_systems(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(seo, 'HERE', Path(folder)):
            self.assertEqual(seo.release(), {'released': False})
            (Path(folder) / 'components').mkdir()
            for systems, fine in ((['windows'], True), ({'windows': True, 'mac': False}, False), ('windows', False), (['amiga'], False)):
                state = {'released': True, 'version': '1.0.0', 'systems': systems}
                (Path(folder) / 'components/release.json').write_text(json.dumps(state), encoding='utf-8')
                with self.subTest(systems=systems):
                    if fine:
                        self.assertEqual(seo.release(), state)
                    else:
                        with self.assertRaisesRegex(ValueError, 'has to be a list'):
                            seo.release()

    def test_release(self):
        state = {'released': True, 'version': '1.0.0', 'systems': ['windows']}
        app = seo.facts(PAGES['/'], ['Windows (x64)', 'macOS (arm64)'], state)['@graph'][1]
        self.assertEqual((app['operatingSystem'], app['softwareVersion']), ('Windows (x64)', '1.0.0'))
        self.assertEqual(seo.facts(PAGES['/'], [], state)['@graph'][0]['alternateName'], 'Cinder for Discord Phoenix')
        self.assertFalse({'offers', 'aggregateRating', 'review'} & app.keys())
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(seo, 'release', return_value=state):
            out = Path(folder)
            seo.write(out, out / 'generated', ['Windows (x64)'])
            home = json.loads((out / 'generated/pages.json').read_text(encoding='utf-8'))['pages']['/']
        self.assertNotIn('testing', home['description'])

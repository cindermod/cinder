"""What search engines and link previews get: page data, sitemap.txt and robots.txt, and the check of the finished pages."""
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import struct

HERE = Path(__file__).resolve().parent
SITE = 'https://cinder.inimi.dev'
HIDDEN = {'admin.html', 'guide.html', '404.html', '_not-found.html'}
ALT = 'The Cinder logo over a campfire by a mountain lake at dusk, with a lit lookout tower. '
PICTURES = {   # pictures.mjs draws them, with these words
    'og': 'Plugins for Discord Phoenix', 'og-plugins': 'All the plugins in one list',
    'og-developers': 'Make your own plugins', 'og-install': 'How to install Cinder',
}
SYSTEMS = {'windows': 'Windows', 'mac': 'macOS', 'linux': 'Linux'}


def release():
    # Comes with the new home page. Without it nothing is released.
    file = HERE / 'components/release.json'
    if not file.is_file():
        return {'released': False}
    state = json.loads(file.read_text(encoding='utf-8'))
    if not isinstance(state['systems'], list) or not set(state['systems']) <= SYSTEMS.keys():
        raise ValueError(f'release.json: systems has to be a list with some of {", ".join(SYSTEMS)}')
    return state


def pages(out):
    found = {}
    for address, page in json.loads((HERE / 'components/pages.json').read_text(encoding='utf-8')).items():
        later = page.pop('released', {})
        if out:
            page |= later
        words = PICTURES[page['picture']]
        found[address] = page | {'picture': f"/static/{page['picture']}.png", 'alt': f'{ALT}It says: {words}.'}
    return found


def facts(home, systems, state):
    """Structured data, only with what the repository says itself."""
    if state['released']:
        systems = [name for name in systems if any(name.startswith(SYSTEMS[key]) for key in state['systems'])]
    repository, licence = 'https://github.com/cindermod/cinder', 'https://spdx.org/licenses/GPL-3.0-or-later.html'
    app = {
        '@type': 'SoftwareApplication', '@id': SITE + '/#app', 'name': 'Cinder', 'description': home['description'],
        'url': SITE + '/', 'image': SITE + home['picture'], 'applicationCategory': 'CommunicationApplication',
        'operatingSystem': ', '.join(systems), 'softwareRequirements': 'Discord Phoenix', 'license': licence,
    }
    if state['released']:
        app['softwareVersion'] = state['version']
    return {'@context': 'https://schema.org', '@graph': [
        {'@type': 'WebSite', '@id': SITE + '/#site', 'name': 'Cinder',
         'alternateName': 'Cinder for Discord Phoenix', 'url': SITE + '/', 'inLanguage': 'en',
         'about': {'@id': SITE + '/#app'}},
        app,
        {'@type': 'SoftwareSourceCode', 'name': 'Cinder', 'codeRepository': repository, 'license': licence,
         'targetProduct': {'@id': SITE + '/#app'}},
    ]}


def write(public, generated, systems):
    state = release()
    listed = pages(state['released'])
    generated.mkdir(exist_ok=True)
    data = {'site': SITE, 'pages': listed, 'facts': facts(listed['/'], systems, state)}
    (generated / 'pages.json').write_text(json.dumps(data, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    # One address on each line. Search engines read this too, and the web server doesn't take .xml files.
    (public / 'sitemap.txt').write_text(''.join(f'{SITE}{address}\n' for address in listed), encoding='utf-8', newline='\n')
    # /admin is not in here: a search engine has to read that page to see that it should not be listed.
    (public / 'robots.txt').write_text(f'User-agent: *\nDisallow: /api/\n\nSitemap: {SITE}/sitemap.txt\n',
                                       encoding='utf-8', newline='\n')


class Head(HTMLParser):
    """Reads what a page says about itself."""

    def __init__(self, text):
        super().__init__()
        self.found = {}   # name of the tag or its property -> every value
        self.no_alt = []
        self.lang = self.into = None
        self.in_h1 = False
        self.svg = 0
        self.feed(text)
        self.close()

    def add(self, key, value):
        self.found.setdefault(key, []).append(value)

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        self.svg += tag == 'svg'
        self.into = None
        if tag == 'html':
            self.lang = values.get('lang')
        elif tag == 'meta':
            self.add(values.get('property') or values.get('name'), values.get('content'))
        elif tag == 'link' and values.get('rel') == 'canonical':
            self.add('canonical', values.get('href'))
        elif tag == 'h1':
            self.add('h1', '')
            self.in_h1 = True
        elif tag == 'img' and 'alt' not in values:
            self.no_alt.append(values.get('src'))
        elif tag == 'title' and not self.svg or tag == 'script' and values.get('type') == 'application/ld+json':
            self.into = tag
            self.add(tag, '')

    def handle_endtag(self, tag):
        self.svg -= tag == 'svg'
        self.into = None
        self.in_h1 &= tag != 'h1'

    def handle_data(self, data):
        if self.in_h1:
            self.found['h1'][-1] += data
        if self.into:
            self.found[self.into][-1] += data


def picture_size(file):
    data = file.read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n' or len(data) >= 300_000:
        raise ValueError(f'{file.name}: has to be a PNG under 300 KB')
    return struct.unpack('>II', data[16:24])


def check_page(name, text, output):
    """Returns the address of the page, or None when no search engine should list it."""
    page = Head(text)

    def one(key):
        values = page.found.get(key, [])
        if len(values) != 1 or not (values[0] or '').strip():
            raise ValueError(f'{name}: {len(values)} × {key}, needs one that is not empty')
        return values[0]

    if page.lang != 'en':
        raise ValueError(f'{name}: no language')
    if page.no_alt:
        raise ValueError(f'{name}: picture without alt: {page.no_alt[0]}')
    title = one('title')
    if name in HIDDEN:
        if not all('noindex' in value for value in page.found.get('robots', [''])):
            raise ValueError(f'{name}: search engines may list it')
        extra = {'canonical', 'description', 'og:url', 'og:title', 'og:image', 'twitter:card'} & page.found.keys()
        if extra:
            raise ValueError(f'{name}: has the {min(extra)} of another page')
        return None
    one('h1')   # as text: a picture alone isn't enough
    if 'robots' in page.found:
        raise ValueError(f'{name}: search engines may not list it')
    address = '/' if name == 'index.html' else '/' + name.removesuffix('.html')
    if one('canonical') != SITE + address or one('og:url') != SITE + address:
        raise ValueError(f'{name}: canonical address is not {SITE + address}; does its metadata use pageMetadata()?')
    description = one('description')
    if not 10 <= len(title) <= 60 or 'Cinder' not in title:
        raise ValueError(f'{name}: title needs the name Cinder and 10 to 60 characters, has {len(title)}')
    if not 70 <= len(description) <= 160:
        raise ValueError(f'{name}: description needs 70 to 160 characters, has {len(description)}')
    if one('og:title') not in title or one('og:description') != description:
        raise ValueError(f'{name}: the link preview says something else than the page')
    for key, value in {'og:type': 'website', 'og:site_name': 'Cinder', 'twitter:card': 'summary_large_image'}.items():
        if one(key) != value:
            raise ValueError(f'{name}: {key} is not {value}')
    one('og:image:alt')
    one('theme-color')
    picture = one('og:image')
    file = output / picture.removeprefix(SITE + '/')
    if not picture.startswith(SITE + '/static/') or not file.is_file():
        raise ValueError(f'{name}: missing picture {picture}')
    if picture_size(file) != (1200, 630) or (one('og:image:width'), one('og:image:height')) != ('1200', '630'):
        raise ValueError(f'{name}: the picture is not 1200x630')
    graph = json.loads(one('script'))['@graph']
    if [part['@type'] for part in graph] != ['WebSite', 'SoftwareApplication', 'SoftwareSourceCode']:
        raise ValueError(f'{name}: structured data is not complete')
    return address, title, description


def check(output):
    found = [entry for file in sorted(output.glob('*.html'))
             if (entry := check_page(file.name, file.read_text(encoding='utf-8'), output))]
    for number, what in enumerate(('address', 'title', 'description')):
        values = [entry[number] for entry in found]
        for value in values:
            if values.count(value) > 1:
                raise ValueError(f'Two pages have the same {what}: {value}')
    listed = (output / 'sitemap.txt').read_text(encoding='utf-8').splitlines()
    wrong = {SITE + entry[0] for entry in found} ^ set(listed)
    if wrong or len(listed) != len(set(listed)):
        raise ValueError(f'sitemap.txt and the exported pages differ: {sorted(wrong) or "an address is there twice"}')
    robots = (output / 'robots.txt').read_text(encoding='utf-8')
    if '/admin' in robots:
        raise ValueError('robots.txt: names /admin, so nobody can read its noindex')
    for line in ('Disallow: /api/', f'Sitemap: {SITE}/sitemap.txt'):
        if not re.search(f'^{re.escape(line)}$', robots, re.M):
            raise ValueError(f'robots.txt: missing "{line}"')

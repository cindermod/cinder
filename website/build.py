"""Generate a local, dependency-free preview of Cinder from a checkout."""
from html import escape
from html.parser import HTMLParser
from urllib.parse import urlsplit
from pathlib import Path
import re
import shutil

import build_coverage
import handbook
from descriptions import NOTES

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
OUTPUT = HERE / 'dist'
PROGRESS = (REPO / 'PROGRESS.md').read_text(encoding='utf-8')
SOURCE = REPO / 'runtime' / 'plugins'
UPDATED = re.search(r'Last updated: (\d{4}-\d{2}-\d{2})', PROGRESS)[1]
SYSTEMS = ('Windows', 'macOS', 'Linux')


def table(title):
    body = PROGRESS.split(f'\n## {title}\n', 1)[1].split('\n## ', 1)[0]
    for line in body.splitlines():
        if line.startswith('| ') and not line.startswith(('| Plugin |', '| Platform |')):
            yield [v.strip() for v in re.split(r'(?<!\\)\|', line)[1:-1]]


def clean(text):
    return escape(text.replace(chr(8212), ', ').replace('\\|', '|').replace('`', ''))


def ratings(mark, note):
    # The progress legend describes Windows. Only publish explicit exceptions elsewhere.
    win = {'✅': 'Ported', '⚠️': 'Partial', '🧩': 'Built in', '🚧': 'In progress',
           '⌛': 'Blocked', '➖': 'Unrated', '❌': 'Unavailable'}.get(mark, 'Unrated')
    if mark == '✅' and re.search(r'not (?:checked|tested) live|not live|untested', note, re.I):
        win = 'Untested'
    mac = linux = 'Unconfirmed'
    if 'windows only' in note.lower():
        mac = linux = 'Unavailable'
    if re.search('not on macOS|no macOS', note, re.I):
        mac = 'Unavailable'
    if 'only colours on macOS' in note:
        mac = 'Partial'
    if 'spd-say on Linux' in note:
        linux = 'Untested'
    return win, mac, linux


def catalog():
    rows = {r[0].lower(): r for r in table('Plugins')}
    records = []
    for folder in sorted(SOURCE.iterdir(), key=lambda p: p.name.lower()):
        if not any((folder / f'index.{ext}').is_file() for ext in ('ts', 'tsx', 'js', 'jsx')):
            continue
        row = rows.get(folder.name.lower())
        if row:
            name, mark, _, description, note = row
        elif folder.name == 'updater':
            name, mark = 'Updater', '➖'
            description, note = 'Shows the installed version and changelog.', 'No progress entry yet.'
        else:
            raise ValueError(f'No progress entry for {folder.name}')
        records.append((name, NOTES.get(name, description), ratings(mark, note)))
    if not records:
        raise ValueError('Empty plugin list')
    return records


def directory(records):
    entries = []
    for name, description, statuses in records:
        facts = ''.join(f'<div><dt>{os}</dt><dd data-state="{state}">{state}</dd></div>'
                        for os, state in zip(SYSTEMS, statuses))
        entries.append(f'<li id="{escape(name)}"><div><h2>{escape(name)}</h2>'
                       f'<p>{clean(description)}</p></div><dl>{facts}</dl></li>')
    return '\n'.join(entries)


def systems():
    platforms = {name: mark for name, mark, note in table('Platforms')}
    details = [
        ('Windows (x64)', 'The reference build for plugin ratings. Theme files and settings backups work here.'),
        ('macOS (arm64)', 'Apple silicon. Settings and message menus work. Themes and editing a draft through a plugin are still missing.'),
        ('Linux (x86-64)', 'Settings and themes work. Plugin context menus, slash commands and message decorations are still missing.')
    ]
    labels = {'✅': 'Primary', '⚠️': 'Partial', '➖': 'Planned'}
    return ''.join(f'<li><h3>{name}</h3><span>{labels[platforms[name]]}</span><p>{desc}</p></li>'
                   for name, desc in details)


GITHUB = (
    '<svg width="21" height="21" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'
    '<path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59'
    '.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94'
    '-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82'
    '.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95'
    ' 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82'
    '.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82'
    '.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95'
    '.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38'
    'A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>'
)
GLOBE = (
    '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false" '
    'fill="none" stroke="currentColor" stroke-width="1.8">'
    '<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.25" ry="10"/>'
    '<path d="M2 12h20"/></svg>'
)
EMAIL = (
    '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" focusable="false" '
    'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">'
    '<rect x="2" y="4.5" width="20" height="15" rx="3"/><path d="m3 6 9 7 9-7"/></svg>'
)


def profile_link(url, label, icon):
    text = escape(label)
    return f'<a href="{escape(url)}" aria-label="{text}" title="{text}">{icon}</a>'


def team():
    source = (REPO / 'runtime/ui/native_page.cpp').read_text(encoding='utf-8')
    block = source.split('const Credit kCredits[] = {', 1)[1].split('};', 1)[0]
    people = re.findall(r'\{"([^"]+)",\s*\d+ull,\s*"([^"]+)",\s*"([\w-]+)",\s*(?:"([^"]+)"|nullptr)', block)
    if not people or len(people) != block.count('ull,'):
        raise ValueError('Check contributor metadata')
    cards = []
    for name, role, handle, site in people:
        photo = name.lower() + '.png'
        if not (HERE / 'static' / photo).is_file():
            raise ValueError(f'Missing local portrait for {name}')
        links = profile_link(f'https://github.com/{handle}', f'{name} on GitHub', GITHUB)
        if site:
            links += profile_link(site, f"{name}'s website", GLOBE)
        if handle == 'InimicalPart':
            links += profile_link('mailto:contact@inimi.dev', 'Email Inimi at contact@inimi.dev', EMAIL)
        cards.append(f'<li><img width="92" height="92" src="static/{escape(photo)}" alt="">'
                     f'<h3>{escape(name)}</h3><span>{escape(role)}</span><div>{links}</div></li>')
    return ''.join(cards)


def plugin_authors(records):
    # The runtime's Devs proxy uses each key as the display name. Fail on
    # unfamiliar credit syntax instead of silently dropping a contributor.
    names = {name.lower(): name for name, _, _ in records}
    authors = {}
    seen = set()
    for path in sorted(SOURCE.glob('*/index.*')):
        if path.suffix not in ('.js', '.jsx', '.ts', '.tsx'):
            continue
        plugin = names[path.parent.name.lower()]
        seen.add(plugin)
        source = path.read_text(encoding='utf-8')
        match = re.search(r'^\s*authors:\s*\[(.*?)\]', source, re.M | re.S)
        if not match:
            raise ValueError(f'No author list in {path.name} for {plugin}')
        items = match[1].strip().rstrip(',')
        pattern = r'(?:Equicord)?Devs\.(\w+)|\{\s*name:\s*"([^"]+)",\s*id:\s*\d+n\s*\}'
        credits = re.findall(pattern, items)
        if not credits or re.sub(pattern, '', items).replace(',', '').strip():
            raise ValueError(f'Check plugin authors for {plugin}')
        for key, literal in credits:
            authors.setdefault(key or literal, set()).add(plugin)
    if seen != set(names.values()):
        raise ValueError('Some plugins are missing credits')
    cards = []
    for author in sorted(authors, key=str.casefold):
        plugins = sorted(authors[author], key=str.casefold)
        links = ''.join(f'<a href="library.html#{escape(p)}">{escape(p)}</a>' for p in plugins)
        cards.append(f'<details><summary>{escape(author)} <span>({len(plugins)})</span></summary>{links}</details>')
    return {'author_count': str(len(cards)), 'authors': '\n'.join(cards)}


class PreviewCheck(HTMLParser):
    """Check links in the generated site before publishing a pre-release build."""

    def __init__(self):
        super().__init__()
        self.ids = set()
        self.links = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if 'id' in values:
            self.ids.add(values['id'])
        if 'download' in values:
            raise ValueError('Download control in pre-release preview')
        for attr in ('src', 'href'):
            if attr in values:
                self.links.append((tag, attr, values[attr]))


def check_preview():
    pages = {}
    for page in OUTPUT.glob('*.html'):
        parser = PreviewCheck()
        parser.feed(page.read_text(encoding='utf-8'))
        pages[page.name] = parser
    for name, page in pages.items():
        for tag, attr, link in page.links:
            target = urlsplit(link)
            if tag == 'a' and attr == 'href':
                if target.scheme == 'mailto' and target.path == 'security@inimi.dev':
                    continue
                if name == 'project.html' and link == 'mailto:contact@inimi.dev':
                    continue
                repo = 'https://github.com/InimicalPart/cinder/blob/main/'
                if (name == 'developers.html' or name.startswith('dev-')) and link.startswith(repo):
                    doc = link[len(repo):]
                    if '..' not in doc and not doc.startswith('/') and (REPO / doc).is_file():
                        continue
                if name == 'project.html' and target.scheme == 'https' and target.netloc in (
                        'github.com', 'inimi.dev', 'soulthread.dev'):
                    continue
            path = target.path or name
            if target.scheme or target.netloc or path.startswith('/') or '..' in path.split('/'):
                raise ValueError(f'{name}: nonlocal link {link}')
            if path not in pages and (not path.startswith('static/') or not (OUTPUT / path).is_file()):
                raise ValueError(f'{name}: unavailable destination {link}')
            if target.fragment and (path not in pages or target.fragment not in pages[path].ids):
                raise ValueError(f'{name}: missing section {link}')


def build():
    if OUTPUT.exists():
        shutil.rmtree(OUTPUT)
    shutil.copytree(HERE / 'static', OUTPUT / 'static')
    for file in ('LICENSE', 'THIRD_PARTY_NOTICES.md'):
        shutil.copyfile(REPO / file, OUTPUT / 'static' / (file.split('.')[0] + '.txt'))
    plugins = catalog()
    values = {'count': str(len(plugins)), 'date': UPDATED, 'records': directory(plugins),
              'platforms': systems(), 'team': team(),
              'lookout': (HERE / 'static/lookout.svg').read_text(encoding='utf-8')}
    values['chapters'] = handbook.index()
    values['wave'] = handbook.source('plugins/wave/index.ts')
    template = (HERE / 'frame.html').read_text(encoding='utf-8')
    values.update(build_coverage.render())
    values.update(plugin_authors(plugins))
    pages = {'builds': 'Discord builds and support', 'index': 'Cinder for Discord Phoenix', 'library': 'Plugin directory', 'guide': 'Desktop guide',
             'project': 'About Cinder', 'install': 'Install Cinder',
             'developers': 'Cinder developer guide', 'security': 'Security and privacy'}
    pages.update({f'dev-{slug}': info[0] for slug, info in handbook.LESSONS.items()})
    for key, title in pages.items():
        page = handbook.chapter(key[4:]) if key.startswith('dev-') else (HERE / f'{key}.html').read_text(encoding='utf-8')
        doc = template.replace('@@body@@', page).replace('@@title@@', title)
        doc = doc.replace(f'href="{key}.html"', f'aria-current="page" href="{key}.html"')
        if key.startswith('dev-'):
            doc = doc.replace('<a href="developers.html">Developers</a>',
                              '<a aria-current="true" href="developers.html">Developers</a>')
        for field in re.findall(r'@@(\w+)@@', doc):
            doc = doc.replace(f'@@{field}@@', values[field])
        if chr(8212) in doc:
            raise ValueError(f'Check punctuation in {key}')
        (OUTPUT / f'{key}.html').write_text(doc, encoding='utf-8')
    check_preview()
    print(f'{len(pages)} pages, {len(plugins)} plugins, progress dated {UPDATED}')


if __name__ == '__main__':
    build()

"""Extract site data from Cinder sources for Next.js."""
from hashlib import sha256
from html import escape
import json
from pathlib import Path
import re
import shutil
import subprocess

import build_coverage
import changelog
import handbook
import milestones
import seo
from descriptions import NOTES

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
OUTPUT = HERE / 'public'
PROGRESS = (REPO / 'PROGRESS.md').read_text(encoding='utf-8')
SOURCE = REPO / 'runtime' / 'plugins'
LINUX = REPO / 'docs' / 'linux-plugins.md'
UPDATED = re.search(r'Last updated: (\d{4}-\d{2}-\d{2})', PROGRESS)[1]


def table(title):
    body = PROGRESS.split(f'\n## {title}\n', 1)[1].split('\n## ', 1)[0]
    for line in body.splitlines():
        if line.startswith('| ') and not line.startswith(('| Plugin |', '| Platform |')):
            yield [v.strip() for v in re.split(r'(?<!\\)\|', line)[1:-1]]


def clean(text):
    return text.replace(chr(8212), ', ').replace('\\|', '|').replace('`', '')


def ratings(mark, note):
    # The progress legend describes Windows. Only publish explicit exceptions elsewhere. Linux has a list of its own (catalog).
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
    return win, mac, linux


def linux_plugins():
    """The rating for Linux by a plugin's name in lowercase, or None for one that has all it needs there.

    docs/linux-plugins.md is written from the code. When it doesn't look as expected, the build stops: a list that is
    only half read would put wrong ratings on the site, and nobody would notice.
    """
    page = LINUX.read_text(encoding='utf-8')
    lists = {  # heading: the count above, how a name looks in the list, the rating
        'Have all they need': (r'\*\*(\d+)\*\* have all they need', r'\w+', None),
        'Work in part': (r'\*\*(\d+)\*\* work in part', r'^\| (?!Plugin \|)(\w+) \|', 'Partial'),
        "Can't do anything yet": (r"\*\*(\d+)\*\* can't do anything yet", r'^\| (?!Plugin \|)(\w+) \|', 'Unavailable'),
    }
    parts = re.split(r'^## (.+)\n', page, flags=re.M)
    sections = [(title, body) for title, body in zip(parts[1::2], parts[2::2]) if title != 'For developers']   # (how the page is made)
    if sorted(title for title, _ in sections) != sorted(lists):
        raise ValueError(f'{LINUX.name}: the lists have other names than build.py knows: {", ".join(title for title, _ in sections)}')
    found = {}
    for title, body in sections:
        count, name, rating = lists[title]
        said = re.search(count, parts[0])
        names = re.findall(name, body, re.M)
        if not said or len(names) != int(said[1]):
            raise ValueError(f'{LINUX.name}: build.py reads {len(names)} plugins under "{title}", '
                             f'the count above says {said[1] if said else "nothing"}')
        for plugin in names:
            if plugin.lower() in found:
                raise ValueError(f'{LINUX.name}: {plugin} is there twice')
            found[plugin.lower()] = rating
    return found


def plugin_key(folder):
    # The progress table and library links use the plugin's declared name.
    return {'secretRingTone': 'SecretRingToneEnabler', 'vcDoubleClick': 'VoiceChatDoubleClick'}.get(folder.name, folder.name).lower()


def in_release(state):
    """The plugin folders of the version that people can get, or None for all of them.

    The site can be built from newer code. A plugin that isn't out must not be on it. While a release is being
    prepared, its tag doesn't exist yet: then this code is what comes out.
    """
    if not state['released']:
        return None
    listed = subprocess.run(['git', '-C', REPO, 'ls-tree', '--name-only', f"v{state['version']}:runtime/plugins"],
                            capture_output=True, text=True)
    if listed.returncode:
        print(f"No tag v{state['version']} here: the plugin list has everything in this code")
        return None
    return set(listed.stdout.split())


def folders():
    released = in_release(seo.release())
    return [folder for folder in sorted(SOURCE.iterdir(), key=lambda p: p.name.lower())
            if any((folder / f'index.{ext}').is_file() for ext in ('ts', 'tsx', 'js', 'jsx'))
            and (released is None or folder.name in released)]


def missing():
    """Vencord's plugins that Cinder doesn't have, with the reason in PROGRESS.md: not possible, or waiting."""
    return [(name, NOTES.get(name, clean(description).rstrip('.') + '.'))
            for name, mark, description, _ in table('Plugins') if mark in ('❌', '⌛')]


def always_on():
    """The plugins that nobody can turn off."""
    return {plugin_key(file.parent) for file in SOURCE.glob('*/index.*')
            if re.search(r'^ {4}required: true,', file.read_text(encoding='utf-8'), re.M)}


def catalog():
    rows = {r[0].lower(): r for r in table('Plugins')}
    on_linux = linux_plugins()
    records = []
    for folder in folders():
        row = rows.get(plugin_key(folder))
        if row:
            name, mark, description, note = row
        elif folder.name == 'updater':
            # Updater is a settings page upstream. Its status lives outside the plugin table.
            page = next((r for r in table('Updates and versions') if r[0] == 'Updater page'), None)
            if not page:
                raise ValueError('No progress entry for the Updater page')
            _, mark, note = page
            name = 'Updater'
            description = 'See the installed version and changelog, check for updates and restart to install a ready update.'
        else:
            raise ValueError(f'No progress entry for {folder.name}')
        win, mac, linux = ratings(mark, note)
        if name.lower() in on_linux:
            # With all it needs, a plugin is as far there as on Windows. The list doesn't say that somebody tried it.
            linux = on_linux[name.lower()] or win
        else:
            print(f'{name} is not in {LINUX.name}. On the site it is "{linux}" for Linux')
        records.append((name, NOTES.get(name, description), (win, mac, linux)))
    if not records:
        raise ValueError('Empty plugin list')
    return records


def systems():
    platforms = {name: mark for name, mark, note in table('Platforms')}
    details = [
        ('Windows (x64)', 'The reference build for plugin ratings. Theme files and settings backups work here.'),
        ('macOS (arm64)', 'Apple silicon. Settings and message menus work. Themes and editing a draft through a plugin are still missing.'),
        ('Linux (x86-64)', 'Settings, themes and plugin items in right-click menus work. Slash commands and message decorations are still missing.')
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
        if not site and handle == 'narphaaa':
            site = 'https://narphaaa.com/'
        if site:
            links += profile_link(site, f"{name}'s website", GLOBE)
        if handle == 'InimicalPart':
            links += profile_link('mailto:contact@inimi.dev', 'Email Inimi at contact@inimi.dev', EMAIL)
        cards.append(f'<li><img width="92" height="92" src="/static/{escape(photo)}" alt="">'
                     f'<h3>{escape(name)}</h3><span>{escape(role)}</span><div>{links}</div></li>')
    return ''.join(cards)


def author_id(key):
    # Settings refer to authors by this. It comes from the key in the source, so a changed display name keeps it, and
    # the pages can carry it without showing the name.
    return sha256(key.encode()).hexdigest()[:12]


def plugin_authors(records):
    # The runtime's Devs proxy uses each key as the display name. Fail on
    # unfamiliar credit syntax instead of silently dropping a contributor.
    names = {name.lower(): name for name, _, _ in records}
    authors = {}
    credited = {}
    seen = set()
    for path in (file for folder in folders() for file in sorted(folder.glob('index.*'))):
        if path.suffix not in ('.js', '.jsx', '.ts', '.tsx'):
            continue
        plugin = names[plugin_key(path.parent)]
        seen.add(plugin)
        source = path.read_text(encoding='utf-8')
        match = re.search(r'^\s*authors:\s*\[(.*?)\]', source, re.M | re.S)
        if not match:
            raise ValueError(f'No author list in {path.name} for {plugin}')
        items = match[1].strip().rstrip(',')
        # An author's Discord id is optional and stays out of everything made here: only the name goes on.
        pattern = r'(?:Equicord)?Devs\.(\w+)|\{\s*name:\s*"([^"]+)"(?:,\s*id:\s*(?:\d+n|"\d*"))?\s*,?\s*\}'
        credits = re.findall(pattern, items)
        if not credits or re.sub(pattern, '', items).replace(',', '').strip():
            raise ValueError(f'Check plugin authors for {plugin}')
        for key, literal in credits:
            name = key or literal
            if authors.setdefault(author_id(name), name) != name:
                raise ValueError(f'Two authors share an id: {name}')
            ids = credited.setdefault(plugin, [])
            if author_id(name) not in ids:
                ids.append(author_id(name))
    if seen != set(names.values()):
        raise ValueError('Some plugins are missing credits')
    return authors, credited


def discord_ids():
    # The ids that authors gave with their names. check_export.py makes sure that no page has them.
    files = [*SOURCE.glob('*/index.*'), SOURCE.parent / 'js/@utils/constants.js']
    ids = set()
    for path in files:
        for authors in re.findall(r'^\s*authors:\s*\[(.*?)\]|^const known = \{(.*?)^\};', path.read_text(encoding='utf-8'), re.M | re.S):
            ids.update(re.findall(r'\bid:\s*"?(\d{17,20})[n"]', ''.join(authors)))
    return ids


def plugin_folders(records):
    names = {name.lower(): name for name, _, _ in records}
    return {names[plugin_key(folder)]: folder.name for folder in folders()}


RAW = 'https://raw.githubusercontent.com/cindermod/cinder/main/'


def for_agents(output):
    """/agents.txt is the repository's AGENTS.md with full links, /llms.txt says where to start."""
    text = (REPO / 'AGENTS.md').read_text(encoding='utf-8')
    linked = []

    def full(match):
        file = match[2]
        if not (REPO / file).is_file():
            raise ValueError(f'AGENTS.md links to {file}, which is not there')
        if file not in linked:
            linked.append(file)
        return f'[{match[1]}]({RAW}{file}{match[3] or ""})'
    text = re.sub(r'\[([^\]]+)\]\((?!https?:)([^)#]+)(#[^)]*)?\)', full, text)
    (output / 'agents.txt').write_text(text, encoding='utf-8', newline='\n')
    mcp = json.loads((HERE / 'mcp/tools.json').read_text(encoding='utf-8'))
    lines = ['# Cinder', '', '> A client mod with plugins and themes for Phoenix, Discord\'s native desktop app. GPL-3.0-or-later.', '',
             'Read this first: what Cinder is, what is in scope, where things are and how to check your work.', '',
             '- [Cinder for AI agents](https://cinder.inimi.dev/agents.txt)',
             '- [All docs in one file](https://cinder.inimi.dev/llms-full.txt)',
             '- [Changelog: what is new in each version, and what is planned](https://cinder.inimi.dev/changelog)', '',
             '## MCP server', '', f"{mcp['address']} lets AI tools read these docs. It is read-only and doesn't need a login.",
             f"Before you write a plugin, call `{mcp['tools'][0]['name']}`.", '',
             *(f"- `{tool['name']}`: {tool['short']}" for tool in mcp['tools']), '',
             '## Write a plugin', '', 'In this order:', '',
             f'1. [The plugin guide]({RAW}docs/writing-plugins.md)',
             '2. [Everything a plugin can use](https://cinder.inimi.dev/docs): every field, event, menu and import',
             f'3. [A small complete plugin]({RAW}website/examples/plugins/wave/index.ts) and [its test]({RAW}website/examples/test/wave_test.mjs)',
             f'4. [The rules for privacy and security notes]({RAW}docs/writing-plugins.md#privacy-and-security-notes)',
             '5. [How to test it](https://cinder.inimi.dev/docs-testing)', '',
             '## Make a theme', '', f'- [Themes]({RAW}docs/themes.md): a theme is one file with colours, without code', '',
             '## Documentation', '']
    for file in linked:
        title = re.search(r'^# (.+)$', (REPO / file).read_text(encoding='utf-8'), re.M)
        lines.append(f'- [{title[1] if title else file}]({RAW}{file})')
    (output / 'llms.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')


def plugin_notes(records):
    # What each plugin says about privacy and security (docs/writing-plugins.md), in its own words. Only the texts: the
    # hosts in `contacts` are for the tests. Fail on anything unfamiliar instead of leaving a note out.
    names = {name.lower(): name for name, _, _ in records}
    pattern = r'\{\s*text:\s*("(?:[^"\\\n]|\\.)*")\s*(?:,\s*contacts:\s*\[[^\]]*\]\s*)?,?\s*\}'
    said = {}
    for path in (file for folder in folders() for file in sorted(folder.glob('index.*'))):
        if path.suffix not in ('.js', '.jsx', '.ts', '.tsx'):
            continue
        plugin = names[plugin_key(path.parent)]
        source = path.read_text(encoding='utf-8')
        said[plugin] = {}
        for field in ('privacy', 'security'):
            lists = re.findall(rf'^ {{4}}{field}: \[(.*?)\],?$', source, re.M | re.S)
            if len(lists) != 1 or re.sub(pattern, '', lists[0]).replace(',', '').strip():
                raise ValueError(f'Check the {field} notes of {plugin}')
            said[plugin][field] = [json.loads(text) for text in re.findall(pattern, lists[0])]
    if set(said) != set(names.values()):
        raise ValueError('Some plugins are missing their notes')
    return said


def build():
    if OUTPUT.exists():
        shutil.rmtree(OUTPUT)
    shutil.copytree(HERE / 'static', OUTPUT / 'static')
    for file in ('LICENSE', 'THIRD_PARTY_NOTICES.md'):
        shutil.copyfile(REPO / file, OUTPUT / 'static' / (file.split('.')[0] + '.txt'))
    seo.write(OUTPUT, HERE / 'generated', [name for name, mark, _ in table('Platforms') if mark in ('✅', '⚠️')])
    build_coverage.export_ratings(OUTPUT)
    for_agents(OUTPUT)
    # Cinder's own JavaScript with a practice Discord, for the course. The version in the address keeps an old one out of the cache.
    # The names that its editor offers are read from the same source.
    dest = HERE / 'generated'
    dest.mkdir(exist_ok=True)
    engine = subprocess.run(['node', HERE / 'course/build.mjs', OUTPUT / 'static/course-engine.js', dest / 'course-names.json'],
                            check=True, stdout=subprocess.PIPE, text=True).stdout.strip()
    plugins = catalog()
    always = always_on()
    data = {
        'date': UPDATED, 'names': [p[0] for p in plugins if p[0].lower() not in always], 'team': team(), 'platforms': systems(),
        'milestones': milestones.milestones(REPO),
        'chapters': handbook.index(), 'wave': handbook.source('plugins/wave/index.ts'),
    }
    # The pages never contain these names. Only scripts use them, once the owner's settings are there.
    authors, credited = plugin_authors(plugins)
    docs = {'dev-' + key: dict(title=entry[0], html=handbook.chapter(key))
            for key, entry in handbook.LESSONS.items()}
    for key, obj in [('content', data), ('course', {'version': engine, 'plugins': [name for name, _, _ in plugins]}), ('chapters', docs), ('authors', authors),
                     ('notes', plugin_notes(plugins)), ('missing', missing()), ('folders', plugin_folders(plugins)),
                     ('changelog', changelog.changelog(REPO, seo.release())),
                     ('plugins', [(name, clean(desc), states, credited[name]) for name, desc, states in plugins])]:
        (dest / f'{key}.json').write_text(json.dumps(obj, ensure_ascii=False) + '\n', encoding='utf-8')
    subprocess.run(['node', HERE / 'docs/build.mjs', dest], check=True)   # the plugin reference, /docs
    subprocess.run(['node', HERE / 'mcp/build.mjs', dest, OUTPUT], check=True)   # the same for AI tools: static/mcp.txt and llms-full.txt
    print(f'{len(plugins)} plugins, progress dated {UPDATED}')


if __name__ == '__main__':
    build()

"""Check the actual Next.js output, including page anchors and repository links."""
from html import unescape
from html.parser import HTMLParser
import json
import re
import sys
from urllib.parse import urlsplit, unquote
from pathlib import Path

import build
import changelog
import release_day
import seo

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
OUTPUT = HERE / 'out'
RELEASE = json.loads((HERE / 'components/release.json').read_text(encoding='utf-8'))
LINKS = json.loads((HERE / 'components/links.json').read_text(encoding='utf-8'))
DISCORD, GITHUB = LINKS['discord'], LINKS['github']
# The Linux package lies next to install.sh, not in the version's folder (install/dl_page.py).
DEB = f"https://cinder.inimi.dev/dl/linux/cinder-setup_{RELEASE['linuxVersion']}_all.deb"


LEARN_LINKS = {'https://github.com/cindermod/cinder', 'https://github.com/cindermod/cinder/tree/main/runtime/plugins'}
CONTRIBUTING_LINKS = {'https://github.com/cindermod/cinder/' + page for page in (
    'issues', 'issues/new/choose', 'discussions/categories/ideas', 'discussions/categories/show-and-tell',
    'blob/develop/CONTRIBUTING.md', 'blob/develop/CODE_OF_CONDUCT.md', 'blob/develop/AGENTS.md',
    'blob/develop/PROGRESS.md')}
OUTSIDE = {   # the only page that may lead to each
    ('project.html', 'https://narphaaa.com/'),
    ('vencord.html', 'https://github.com/Vendicated/Vencord'),
    ('index.html', 'https://support.discord.com/hc/en-us/articles/45653406599575-How-to-Try-Discord-Phoenix-with-Nitro-Early-Access'),
}
PRIVACY_LINKS = {
    'https://www.cloudflare.com/privacypolicy/', 'https://discord.com/privacy',
    'https://github.com/cindermod/cinder#privacy',
    'https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement',
    'https://github.com/cindermod/cinder/commits/main/website/app/privacy/page.tsx',
}


class PreviewCheck(HTMLParser):
    """Check links in the generated site before publishing a pre-release build."""

    def __init__(self):
        super().__init__()
        self.ids = set()
        self.links = []
        self.placeholders = 0
        self.in_code = False

    def handle_data(self, data):
        # Check rendered prose only. React serializes props into script data as well.
        if not self.in_code and 'defaultChecked' in data:
            raise ValueError(f'Visible defaultChecked in page copy at line {self.getpos()[0]}')

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.in_code = False

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.in_code = True
        values = dict(attrs)
        if 'id' in values:
            self.ids.add(values['id'])
        self.placeholders += 'data-placeholder' in values
        if 'download' in values:
            raise ValueError('Download control in pre-release preview')
        for attr in ('src', 'href'):
            if attr in values and values.get('rel') != 'canonical':   # (seo.py checks that one)
                self.links.append((tag, attr, values[attr]))


def check_names(page, text, names):
    # A hidden author must not be in the file at all, also not as data for the scripts. Look for a whole list item,
    # tag or string, and for a possessive. Some names are ordinary words, so they may be part of other text.
    any_name = '(' + '|'.join(map(re.escape, sorted(names))) + ')'
    found = (re.search(r'(?:>|"|, |>By )' + any_name + r'(?:<|\\?"|, )', text)
             or re.search(r'(?<![\w-])' + any_name + r"(?:['’]|&#x27;|&#39;|&rsquo;|\\u2019)s\b", text))
    if not found and page == 'project.html':
        # This page tells where Cinder comes from. None of it may name an author, wherever in the sentence.
        prose = unescape(re.sub(r'(?s)<(script|style)\b.*?</\1>|<[^>]+>', '\n', text))
        found = re.search(r'(?<![\w-])' + any_name + r'(?![\w-])', prose)
    if found:
        raise ValueError(f'{page}: contains the plugin author name {found[1]}')


def check_ids(page, text, ids):
    # Authors may put their Discord id into a plugin, for the app. The site only names people.
    if any(number in ids for number in re.findall(r'\d{17,20}', text)):
        raise ValueError(f'{page}: contains the Discord id of a plugin author')


def check_discord_ids():
    ids = build.discord_ids()
    if not ids:
        raise ValueError('No author ids in the source: check build.discord_ids')
    for folder in (OUTPUT, HERE / 'generated'):
        for page in folder.rglob('*'):
            if page.suffix in ('.html', '.txt', '.json', '.js', '.css', '.svg', '.xml', '.map'):
                check_ids(page.name, page.read_text(encoding='utf-8'), ids)


def check_authors():
    names = set(json.loads((HERE / 'generated/authors.json').read_text(encoding='utf-8')).values())
    # The team introduces itself on the About page, and the project's own name is everywhere.
    team = json.loads((HERE / 'generated/content.json').read_text(encoding='utf-8'))['team']
    names -= {'Cinder', *re.findall(r'<h3>(.*?)</h3>', team)}
    for page in [*OUTPUT.glob('**/*.html'), *OUTPUT.glob('**/*.txt')]:
        # The license texts name people too.
        if page.relative_to(OUTPUT).parts[0] != 'static':
            check_names(page.name, page.read_text(encoding='utf-8'), names)


# What the pages say as long as there is no release. Each sentence has to follow release.json.
EARLY = re.compile(r'In testing</strong>|(?:still|currently) in testing|installers (?:are still to come|aren’t available)'
                   r'|No public download|during this preview|(?:isn’t|not) out yet|Once the release is')


def check_release(page, text, release):
    # Before the release nobody gets a button or a command that doesn't work yet. After it, they have to be there.
    text = unescape(text)
    # The .exe needs Discord's new app, so both pages ask first and have the way for everybody else, too.
    names = ['installer', 'powershell'] + ['shell'] * ('linux' in release['systems'])
    offered = [name for name in ('installer', 'powershell', 'shell') if release[name] in text]
    if offered and not release['released']:
        raise ValueError(f'{page}: offers the {offered[0]} before the release')
    old = release['released'] and EARLY.search(re.sub(r'(?s)<script\b.*?</script>', '', text))
    if old:
        raise ValueError(f'{page}: still says "{old[0]}" after the release')
    if release['released'] and page in ('index.html', 'install.html') and offered != names:
        raise ValueError(f'{page}: offers {offered}, not {names}')


# Steps and commands that only people with that system need. The pages for developers have the ones to build it from source.
STEPS = {
    'mac': re.compile(r'id="mac-(?:primary|other)"|CinderInstaller\.dmg|About This Mac|Open Cinder when Discord opens'
                      r'|on macOS</h|>macOS</h3>'),
    'linux': re.compile(r'id="linux-(?:primary|other)"|cinder-setup_|uname -m|\bcinder --\w|on Linux</h|>Linux</h3>'),
}
SHELL = re.compile(r'install\.sh</code>|install\.sh \||(?<![\w-])--(?:mode|update|check-update|repair|uninstall|purge|keep-phoenix)\b')


def check_systems(page, text, release):
    # A system that isn't out has the same words on every page, and nothing that looks like people could install it.
    if page.startswith(('dev-', 'docs')):
        return
    text = unescape(text).replace('<!-- -->', '')   # React's mark between two parts of a text
    later = [system for system in STEPS if not (release['released'] and system in release['systems'])]
    found = [(system, hit) for system in later if (hit := STEPS[system].search(text))]
    if len(later) == len(STEPS) and (hit := SHELL.search(text)):
        found.append(('mac and linux', hit))
    if found:
        raise ValueError(f'{page}: has steps for {found[0][0]}, which is not out: {found[0][1][0]}')


def release_page(release):
    return f"{release['github']}/tag/v{release['version']}"


def check_download(page, text, release):
    """The card with the installer has to have the file, its checksum and the page on GitHub that lists the same one."""
    if not (release['released'] and 'windows' in release['systems']):
        return
    prose = unescape(re.sub(r'(?s)<script\b.*?</script>', '', text))
    for wanted in (f'href="{release["installer"]}"', f'<code>{release["installerSha256"]}</code>', f'href="{release_page(release)}"'):
        if wanted not in prose:
            raise ValueError(f'{page}: the download has no {wanted}')


PLACE = re.compile(r'(?s)<!--# block name="([a-z]+)" -->(.*?)<!--# endblock -->'
                   r'<!--# include virtual="/page/\1(?:\?release=[\w.%-]*)?" stub="\1" -->')


def check_places(page, text):
    """nginx fills these in (admin/parts.mjs). It does what every "<!--#" says, so there can't be another one."""
    wanted = ['settings', 'announcement'] + {'index.html': ['pin'], 'changelog.html': ['planned']}.get(page, [])
    if page == 'admin.html' or not page.endswith('.html'):
        wanted = []
    found = [name for name, _ in PLACE.findall(text)]
    if found != wanted or text.count('<!--#') != 3 * len(wanted):
        raise ValueError(f'{page}: has places for {found}, not for {wanted}, or one of them is broken')


def is_docs_link(link):
    # The plugin reference leads to the guides in the repository and to Discord's list of events.
    repo = 'https://github.com/cindermod/cinder/'
    file = link.removeprefix(repo + 'blob/main/').split('#')[0]
    if link.startswith(repo + 'blob/main/'):
        return '..' not in file and not file.startswith('/') and (REPO / file).exists()
    return link in (repo + 'issues', 'https://discord.com/developers/docs/events/gateway-events')


def check_menu(page, text):
    """The plugin reference belongs to Developers: that entry is marked on its pages, and the footer leads there."""
    menu, footer = (''.join(re.findall(rf'(?s)<{tag}\b.*?</{tag}>', text)[:1]) for tag in ('nav', 'footer'))
    entry = re.search(r'<a\b[^>]*href="/developers"[^>]*>', menu)
    if 'href="/docs"' in menu or not entry:
        raise ValueError(f'{page}: the menu needs Developers and no entry for the docs')
    inside = page in ('learn.html', 'developers.html', 'docs.html', 'theme-builder.html') or page.startswith(('dev-', 'docs-'))
    if ('aria-current=' in entry[0]) != inside:
        raise ValueError(f'{page}: Developers is {"not " * inside}marked in the menu')
    if 'href="/docs"' not in footer or page == 'developers.html' and text.count('href="/docs"') < 2:
        raise ValueError(f'{page}: no link to the plugin reference')


def check_not_found(text):
    """The server sends 404.html for any address that doesn't exist, like /docs/x/y. A relative path would lead nowhere there."""
    page = PreviewCheck()
    page.feed(text)
    page.close()
    # A picture can be in srcset or in a style as well. The scripts have their own addresses, below /_next/.
    shown = re.sub(r'(?s)<script\b[^>]*>.*?</script>', '', text)
    more = [part.split()[0] for value in re.findall(r'(?i)\b(?:srcset|imagesrcset)="([^"]+)"', shown) for part in value.split(',')]
    more += re.findall(r'url\((?:&quot;|["\'])?([^)"\'&]+)', shown)
    for link in [link or '' for _, _, link in page.links] + more:
        if not re.match(r'/(?!/)|#|https://', link):
            raise ValueError(f'404.html: "{link}" has to be an absolute path')
    if re.search(r'(?i)<base\b|<meta[^>]*http-equiv="refresh"|<form\b', text):
        raise ValueError('404.html: has a base address, a redirect or a form')
    main = ''.join(re.findall(r'(?s)<main\b.*?</main>', text)[:1])
    missing = [link for link in ('/', '/install', '/library', '/docs', DISCORD) if f'href="{link}"' not in main]
    if missing:
        raise ValueError(f'404.html: no link to {", ".join(missing)}')
    if not re.search(r'<meta[^>]*name="referrer"[^>]*content="no-referrer"', text):
        raise ValueError('404.html: a link would tell where the visitor was')


def check_preview(preview=False):
    release_day.check(RELEASE)
    if 'linux' in RELEASE['systems'] and not re.fullmatch(r'\d+\.\d+\.\d+', RELEASE['linuxVersion']):
        raise ValueError('release.json: Linux is out, and linuxVersion has no number')
    check_authors()
    check_discord_ids()
    for page in OUTPUT.rglob('*'):
        if page.suffix in ('.html', '.txt') and page.parent != OUTPUT / 'static':
            check_places(page.name, page.read_text(encoding='utf-8'))
    pages = {}
    for page in OUTPUT.glob('*.html'):
        parser = PreviewCheck()
        try:
            parser.feed(page.read_text(encoding='utf-8'))
            parser.close()
        except ValueError as exc:
            raise ValueError(f'{page.name}: {exc}') from exc
        pages[page.name] = parser
        check_release(page.name, page.read_text(encoding='utf-8'), RELEASE)
        check_systems(page.name, page.read_text(encoding='utf-8'), RELEASE)
        check_menu(page.name, page.read_text(encoding='utf-8'))
        if parser.placeholders and not preview:
            raise ValueError(f'{page.name}: {parser.placeholders} parts are not made yet')
    required = {'index.html','install.html','library.html','developers.html','project.html',
                'contributing.html','vencord.html','security.html','privacy.html','guide.html',
                'builds.html','docs.html','learn.html','changelog.html','theme-builder.html'}
    if not required <= pages.keys() or len([p for p in pages if p.startswith('dev-')]) < 6:
        raise ValueError('Incomplete site export')
    for page in ('index.html', 'install.html'):
        check_download(page, (OUTPUT / page).read_text(encoding='utf-8'), RELEASE)
    if (OUTPUT / 'builds.html').read_text().count('<td data-target=') != 18:
        raise ValueError('Incomplete build table')
    for system in ('windows', 'mac', 'linux'):
        # The others only have their place in the picker. check_systems() looks for steps.
        steps = {system + '-primary', system + '-other'} if system in RELEASE['systems'] else set()
        if not {system} | steps <= pages['install.html'].ids:
            raise ValueError(f'Missing installer options for {system}')
    check_not_found((OUTPUT / '404.html').read_text(encoding='utf-8'))
    changelog.check((OUTPUT / 'changelog.html').read_text(encoding='utf-8'), RELEASE)
    seo.check(OUTPUT)
    for name, page in pages.items():
        # The header and the footer each have one.
        if page.links.count(('a', 'href', DISCORD)) < 2:
            raise ValueError(f'{name}: missing Discord link')
        if ('a', 'href', GITHUB) not in page.links:
            raise ValueError(f'{name}: missing link to the repository')
        for tag, attr, link in page.links:
            target = urlsplit(link)
            if tag == 'a' and attr == 'href':
                if link in (DISCORD, GITHUB):   # the footer has both
                    continue
                if (name, link) in OUTSIDE:
                    continue
                if RELEASE['released'] and name in ('index.html', 'install.html') and link in (
                        RELEASE['installer'], release_page(RELEASE)):
                    continue
                if RELEASE['released'] and name == 'install.html' and 'linux' in RELEASE['systems'] and link == DEB:
                    continue
                if name == 'changelog.html' and re.fullmatch(re.escape(RELEASE['github']) + r'/tag/v\d+\.\d+\.\d+(-linux)?', link):
                    continue
                if RELEASE['released'] and name in ('index.html', 'install.html', 'privacy.html') and link == RELEASE['powershell'].split()[1]:
                    continue   # the script, to read it first
                if name == 'admin.html' and link == '/api/auth/login':
                    continue
                if target.scheme == 'mailto' and target.path == 'security@inimi.dev':
                    continue
                if name in ('project.html', 'privacy.html') and link == 'mailto:contact@inimi.dev':
                    continue
                if name == 'privacy.html' and link in PRIVACY_LINKS:
                    continue
                repo = 'https://github.com/cindermod/cinder/blob/main/'
                if (name in ('developers.html', 'install.html', 'learn.html', 'library.html', 'security.html') or name.startswith('dev-')) and link.startswith(repo):
                    doc = link[len(repo):].split('#')[0]
                    if '..' not in doc and not doc.startswith('/') and (REPO / doc).is_file():
                        continue
                if name.startswith('docs') and is_docs_link(link):
                    continue
                if name == 'learn.html' and link in LEARN_LINKS:
                    continue
                if name == 'contributing.html' and (link in CONTRIBUTING_LINKS or link and link == LINKS['board']):
                    continue
                if name == 'project.html' and target.scheme == 'https' and target.netloc in (
                        'github.com', 'inimi.dev', 'soulthread.dev'):
                    continue
            if target.path.startswith('/_next/'):
                if not (OUTPUT / unquote(target.path[1:])).is_file():
                    raise ValueError(f'Missing asset {link}')
                continue
            path = target.path.removeprefix('/') if target.path else name
            if target.path == '/':
                path = 'index.html'
            elif '.' not in path:
                path += '.html'
            if target.scheme or target.netloc or '..' in path.split('/'):
                raise ValueError(f'{name}: nonlocal link {link}')
            if path in ('llms.txt', 'llms-full.txt') and (OUTPUT / path).is_file():
                continue
            if path not in pages and (not path.startswith('static/') or not (OUTPUT / path).is_file()):
                raise ValueError(f'{name}: unavailable destination {link}')
            if target.fragment and (path not in pages or target.fragment not in pages[path].ids):
                raise ValueError(f'{name}: missing section {link}')


if __name__ == '__main__':
    check_preview('--preview' in sys.argv[1:])

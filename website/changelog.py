"""What /changelog shows: the versions that are out, from docs/releases, and the plans in next.txt.

<version>.txt is the plain text that a release has (tools/release.py --notes). <version>.md has the same words with
marks for the page: **bold**, `code` and [text](/page). Without it the page shows the plain text. Linux has releases of
its own: <version>-linux.txt and .md. release.json decides what is out, so there is nothing to do here on the day of a release.
"""
from datetime import date
from pathlib import Path
import re
import subprocess

FOLDER = 'docs/releases'
PLANNED = 'Planned for '
LINUX = '-linux'
MARK = re.compile(r'\*\*(?=\S)([^*]+)(?<=\S)\*\*|`([^`\s](?:[^`]*[^`\s])?)`|\[([^][]+)\]\((/(?!/)[\w./#-]*)\)')


def number(version):
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError(f'{FOLDER}: {version} is not a version such as 1.0.2')
    return tuple(map(int, version.split('.')))


def order(name):
    """The newest number first when reversed. With the same number, Linux comes after the other."""
    return number(name.removesuffix(LINUX)), not name.endswith(LINUX)


def newest(state):
    """The versions that release.json says are the newest: {is it the one for Linux: its name}."""
    if not state['released']:
        return {}
    return {False: state['version']} | ({True: state['linuxVersion'] + LINUX} if 'linux' in state.get('systems', ()) else {})


def marked(text):
    """[{kind, text, to}] for the page. Everything that isn't one of the three marks stays the text that it is."""
    found, end = [], 0
    for mark in MARK.finditer(text):
        bold, code, link, to = mark.groups()
        found += [{'kind': 'text', 'text': text[end:mark.start()], 'to': ''},
                  {'kind': 'bold' if bold else 'code' if code else 'link', 'text': bold or code or link, 'to': to or ''}]
        end = mark.end()
    found.append({'kind': 'text', 'text': text[end:], 'to': ''})
    return [piece for piece in found if piece['text']]


def plain(text):
    return ''.join(piece['text'] for piece in marked(text))


def text_of(folder, version):
    """The text of a version, and whether it has marks."""
    signed, page = folder / f'{version}.txt', folder / f'{version}.md'
    if version == 'next':
        return signed.read_text(encoding='utf-8'), True
    if not page.is_file():
        return signed.read_text(encoding='utf-8'), False
    text = page.read_text(encoding='utf-8')
    if signed.is_file() and plain(text).strip() != signed.read_text(encoding='utf-8').strip():
        raise ValueError(f'{FOLDER}: {page.name} and {signed.name} need the same words, only with marks in {page.name}')
    return text, True


def parts(name, text, marks=True):
    """[{title, texts, items}]: what is before the first heading has the title ''."""
    found = [{'title': '', 'texts': [], 'items': []}]
    for line in filter(None, map(str.strip, text.split('\n'))):
        if line.startswith('# '):
            found.append({'title': line[2:], 'texts': [], 'items': []})
        else:
            found[-1]['items' if line.startswith('- ') else 'texts'].append(line.removeprefix('- '))
    # The last line is for Discord, where the text has no other links. The page has its own.
    if found[-1]['items'] and found[-1]['texts'] and 'https://' in found[-1]['texts'][-1]:
        found[-1]['texts'].pop()
    empty = [part['title'] for part in found[1:] if not part['items'] and not part['texts']]
    if empty or len(found) < 2:
        raise ValueError(f'{FOLDER}/{name}: ' + (f'nothing under "{empty[0]}"' if empty else 'has no headings'))
    for part in found:
        for kind in ('texts', 'items'):
            part[kind] = [marked(line) if marks else [{'kind': 'text', 'text': line, 'to': ''}] for line in part[kind]]
    return found if found[0]['texts'] or found[0]['items'] else found[1:]


def day_of(repo, version):
    """The day of the version's tag, or None."""
    got = subprocess.run(['git', '-C', str(repo), 'log', '-1', '--no-show-signature', '--format=%cs', f'refs/tags/v{version}', '--'],
                         capture_output=True, text=True)
    return got.stdout.strip() or None if got.returncode == 0 else None


def released(repo, state):
    now, shown = newest(state), []
    if not now:
        return []
    folder = Path(repo) / FOLDER
    files = {file.stem for file in folder.iterdir() if file.suffix in ('.txt', '.md') and file.stem != 'next'}
    for version in now.values():
        if version not in files:
            raise ValueError(f'{FOLDER}/{version}.txt is missing: it has the text of that release')
    for version in sorted(files, key=order, reverse=True):
        day = day_of(repo, version)
        # A file can be there before its release. Only release.json and the tag say that people can get it.
        last = now.get(version.endswith(LINUX))
        if not last or order(version) > order(last) or version != last and not day:
            print(f'Not on the changelog: {version} is not out, or its tag is not here')
            continue
        when = date.fromisoformat(day) if day else None
        shown.append({'version': version, 'title': version.replace(LINUX, ' for Linux'), 'newest': version == last,
                      'date': day, 'day': f'{when.day} {when:%B %Y}' if when else None,
                      'parts': parts(version, *text_of(folder, version))})
    return shown


def planned(repo, state):
    """{version, items}, or None when that version is out: then its plans are done or have to move."""
    [plan] = parts('next.txt', (Path(repo) / FOLDER / 'next.txt').read_text(encoding='utf-8'))
    version = plan['title'].removeprefix(PLANNED)
    if not plan['title'].startswith(PLANNED) or plan['texts'] or not plan['items']:
        raise ValueError(f'{FOLDER}/next.txt: needs "# {PLANNED}1.0.2" and a list')
    if state['released'] and number(version) <= number(state['version']):
        print(f'{FOLDER}/next.txt still has the plans for {version}, which is out: the changelog shows none')
        return None
    return {'version': version, 'items': plan['items']}


def changelog(repo, state):
    return {'planned': planned(repo, state), 'released': released(repo, state)}


def check(text, state):
    """The finished page."""
    if not state['released']:
        return
    shown = re.findall(r'<section class="version" id="([^"]+)"', text)
    out = newest(state)
    first = {linux: next((v for v in shown if v.endswith(LINUX) == linux), None) for linux in (False, True)}
    if first != {False: None, True: None} | out or shown != sorted(set(shown), key=order, reverse=True):
        raise ValueError(f"changelog.html: shows {shown}, and {' and '.join(out.values())} is out")
    for version in re.findall(PLANNED + r'(?:<!-- -->)?(\d[\d.]*)', text):
        if number(version) <= number(state['version']):
            raise ValueError(f'changelog.html: {version} is out and still planned')

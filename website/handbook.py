"""Generate the guide index, shared navigation and source listings from the tested files."""
from html import escape
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
LESSONS = {
    'first-plugin': ('Your first plugin', 'Beginner', 'Add a setting and change outgoing text with Wave.'),
    'events': ('Events and commands', 'Intermediate', 'Count messages by channel and show the result locally.'),
    'menus': ('Menus and Vencord ports', 'Intermediate', 'Add a copy action with TSX and learn which APIs carry over.'),
    'native': ('Native C++ helpers', 'Advanced', 'Pass data across the JavaScript boundary and keep a fallback.'),
    'platforms': ('Build for desktop', 'Cross-platform', 'Compile and check a runtime on Windows, macOS or Linux.'),
    'testing': ('Test and contribute', 'Reference', 'Debug reloads, catch regressions and prepare a pull request.'),
}
TOKEN = re.compile(r'"(?:[^"\\]|\\.)*"|//[^\n]*|\b(?:import|from|const|export|default|if|return|function|let|await|static|using|auto|true|false|for|of|void|new)\b')


def source(path):
    root = HERE / 'examples'
    file = (root / path).resolve()
    if not file.is_relative_to(root) or file.suffix not in ('.ts', '.tsx', '.mjs', '.cpp'):
        raise ValueError(f'Invalid guide source: {path}')
    code = file.read_text(encoding='utf-8').strip()
    parts = []
    pos = 0
    for match in TOKEN.finditer(code):
        token = match[0]
        color = 'string' if token.startswith('"') else 'comment' if token.startswith('//') else 'keyword'
        parts.extend((escape(code[pos:match.start()]), f'<span class="tok-{color}">{escape(token)}</span>'))
        pos = match.end()
    return ''.join(parts) + escape(code[pos:])


def listing(match):
    path = match[1]
    return (f'<figure class="listing"><figcaption>runtime/{escape(path)}</figcaption>'
            f'<pre><code>{source(path)}</code></pre></figure>')


def index():
    return ''.join(
        f'<li><a href="/dev-{key}"><small>{i:02} · {level}</small>'
        f'<h3>{title}</h3><p>{desc}</p></a></li>'
        for i, (key, (title, level, desc)) in enumerate(LESSONS.items(), 1))


def chapter(key):
    keys = list(LESSONS)
    at = keys.index(key)
    title, level, _ = LESSONS[key]
    body = (HERE / 'lessons' / f'{key}.html').read_text(encoding='utf-8')
    body = re.sub(r'@@file:([A-Za-z0-9_./]+)@@', listing, body)
    body = re.sub(r'href="([a-z-]+)\.html', r'href="/\1', body)
    links = ''.join(f'<a href="/dev-{slug}"><span>{i:02}</span>{info[0]}</a>'
                    for i, (slug, info) in enumerate(LESSONS.items(), 1))
    links = links.replace(f'href="/dev-{key}"', f'aria-current="page" href="/dev-{key}"')
    prev = f'<a href="/dev-{keys[at-1]}">← {LESSONS[keys[at-1]][0]}</a>' if at else ''
    following = (f'<a href="/dev-{keys[at+1]}">{LESSONS[keys[at+1]][0]} →</a>'
                 if at + 1 < len(keys) else '<a href="/developers">All chapters →</a>')
    return f'''<div class="rail inner course">
  <aside aria-label="Chapters"><a href="/developers">Developer guide</a>{links}</aside>
  <article class="developers lesson">
    <a class="toc-link" href="/developers">← Developer guide</a>
    <div class="chapter-label">Chapter {at + 1} of {len(keys)} · {level}</div>
    <h1>{title}</h1>
    {body}
    <div class="chapter-links">{prev}{following}</div>
  </article>
</div>'''

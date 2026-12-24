"""The milestones on the About page: the X-Milestone lines of the commits, and what was before them.

milestones.json has the ones from before there were such lines ("earlier"). A commit can't be reworded
later, so "change" there has another text for a commit's milestone, or null to leave it out:
{"change": {"<its whole id>": "Another text."}}
"""
from datetime import date
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
SHORTEST, LONGEST = 10, 140     # as in tools/commit-title.mjs
SHOWN = 8


def good(text):
    return SHORTEST <= len(text) <= LONGEST and text.isprintable() and '\ufffd' not in text


def of_commits(repo):
    """[(day, commit, text)], the newest first."""
    def git(*args):
        return subprocess.run(['git', '-C', str(repo), *args], check=True, capture_output=True,
                              encoding='utf-8', errors='replace').stdout
    if git('rev-parse', '--is-shallow-repository').strip() != 'false':
        raise ValueError('The milestones need every commit: fetch the whole history (fetch-depth: 0)')
    out = git('log', '-z', '--no-show-signature', '--format=%H%x09%cs%x09%(trailers:key=X-Milestone,valueonly,unfold,separator=%x09)')
    found = []
    for line in out.split('\0'):
        commit, day, *texts = line.strip('\n').split('\t') if line.strip() else ('', '')
        found += [(day, commit, text.strip()) for text in texts[:1] if text.strip()]
    return found


def milestones(repo, file=HERE / 'milestones.json'):
    """[{date, day, text}] for the page: the newest first, no text twice."""
    known = json.loads(file.read_text(encoding='utf-8'))
    found = []
    for day, commit, text in of_commits(repo):
        text = known['change'].get(commit, text)
        if text is not None and not good(text):
            print(f'Left out: the milestone of {commit[:8]} is too short, too long or has odd characters')
        elif text is not None:
            found.append((day, text))
    for entry in known['earlier']:
        if not good(entry['text']):
            raise ValueError(f"milestones.json: the text of {entry['date']} is too short or too long")
        found.append((entry['date'], entry['text']))
    seen, shown = set(), []
    for day, text in sorted(found, key=lambda f: f[0], reverse=True):
        if text.lower() not in seen:
            seen.add(text.lower())
            when = date.fromisoformat(day)
            shown.append({'date': day, 'day': f'{when.day} {when:%b %Y}', 'text': text})
    return shown[:SHOWN]

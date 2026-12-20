#!/usr/bin/env python3
"""Build Cinder's website into website/dist/ (plain static files).

    python website/build.py [--out DIR] [--offline] [--release TAG]

Reads the repo it lives in:
  - runtime/plugins/<name>/index.ts(x): each plugin's definePlugin({...}) block (name, description,
    authors, tags, required),
  - PROGRESS.md: the Plugins table (status and note per plugin) and the Summary line,
and, unless --offline, the latest GitHub release of the repo (version, asset links). With no release
(or offline) the download buttons use github.com/<repo>/releases/latest/download/<asset>, which works
as soon as a release with those asset names exists.

Standard library only (Python 3.9+). Re-run it for every release.
"""
import argparse
import html
import json
import math
import os
import re
import shutil
import sys
import urllib.error
import urllib.request
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(HERE)
SRC = os.path.join(HERE, "src")

# ---- site settings: change these here --------------------------------------------------------
REPO = "InimicalPart/cinder"
SITE_URL = "https://cinder.inimi.dev"
# Where the one-line installers (install.sh / install.ps1 + manifest, from install/make_manifest.py)
# are served. Must match CINDER_DEFAULT_BASE / $CinderDefaultBase in install/install.sh and .ps1.
INSTALL_BASE = os.environ.get("CINDER_SITE_INSTALL_BASE", "https://cinder.inimi.dev/dl")
# Release asset per OS (names as install/make_manifest.py writes them, see docs/install.md), what
# it runs on, how well Cinder works there (PROGRESS.md's Platforms table) and the builds it lacks.
DOWNLOADS = [
    {"os": "windows", "label": "Windows", "asset": "CinderInstaller-windows-x86_64.exe",
     "kind": "Installer (.exe)", "arch": "x64", "req": "Windows 10 or 11 on x64",
     "state": "works", "state_label": "Main platform", "shell": "PowerShell",
     "missing": "Windows on Arm (in progress)"},
    {"os": "macos", "label": "macOS", "asset": "CinderInstaller-macos-arm64.zip",
     "kind": "Installer app (.zip)", "arch": "Apple silicon", "req": "A Mac with Apple silicon (M1 or newer)",
     "state": "partial", "state_label": "Most things work", "shell": "Terminal",
     "missing": "Intel Macs"},
    {"os": "linux", "label": "Linux", "asset": "cinder-linux-x86_64.tar.gz",
     "kind": "Tarball (.tar.gz)", "arch": "x86-64", "req": "x86-64 with Python 3.9 or newer (with venv)",
     "state": "partial", "state_label": "Early", "shell": "Terminal",
     "missing": "Linux on Arm"},
]
# Platform support on the home page: one card per system, one bar per architecture. States:
# "supported", "progress" (work has started), "planned". Keep it in step with PROGRESS.md's Platforms.
PLATFORMS = [
    {"group": "desktop", "name": "Windows", "icon": "windows",
     "note": "Main platform. Every plugin status on this site is measured here.",
     "arches": [("x64", "", "supported"), ("arm64", "a port has started", "progress")]},
    {"group": "desktop", "name": "Linux", "icon": "linux",
     "note": "Early: plugins, settings pages and themes work; context-menu items, slash commands and toasts don't yet.",
     "arches": [("x86-64", "early", "supported"), ("arm64", "Discord doesn't ship it yet", "planned")]},
    {"group": "desktop", "name": "macOS", "icon": "macos",
     "note": "Most things work. Themes and pop-up windows from plugins are still missing.",
     "arches": [("arm64", "Apple silicon", "supported"), ("x64", "Intel", "planned")]},
    {"group": "mobile", "name": "Android", "icon": "android", "note": "",
     "arches": [("arm64", "", "planned"), ("other", "", "planned")]},
    {"group": "mobile", "name": "iOS", "icon": "ios", "note": "",
     "arches": [("arm64", "", "planned")]},
]
PLATFORM_STATES = {"supported": "Supported", "progress": "In progress", "planned": "Planned"}
# Plugins shown in the home page's preview of Cinder's Plugins page (skipped if one is gone).
PREVIEW_PLUGINS = ["ClearURLs", "MessageLogger", "Translate", "SpotifyControls", "WhoReacted", "CharacterCounter"]
PREVIEW_ON = {"ClearURLs", "Translate", "WhoReacted"}
# Same people as kCredits in runtime/ui/native_page.cpp, with the display names and profile pictures they
# use on Discord (as they asked). "avatar": a picture in website/src/img/
# (square, at least 104 px; .webp, .png or .jpg), copied into the site. Without one the card shows the
# name's first letter. Never link a picture on another host.
CREDITS = [
    {"name": "Inimi", "role": "Creator", "github": "InimicalPart", "site": "https://inimi.dev", "avatar": "credits-inimi.webp"},
    {"name": "Ray", "role": "Contributor", "github": "1rb", "site": None, "avatar": "credits-ray.webp"},
    {"name": "SoulThread", "role": "Contributor", "github": "soulthread2597", "site": "https://soulthread.dev",
     "avatar": "credits-soulthread.webp"},
    {"name": "nathan", "role": "Contributor", "github": "narphaaa", "site": None, "avatar": "credits-nathan.webp"},
]
# Nothing on the site may point at ways around Discord's access gate, or at placeholder hosts.
FORBIDDEN = ["phoenixpatcher", "phoenix-patcher", "vendicated.workers", "gate-only", "app-access", "app_access",
             "-gate ", "--gate", "access gate only", "cinder.example", "bypass", "unlocker", "unlock phoenix"]
PAGES = ["index", "plugins", "install", "faq", "credits", "404"]
ASSETS = ["style.css", "site.js", "plugins.js"]   # copied from src/ to dist/assets/
IMG = os.path.join(SRC, "img")   # pictures (credits avatars), copied to dist/img/

STATUS = {  # PROGRESS.md legend -> what the site shows (statuses are for Windows unless a note says otherwise)
    "✅": ("works", "Works"),
    "⚠️": ("partial", "Partial"),
    "🧩": ("core", "Built in"),
    "🚧": ("partial", "In progress"),
    "⌛": ("partial", "Waiting"),
}
# Shown for a plugin with no row in PROGRESS.md, and for a "works" row whose note says it was not
# tried in a running Discord yet ("not checked live", "not live").
UNTESTED = ("untested", "Not tested live")
NOT_LIVE = re.compile(r"not checked live|\bnot live\b", re.I)

warnings = []


def warn(msg):
    warnings.append(msg)
    print("warning: " + msg, file=sys.stderr)


# ---- plugin metadata ------------------------------------------------------------------------

def skip_string(s, i):
    """i at a quote; returns the index after the closing quote (template literals: ${} nested)."""
    q = s[i]
    i += 1
    while i < len(s):
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if q == "`" and s.startswith("${", i):
            i = match_brace(s, i + 1) + 1
            continue
        if c == q:
            return i + 1
        i += 1
    return i


def regex_allowed(s, i):
    """A / at i starts a regex literal (not a division) when what comes before cannot end a value."""
    if s.startswith("/>", i) or (i > 0 and s[i - 1] == "<"):
        return False   # JSX: <Tag /> and </Tag>
    j = i - 1
    while j >= 0 and s[j] in " \t\r\n":
        j -= 1
    if j < 0 or s[j] in "(,=:[!&|?{};+-*%<>~^":
        return True
    return bool(re.search(r"\b(?:return|typeof|case|in|of)$", s[max(0, j - 8):j + 1]))


def skip_regex(s, i):
    i += 1
    in_class = False
    while i < len(s) and s[i] != "\n":
        c = s[i]
        if c == "\\":
            i += 2
            continue
        if c == "[":
            in_class = True
        elif c == "]":
            in_class = False
        elif c == "/" and not in_class:
            return i + 1
        i += 1
    return i


def split_top(inner):
    """Splits on commas that are not inside brackets, strings or comments."""
    items, i, last = [], 0, 0
    while i < len(inner):
        c = inner[i]
        if c in "\"'`":
            i = skip_string(inner, i)
            continue
        if c in "{[(":
            i = match_brace(inner, i) + 1
            continue
        if inner.startswith("//", i):
            nl = inner.find("\n", i)
            i = len(inner) if nl < 0 else nl
            continue
        if c == ",":
            items.append(inner[last:i])
            last = i + 1
        i += 1
    items.append(inner[last:])
    return items


def match_brace(s, i):
    """i at an opening bracket; returns the index of its partner, skipping strings and comments."""
    pairs = {"{": "}", "[": "]", "(": ")"}
    stack = [pairs[s[i]]]
    i += 1
    while i < len(s):
        c = s[i]
        if c in "\"'`":
            i = skip_string(s, i)
            continue
        if s.startswith("//", i):
            i = s.find("\n", i)
            if i < 0:
                return len(s)
            continue
        if s.startswith("/*", i):
            i = s.find("*/", i) + 2
            continue
        if c == "/" and regex_allowed(s, i):
            i = skip_regex(s, i)
            continue
        if c in pairs:
            stack.append(pairs[c])
        elif c in ")]}":
            stack.pop()
            if not stack:
                return i
        i += 1
    raise ValueError("unbalanced brackets")


def top_level_props(body):
    """Splits an object literal's body into {key: raw value} for its top-level properties."""
    props, i, n = {}, 0, len(body)
    while i < n:
        m = re.compile(r"\s*(?://[^\n]*\n\s*|/\*.*?\*/\s*)*([A-Za-z_$][\w$]*)\s*([:(,])", re.S).match(body, i)
        if not m:
            # spread, computed key, or something else: skip to the next top-level comma
            pass
        start = (m.end() - (m.group(2) == "(")) if m else i   # a method: match its (params)
        j = start
        while j < n and body[j] != ",":
            c = body[j]
            if c in "\"'`":
                j = skip_string(body, j)
                continue
            if c in "{[(":
                j = match_brace(body, j) + 1
                continue
            if body.startswith("//", j):
                j = body.find("\n", j)
                j = n if j < 0 else j
                continue
            if body.startswith("/*", j):
                j = body.find("*/", j) + 2
                continue
            j += 1
        if m and m.group(2) == ":":
            props.setdefault(m.group(1), body[start:j].strip())
        i = j + 1
    return props


def js_string(raw):
    """A JS string expression made of literals joined with +; None if it is anything else."""
    out, i, raw = [], 0, raw.strip()
    while i < len(raw):
        if raw[i] in "\"'`":
            end = skip_string(raw, i)
            lit = raw[i + 1:end - 1]
            if raw[i] == "`" and "${" in lit:
                return None
            if raw[i] != '"':
                lit = re.sub(r'(?<!\\)"', '\\"', lit.replace("\\'", "'").replace("\\`", "`"))
            out.append(json.loads('"' + lit.replace("\n", "\\n") + '"'))
            i = end
        elif raw[i] in " \t\r\n+":
            i += 1
        else:
            return None
    return "".join(out) if out else None


def js_array_items(raw):
    raw = raw.strip()
    if not raw.startswith("["):
        return None
    inner = raw[1:match_brace(raw, 0)]
    items = [re.sub(r"^(?:\s*//[^\n]*\n)+", "", x).strip() for x in split_top(inner)]
    return [x for x in items if x and not x.startswith("//")]


def author_name(item):
    m = re.fullmatch(r"(?:Devs|EquicordDevs)\.([\w$]+)", item)
    if m:
        return m.group(1)
    m = re.fullmatch(r"(?:Devs|EquicordDevs)\[\s*[\"']([^\"']+)[\"']\s*\]", item)
    if m:
        return m.group(1)
    m = re.search(r"name\s*:\s*[\"']([^\"']+)[\"']", item)
    if m:
        return m.group(1)
    return None


def dashes(text):
    """Site wording: no em dashes (a plain hyphen instead), and "Discord" for Phoenix."""
    text = re.sub(r"\s*\u2014\s*", " - ", text)
    return re.sub(r"\bPhoenix\b", "Discord", text)   # the site calls it Discord's new desktop app


def read_plugin(folder):
    for fn in ("index.tsx", "index.ts", "index.jsx", "index.js"):
        path = os.path.join(folder, fn)
        if os.path.isfile(path):
            break
    else:
        warn(f"{os.path.basename(folder)}: no index.ts(x)")
        return None
    with open(path, encoding="utf-8") as f:
        src = f.read()
    m = re.search(r"export\s+default\s+definePlugin\s*\(\s*\{", src)
    if not m:
        warn(f"{os.path.basename(folder)}: no 'export default definePlugin({{'")
        return None
    start = m.end() - 1
    body = src[start + 1:match_brace(src, start)]
    props = top_level_props(body)
    p = {"folder": os.path.basename(folder)}
    p["name"] = js_string(props.get("name", "")) or ""
    p["description"] = dashes(js_string(props.get("description", "")) or "")
    authors = []
    for item in js_array_items(props.get("authors", "[]")) or []:
        a = author_name(item)
        if a:
            authors.append(a)
        else:
            warn(f"{p['folder']}: author not understood: {item}")
    p["authors"] = authors
    tags = []
    for item in js_array_items(props.get("tags", "[]")) or []:
        t = js_string(item)
        if t:
            tags.append(t)
    p["tags"] = tags
    p["required"] = props.get("required", "").strip() == "true"
    p["native"] = os.path.isfile(os.path.join(folder, "native.cpp"))
    for k in ("name", "description"):
        if not p[k]:
            warn(f"{p['folder']}: could not read '{k}'")
    if not authors:
        warn(f"{p['folder']}: no authors read")
    return p


def read_progress():
    """PROGRESS.md: {lower-case plugin name: {status, note, star}} plus the platform summary."""
    path = os.path.join(REPO_ROOT, "PROGRESS.md")
    rows, section = {}, None
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    for line in lines:
        if line.startswith("## "):
            section = line[3:].strip()
            continue
        if section != "Plugins" or not line.startswith("| ") or line.startswith("| Plugin") or line.startswith("|---"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 5:
            continue
        name = re.sub(r"\s*\(.*\)$", "", cells[0]).strip()
        rows[name.lower()] = {"name": name, "status": cells[1], "star": bool(cells[2]),
                              "what": cells[3], "note": "|".join(cells[4:])}
    updated = next((l.split(":", 1)[1].strip() for l in lines if l.startswith("Last updated:")), "")
    return rows, updated


def clean_note(note):
    note = dashes(re.sub(r"`([^`]*)`", r"\1", note))
    note = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", note)
    note = re.sub(r"\s*\((?:PR\s*)?#\d+(?:,\s*#\d+)*\)", "", note)
    note = re.sub(r"\s*#\d+\b", "", note)
    note = re.sub(r"\(\s*,?\s*", "(", note).replace("()", "")
    note = re.sub(r"^(?:Native:|Was \w+\.)\s*", "", note.strip())
    note = re.sub(r"\b(n)ot checked live(?: yet)?\b", lambda m: m.group(1) + "ot fully tested yet", note, flags=re.I)
    note = re.sub(r"\s*\bChecked live\b\.?", "", note)            # a sentence of its own
    note = re.sub(r"\s*\(checked live\)|[;,]?\s*\bchecked live\b", "", note)
    note = re.sub(r"\s+([;,.)])", r"\1", note).strip(" ;,")
    if note.lower().startswith("triage:") or note.strip().lower() in ("ported", ""):
        return ""
    return (note[:1].upper() + note[1:]).rstrip(".")


ALIASES = {"expressionmanager": "expressioncloner"}


def collect_plugins():
    progress, updated = read_progress()
    base = os.path.join(REPO_ROOT, "runtime", "plugins")
    plugins = []
    for d in sorted(os.listdir(base), key=str.lower):
        folder = os.path.join(base, d)
        if not os.path.isdir(folder):
            continue
        p = read_plugin(folder)
        if not p:
            continue
        key = p["name"].lower()
        row = progress.get(key) or progress.get(ALIASES.get(key, "")) or progress.get(p["folder"].lower())
        if not row:
            warn(f"{p['name'] or p['folder']}: no row in PROGRESS.md's Plugins table")
            row = {"status": "", "note": "", "star": False}
        cls, label = STATUS.get(row["status"], UNTESTED)
        if row["status"] and row["status"] not in STATUS:
            warn(f"{p['name']}: status {row['status']} in PROGRESS.md for a plugin that ships")
        if cls == "works" and NOT_LIVE.search(row["note"]):
            cls, label = UNTESTED
        if p["required"]:
            cls, label = "core", "Built in"
        p.update(status=cls, statusLabel=label, note=clean_note(row["note"]))
        text = p["note"].lower()
        p["platformNote"] = [x for x in ("macOS", "Linux") if x.lower() in text]
        plugins.append(p)
    plugins.sort(key=lambda p: p["name"].lower())
    return plugins, updated


# ---- release -------------------------------------------------------------------------------

def fetch_release(tag):
    url = f"https://api.github.com/repos/{REPO}/releases/" + (f"tags/{tag}" if tag else "latest")
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json",
                                               "User-Agent": "cinder-website-build"})
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.load(r)
    except (urllib.error.URLError, OSError, ValueError) as e:
        warn(f"no release info from GitHub ({e}); download buttons use releases/latest/download links")
        return None


def downloads(release):
    assets = {a["name"]: a for a in (release or {}).get("assets", [])}
    out = []
    for d in DOWNLOADS:
        d = dict(d)
        a = assets.get(d["asset"])
        if release and not a:
            warn(f"release {release.get('tag_name')} has no asset {d['asset']}")
        if a:
            d["url"] = a["browser_download_url"]
        elif release:   # this release has no such file: the release page, not a dead link
            d["url"] = release.get("html_url") or f"https://github.com/{REPO}/releases/latest"
        else:
            d["url"] = f"https://github.com/{REPO}/releases/latest/download/{d['asset']}"
        d["size"] = f"{a['size'] / 1048576:.1f} MB" if a else ""
        out.append(d)
    return out


# ---- logo: the ember from install/linux-pkg/dev.inimi.Cinder.svg (the app menu icon) ---------

ICON = os.path.join(REPO_ROOT, "install", "linux-pkg", "dev.inimi.Cinder.svg")


def icon_paths():
    with open(ICON, encoding="utf-8") as f:
        svg = f.read()
    paths = re.findall(r"<path\b[^>]*/>", svg)
    if not paths:
        sys.exit(f"no <path> in {ICON}")
    return svg, paths


def logo_svg(tile=True, size=32, cls=""):
    svg, paths = icon_paths()
    if tile:
        return svg.strip()
    c = f' class="{cls}"' if cls else ""
    return (f'<svg{c} xmlns="http://www.w3.org/2000/svg" viewBox="7 6 50 50" width="{size}" height="{size}" '
            f'aria-hidden="true" focusable="false">' + "".join(paths) + "</svg>")


# ---- pages ---------------------------------------------------------------------------------

def esc(s):
    return html.escape(str(s), quote=True)


def render(template, values):
    def sub(m):
        k = m.group(1)
        if k not in values:
            raise KeyError(f"template value {{{{{k}}}}} not set")
        return str(values[k])
    return re.sub(r"\{\{\s*([\w.]+)\s*\}\}", sub, template)


def read_src(name):
    with open(os.path.join(SRC, name), encoding="utf-8") as f:
        return f.read()


ICONS = {   # inline icons (24x24, stroked), so nothing loads from elsewhere
    "download": '<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/>',
    "copy": '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
    "check": '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
}


def icon(name, size=20):
    return (f'<svg class="i" viewBox="0 0 24 24" width="{size}" height="{size}" aria-hidden="true" focusable="false" '
            f'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
            f'{ICONS[name]}</svg>')


def cmd_box(cmd, label="", live=True):
    """A command with a Copy button; before the first public release (live=False) it is shown
    greyed out, without the button, since the script it fetches isn't there yet."""
    lab = f'<p class="cmd-label">{esc(label)}</p>' if label else ""
    if not live:
        return (f'<div class="cmd cmd-off">{lab}<div class="cmd-box"><code tabindex="0">{esc(cmd)}</code>'
                f'<span class="cmd-wait">After release</span></div></div>')
    return (f'<div class="cmd">{lab}<div class="cmd-box"><code tabindex="0">{esc(cmd)}</code>'
            f'<button class="copy" type="button" aria-label="Copy command">{icon("copy", 18)}'
            f'<span class="copy-text">Copy</span></button></div></div>')


def os_picker(dls, cmds, live):
    tabs, panels = [], []
    for i, d in enumerate(dls):
        o = d["os"]
        sel = 'aria-selected="true"' if i == 0 else 'aria-selected="false" tabindex="-1"'
        tabs.append(f'<button type="button" role="tab" class="os-tab" id="tab-{o}" data-os="{o}" '
                    f'aria-controls="panel-{o}" {sel}>'
                    f'<span class="os-name">{esc(d["label"])}</span><span class="os-arch">{esc(d["arch"])}</span></button>')
        size = f', {d["size"]}' if d["size"] else ""
        if live:
            button = (f'<a class="btn btn-primary btn-big" href="{esc(d["url"])}">{icon("download", 22)}'
                      f'<span>Download for {esc(d["label"])}</span></a>')
        else:
            button = (f'<span class="btn btn-big btn-off" role="link" aria-disabled="true">{icon("download", 22)}'
                      f'<span>Download for {esc(d["label"])}</span></span>')
        meta = (f'<p class="os-meta">{esc(d["kind"])}{esc(size)}. {esc(d["req"])}.</p>')
        cmd = cmd_box(cmds[o], "Or paste this into " + d["shell"] if o != "linux" else "Paste this into a terminal",
                      live)
        if o == "linux":   # the one-line installer is the easy way on Linux; the tarball is what it fetches
            body = (cmd + f'<p class="os-meta">It downloads the release, checks it and sets up a <code>cinder</code> '
                    f'command and a menu entry. {esc(d["req"])}. '
                    + (f'<a href="{esc(d["url"])}">The tarball itself</a>{esc(size)}.</p>' if live else "</p>"))
        else:
            body = f'<div class="os-get">{button}{meta}</div>{cmd}'
        panels.append(
            f'<div class="os-panel" role="tabpanel" id="panel-{o}" data-os="{o}" aria-labelledby="tab-{o}">'
            f'<h3 class="os-panel-title">{esc(d["label"])} <span>{esc(d["arch"])}</span></h3>{body}'
            f'<p class="os-state"><span class="state {d["state"]}">{esc(d["state_label"])}</span> '
            f'No build yet for {esc(d["missing"])}.</p></div>')
    return (f'<div class="os-tabs" role="tablist" aria-label="Your system" hidden>{"".join(tabs)}</div>'
            f'<div class="os-panels">{"".join(panels)}</div>')


OS_ICONS = {   # plain shapes drawn here, not the systems' logos
    "windows": '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M12 4.5v15M3.5 12h17"/>',
    "linux": '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7 10 3 2.5L7 15M12.5 15.5H17"/>',
    "macos": '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2.5 18.5h19"/>',
    "android": '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M10.5 18.5h3"/>',
    "ios": '<rect x="6.5" y="2.5" width="11" height="19" rx="3"/><path d="M10.5 5h3"/>',
}


def platform_support():
    def card(p):
        bars = "".join(
            f'<li class="arch {st}"><span class="arch-bar" aria-hidden="true"></span>'
            f'<span class="arch-name">{esc(a)}</span>'
            + (f'<span class="arch-sub">{esc(sub)}</span>' if sub else "")
            + f'<span class="vh">: {PLATFORM_STATES[st]}</span></li>'
            for a, sub, st in p["arches"])
        note = f'<p class="plat-note">{esc(p["note"])}</p>' if p["note"] else ""
        return (f'<li class="plat"><div class="plat-head"><svg class="plat-icon" viewBox="0 0 24 24" width="28" '
                f'height="28" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" '
                f'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">{OS_ICONS[p["icon"]]}</svg>'
                f'<h4>{esc(p["name"])}</h4></div><ul class="arches" aria-label="{esc(p["name"])} builds">{bars}</ul>'
                f'{note}</li>')
    groups = [("desktop", "Desktop", ""),
              ("mobile", "Mobile, being explored", "Nothing to install on phones yet.")]
    out = []
    for key, label, sub in groups:
        cards = "".join(card(p) for p in PLATFORMS if p["group"] == key)
        s = f' <span>{esc(sub)}</span>' if sub else ""
        out.append(f'<div class="plat-group plat-{key}"><h3 class="plat-label">{esc(label)}{s}</h3>'
                   f'<ul class="plats">{cards}</ul></div>')
    legend = "".join(f'<li class="arch {k}"><span class="arch-bar" aria-hidden="true"></span>{v}</li>'
                     for k, v in PLATFORM_STATES.items())
    return "".join(out) + f'<ul class="plat-legend" aria-label="Legend">{legend}</ul>'


def preview_cards(plugins):
    by_name = {p["name"]: p for p in plugins}
    out = []
    for name in PREVIEW_PLUGINS:
        p = by_name.get(name)
        if not p:
            warn(f"preview plugin {name} is not in runtime/plugins")
            continue
        on = "true" if name in PREVIEW_ON else "false"
        desc = p["description"] if len(p["description"]) <= 64 else p["description"][:61].rstrip() + "..."
        out.append(f'<li class="mk-card"><div class="mk-card-head"><b>{esc(name)}</b>'
                   f'<button type="button" class="mk-switch" role="switch" aria-checked="{on}" '
                   f'aria-label="{esc(name)}, preview only"><span></span></button></div>'
                   f'<p>{esc(desc)}</p></li>')
    return "".join(out)


def plugin_card(p):
    authors = ", ".join(p["authors"])
    tags = "".join(f'<li>{esc(t)}</li>' for t in p["tags"])
    note = f'<p class="pnote">{esc(p["note"])}</p>' if p["note"] else ""
    return (f'<li class="plugin" data-status="{p["status"]}" data-tags="{esc("|".join(p["tags"]))}">'
            f'<div class="phead"><h3>{esc(p["name"])}</h3>'
            f'<span class="state {p["status"]}">{esc(p["statusLabel"])}</span></div>'
            f'<p class="pdesc">{esc(p["description"])}</p>{note}'
            f'<div class="pfoot">{"<p class=pauth>by " + esc(authors) + "</p>" if authors else ""}'
            f'{"<ul class=ptags aria-label=Tags>" + tags + "</ul>" if tags else ""}</div></li>')


def build(out, offline, tag, released):
    released_flag = released
    plugins, updated = collect_plugins()
    release = None if offline else fetch_release(tag)
    dls = downloads(release)
    version = (release or {}).get("tag_name", "")
    live = bool(version) or released_flag   # a public release exists: links and commands work

    counts = {k: sum(1 for p in plugins if p["status"] == k) for k in ("works", "partial", "untested", "core")}
    all_tags = sorted({t for p in plugins for t in p["tags"]}, key=str.lower)
    all_authors = sorted({a for p in plugins for a in p["authors"]}, key=str.lower)
    cmds = {"windows": f"irm {INSTALL_BASE}/install.ps1 | iex",
            "macos": f"curl -fsSL {INSTALL_BASE}/install.sh | sh",
            "linux": f"curl -fsSL {INSTALL_BASE}/install.sh | sh"}
    ps1_flag = f"& ([scriptblock]::Create((irm {INSTALL_BASE}/install.ps1)))"
    sh_flag = f"curl -fsSL {INSTALL_BASE}/install.sh | sh -s --"

    if version:
        release_note = (f'<p class="release ok">{icon("check", 18)}<span>Latest release: <b>{esc(version)}</b>. '
                        f'Free, and the source is on GitHub.</span></p>')
    elif released_flag:
        release_note = (f'<p class="release ok">{icon("check", 18)}<span>Downloads come straight from the latest '
                        f'release on GitHub.</span></p>')
    else:
        release_note = ('<p class="release soon"><span class="spark" aria-hidden="true"></span><span><b>Not released yet.</b> '
                        'Cinder is in testing. Downloads and the install commands open with its first public '
                        'release.</span></p>')

    dl_rows = "".join(
        (f'<li><a class="dl-row" data-os="{d["os"]}" href="{esc(d["url"])}">' if live else
         f'<li><span class="dl-row dl-off" data-os="{d["os"]}">')
        + f'{icon("download", 20)}<span class="dl-os">{esc(d["label"])} <span>{esc(d["arch"])}</span></span>'
        f'<span class="dl-kind">{esc(d["kind"])}{", " + esc(d["size"]) if d["size"] else ""}'
        f'{"" if live else ", after release"}</span>' + ("</a></li>" if live else "</span></li>")
        for d in dls)
    hero_cta = "" if live else (
        '<p class="hero-cta"><a class="btn btn-primary btn-big" href="plugins.html">Explore plugins</a>'
        '<a class="btn btn-ghost btn-big" href="install.html">How installing works</a></p>')
    values = {
        "repo_url": f"https://github.com/{REPO}",
        "releases_url": f"https://github.com/{REPO}/releases/latest",
        "issues_url": f"https://github.com/{REPO}/issues",
        "site_url": SITE_URL,
        "os_picker": os_picker(dls, cmds, live),
        "release_note": release_note,
        "hero_cta": hero_cta,
        "cmd_ps1": cmd_box(cmds["windows"], live=live),
        "cmd_sh": cmd_box(cmds["linux"], live=live),
        "cmd_ps1_update": cmd_box(ps1_flag + " -Update", live=live),
        "cmd_ps1_uninstall": cmd_box(ps1_flag + " -Uninstall", live=live),
        "cmd_sh_update": cmd_box(sh_flag + " --update", live=live),
        "cmd_sh_uninstall": cmd_box(sh_flag + " --uninstall", live=live),
        "plugin_count": len(plugins),
        "works_count": counts["works"],
        "partial_count": counts["partial"],
        "untested_count": counts["untested"],
        "core_count": counts["core"],
        "author_count": len([a for a in all_authors if a != "Cinder"]),
        "progress_updated": esc(updated),
        "version": esc(version or "latest"),
        "downloads_json": esc(json.dumps({d["os"]: {"url": d["url"], "label": d["label"]} for d in dls})),
        "download_rows": dl_rows,
        "preview_cards": preview_cards(plugins),
        "platform_support": platform_support(),
        "plugin_cards": "".join(plugin_card(p) for p in plugins),
        "tag_options": "".join(f'<option value="{esc(t)}">{esc(t)}</option>' for t in all_tags),
        "credit_cards": "".join(credit_card(c) for c in CREDITS),
        "plugin_authors": "".join(f"<li>{esc(a)}</li>" for a in all_authors if a != "Cinder"),
        "logo_svg": logo_svg(tile=False),
        "logo_big": logo_svg(tile=False, size=160, cls="big-ember"),
        "logo_mock": logo_svg(tile=False, size=44),
        "icon_download": icon("download", 20),
        "year": date.today().year,
    }

    layout = read_src("layout.html")
    titles = {"index": "Cinder: plugins and themes for Discord's new desktop app", "plugins": "Plugins | Cinder",
              "install": "Install | Cinder", "faq": "FAQ | Cinder", "credits": "Credits | Cinder",
              "404": "Not found | Cinder"}
    descs = {"index": f"Cinder adds {len(plugins)} bundled plugins, most of them ported from Vencord, themes and its own settings pages to Discord's new desktop app (Discord Phoenix) on Windows, macOS and Linux.",
             "plugins": f"All {len(plugins)} plugins bundled with Cinder, with how each one does on Windows today.",
             "install": "How to install, update and uninstall Cinder on Windows, macOS and Linux.",
             "faq": "Questions about Cinder: which Discord it works with, No Access, safety, updates and unsigned downloads.",
             "credits": "The people behind Cinder and the projects it builds on.",
             "404": "This page does not exist."}

    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(os.path.join(out, "assets"))
    for page in PAGES:
        body = render(read_src(f"{page}.html"), values)
        doc = render(layout, dict(values, title=esc(titles[page]), description=esc(descs[page]),
                                  canonical=f"{SITE_URL}/" + ("" if page == "index" else f"{page}.html"),
                                  body=body, page=page,
                                  head_extra='<base href="/">' if page == "404" else "",
                                  **{f"nav_{p}": ' aria-current="page"' if p == page else "" for p in PAGES}))
        with open(os.path.join(out, f"{page}.html"), "w", encoding="utf-8", newline="\n") as f:
            f.write(doc)
    for name in ASSETS:
        shutil.copy(os.path.join(SRC, name), os.path.join(out, "assets", name))
    if os.path.isdir(IMG):
        shutil.copytree(IMG, os.path.join(out, "img"), ignore=shutil.ignore_patterns("README*", ".*"))
    with open(os.path.join(out, "assets", "logo.svg"), "w", encoding="utf-8") as f:
        f.write(logo_svg(tile=True))
    with open(os.path.join(out, "favicon.svg"), "w", encoding="utf-8") as f:
        f.write(logo_svg(tile=True))
    data = {"generated": date.today().isoformat(), "progressUpdated": updated, "release": version or None,
            "downloads": dls, "plugins": plugins}
    with open(os.path.join(out, "plugins.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
    with open(os.path.join(out, "robots.txt"), "w", encoding="utf-8") as f:
        f.write(f"User-agent: *\nAllow: /\nSitemap: {SITE_URL}/sitemap.xml\n")
    with open(os.path.join(out, "sitemap.xml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')
        for page in PAGES[:-1]:
            f.write(f"  <url><loc>{SITE_URL}/{'' if page == 'index' else page + '.html'}</loc></url>\n")
        f.write("</urlset>\n")

    check_output(out)
    print(f"built {out}: {len(PAGES)} pages, {len(plugins)} plugins ({counts['works']} works, "
          f"{counts['partial']} partial, {counts['untested']} not tested live, {counts['core']} built in), "
          f"release: {version or ('assumed (--released)' if released_flag else 'none')}")
    if warnings:
        print(f"{len(warnings)} warning(s), see above", file=sys.stderr)


def credit_card(c):
    links = [f'<a href="https://github.com/{esc(c["github"])}">GitHub<span class="vh"> profile of {esc(c["name"])}</span></a>']
    if c["site"]:
        links.append(f'<a href="{esc(c["site"])}">{esc(c["site"].split("//", 1)[1])}</a>')
    pic = c.get("avatar")
    if pic and not os.path.isfile(os.path.join(IMG, pic)):
        warn(f"credits: {c['name']}'s avatar website/src/img/{pic} is missing, showing the initial")
        pic = None
    if pic:
        avatar = (f'<img class="avatar" src="img/{esc(pic)}" alt="" width="52" height="52" '
                  f'loading="lazy" decoding="async">')
    else:
        avatar = f'<span class="avatar" aria-hidden="true">{esc(c["name"][0])}</span>'
    return (f'<li class="person">{avatar}'
            f'<div><h3>{esc(c["name"])}</h3><p class="role">{esc(c["role"])}</p>'
            f'<p class="links">{"".join(links)}</p></div></li>')


def check_output(out):
    bad = []
    for root, _, files in os.walk(out):
        for fn in files:
            path = os.path.join(root, fn)
            if not fn.endswith((".html", ".css", ".js", ".json", ".svg", ".txt", ".xml")):
                continue   # pictures
            with open(path, encoding="utf-8", errors="replace") as f:
                text = f.read()
            low = text.lower()
            for word in FORBIDDEN:
                if word in low:
                    bad.append(f"{os.path.relpath(path, out)}: contains '{word}'")
            if "\u2014" in text:
                bad.append(f"{os.path.relpath(path, out)}: contains an em dash")
            if fn.endswith(".html"):
                for m in re.finditer(r'<(script|link|img|iframe|source|video|audio)\b[^>]*>', text):
                    tag = m.group(0)
                    if m.group(1) == "link" and re.search(r'rel=["\']canonical', tag):
                        continue
                    ext = re.search(r'(?:src|href)=["\'](?:https?:)?//([^/"\']+)', tag)
                    if ext:
                        bad.append(f"{os.path.relpath(path, out)}: loads from {ext.group(1)}")
    if bad:
        sys.exit("build check failed:\n  " + "\n  ".join(bad))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=os.path.join(HERE, "dist"))
    ap.add_argument("--offline", action="store_true", help="don't ask GitHub for the latest release")
    ap.add_argument("--release", metavar="TAG", help="use this release tag instead of the latest")
    ap.add_argument("--released", action="store_true",
                    help="with --offline: a public release exists (no 'not released yet' notice)")
    ap.add_argument("--strict", action="store_true", help="fail on any warning")
    a = ap.parse_args()
    build(os.path.abspath(a.out), a.offline, a.release, a.released)
    if a.strict and warnings:
        sys.exit(1)


if __name__ == "__main__":
    main()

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
# Release asset per OS (names as install/make_manifest.py writes them, see docs/install.md).
DOWNLOADS = [
    {"os": "windows", "label": "Windows", "asset": "CinderInstaller-windows-x86_64.exe",
     "kind": "Installer (.exe)", "req": "Windows 10 or 11, x64"},
    {"os": "macos", "label": "macOS", "asset": "CinderInstaller-macos-arm64.zip",
     "kind": "Cinder Installer.app (.zip)", "req": "Apple silicon (M1 or newer)"},
    {"os": "linux", "label": "Linux", "asset": "cinder-linux-x86_64.tar.gz",
     "kind": "Tarball (.tar.gz)", "req": "x86-64, Python 3.9+ with venv"},
]
CREDITS = [  # same people as kCredits in runtime/ui/native_page.cpp
    {"name": "Inimi", "role": "Creator", "github": "InimicalPart", "site": "https://inimi.dev"},
    {"name": "Ray", "role": "Contributor", "github": "1rb", "site": None},
    {"name": "Soul", "role": "Contributor", "github": "soulthread2597", "site": "https://soulthread.dev"},
    {"name": "Nathan", "role": "Contributor", "github": "narphaaa", "site": None},
]
# Nothing on the site may point at ways around Discord's access gate, or at placeholder hosts.
FORBIDDEN = ["phoenixpatcher", "vendicated.workers", "gate-only", "app-access", "app_access",
             "-gate ", "--gate", "access gate only", "cinder.example", "bypass"]
PAGES = ["index", "plugins", "install", "faq", "credits", "404"]

STATUS = {  # PROGRESS.md legend -> what the site shows
    "✅": ("works", "Works"),
    "⚠️": ("partial", "Partial"),
    "🧩": ("works", "Built in"),
    "🚧": ("partial", "In progress"),
    "⌛": ("partial", "Waiting"),
}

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
        cls, label = STATUS.get(row["status"], ("partial", "Untested"))
        if row["status"] and row["status"] not in STATUS:
            warn(f"{p['name']}: status {row['status']} in PROGRESS.md for a plugin that ships")
        if p["required"]:
            cls, label = "core", "Always on"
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


# ---- logo (same flame as installer/build.py draw_icon) -------------------------------------

def flame_path(cx, top, bottom, half):
    pts = []
    for i in range(41):
        t = i / 40
        y = top + (bottom - top) * t
        w = half * (1 - (1 - t) ** 2.2) * (1 - t ** 6 * 0.9) ** 0.5
        pts.append((cx + w, y))
    pts += [(2 * cx - x, y) for x, y in reversed(pts)]
    return "M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in pts) + " Z"


def logo_svg(tile=True):
    flames = [(flame_path(128, 36, 222, 78), "#f26b2a"), (flame_path(128, 100, 214, 44), "#ffbe5a"),
              (flame_path(128, 150, 208, 20), "#ffecb4")]
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="32" height="32">']
    if tile:
        parts.append('<rect x="8" y="8" width="240" height="240" rx="56" fill="#1e1f22"/>')
    parts += [f'<path fill="{c}" d="{d}"/>' for d, c in flames]
    parts.append("</svg>")
    return "".join(parts)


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


def plugin_card(p):
    authors = ", ".join(p["authors"])
    tags = "".join(f'<li>{esc(t)}</li>' for t in p["tags"])
    note = f'<p class="pnote">{esc(p["note"])}</p>' if p["note"] else ""
    return (f'<li class="plugin" data-status="{p["status"]}" data-tags="{esc("|".join(p["tags"]))}">'
            f'<div class="phead"><h3>{esc(p["name"])}</h3>'
            f'<span class="badge {p["status"]}">{esc(p["statusLabel"])}</span></div>'
            f'<p class="pdesc">{esc(p["description"])}</p>{note}'
            f'<div class="pfoot"><span class="pauth">{esc(authors)}</span>'
            f'{"<ul class=ptags>" + tags + "</ul>" if tags else ""}</div></li>')


def build(out, offline, tag):
    plugins, updated = collect_plugins()
    release = None if offline else fetch_release(tag)
    dls = downloads(release)
    version = (release or {}).get("tag_name", "")

    counts = {k: sum(1 for p in plugins if p["status"] == k) for k in ("works", "partial", "core")}
    all_tags = sorted({t for p in plugins for t in p["tags"]}, key=str.lower)
    all_authors = sorted({a for p in plugins for a in p["authors"]}, key=str.lower)

    dl_buttons = "".join(
        f'<a class="dl-alt" data-os="{d["os"]}" href="{esc(d["url"])}">'
        f'<span class="os">{esc(d["label"])}</span><span class="kind">{esc(d["kind"])}'
        f'{" · " + d["size"] if d["size"] else ""}</span><span class="req">{esc(d["req"])}</span></a>'
        for d in dls)
    values = {
        "repo_url": f"https://github.com/{REPO}",
        "releases_url": f"https://github.com/{REPO}/releases/latest",
        "issues_url": f"https://github.com/{REPO}/issues",
        "site_url": SITE_URL,
        "install_sh": esc(f"curl -fsSL {INSTALL_BASE}/install.sh | sh"),
        "install_ps1": esc(f"irm {INSTALL_BASE}/install.ps1 | iex"),
        "install_sh_flag": esc(f"curl -fsSL {INSTALL_BASE}/install.sh | sh -s --"),
        "install_ps1_flag": esc(f"& ([scriptblock]::Create((irm {INSTALL_BASE}/install.ps1)))"),
        "plugin_count": len(plugins),
        "works_count": counts["works"] + counts["core"],
        "partial_count": counts["partial"],
        "author_count": len([a for a in all_authors if a != "Cinder"]),
        "progress_updated": esc(updated),
        "version": esc(version or "latest"),
        "version_line": esc(f"Latest release: {version}") if version else "Get the latest release from GitHub",
        "downloads_json": esc(json.dumps({d["os"]: {"url": d["url"], "label": d["label"], "kind": d["kind"]} for d in dls})),
        "download_links": dl_buttons,
        "plugin_cards": "".join(plugin_card(p) for p in plugins),
        "tag_options": "".join(f'<option value="{esc(t)}">{esc(t)}</option>' for t in all_tags),
        "credit_cards": "".join(credit_card(c) for c in CREDITS),
        "plugin_authors": ", ".join(esc(a) for a in all_authors if a != "Cinder"),
        "logo_svg": logo_svg(tile=False),
        "year": date.today().year,
    }

    layout = read_src("layout.html")
    titles = {"index": "Cinder: plugins for Discord's new desktop app", "plugins": "Plugins · Cinder",
              "install": "Install · Cinder", "faq": "FAQ · Cinder", "credits": "Credits · Cinder",
              "404": "Not found · Cinder"}
    descs = {"index": "Cinder is a client mod for Discord's new desktop app: Vencord-style plugins, themes and settings, inside Discord.",
             "plugins": f"All {len(plugins)} plugins that come with Cinder, with what works and what is partial.",
             "install": "How to install, update and uninstall Cinder on Windows, macOS and Linux.",
             "faq": "Questions about Cinder: which Discord it works with, No Access, safety, unsigned downloads.",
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
    for name in ("style.css", "site.js", "plugins.js"):
        shutil.copy(os.path.join(SRC, name), os.path.join(out, "assets", name))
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
    print(f"built {out}: {len(PAGES)} pages, {len(plugins)} plugins "
          f"({values['works_count']} working, {counts['partial']} partial), release: {version or 'none'}")
    if warnings:
        print(f"{len(warnings)} warning(s), see above", file=sys.stderr)


def credit_card(c):
    links = [f'<a href="https://github.com/{esc(c["github"])}">github.com/{esc(c["github"])}</a>']
    if c["site"]:
        links.append(f'<a href="{esc(c["site"])}">{esc(c["site"].split("//", 1)[1])}</a>')
    initial = esc(c["name"][0])
    return (f'<li class="person"><span class="avatar" aria-hidden="true">{initial}</span>'
            f'<div><h3>{esc(c["name"])}</h3><p class="role">{esc(c["role"])}</p>'
            f'<p class="links">{" · ".join(links)}</p></div></li>')


def check_output(out):
    bad = []
    for root, _, files in os.walk(out):
        for fn in files:
            path = os.path.join(root, fn)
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
    ap.add_argument("--strict", action="store_true", help="fail on any warning")
    a = ap.parse_args()
    build(os.path.abspath(a.out), a.offline, a.release)
    if a.strict and warnings:
        sys.exit(1)


if __name__ == "__main__":
    main()

"""What a patch map means for people: what changed since another map, and which plugins that touches.

    python tools/mapimpact.py NEW.json [OLD.json]

compare(new, old) says which Discord functions (symbols) and values (fields) a map gained and lost.
plugins(names, platform) says which plugins need them: directly, because the plugin's own native code
names the symbol (runtime/plugins/<name>/*.cpp), or through a part of Cinder many plugins share, such
as menus or pop-ups (USES). It reads only the source tree, no Discord files.

A lost symbol isn't always a lost feature: some have a second way (message_menu_next or
message_menu_collect). So the wording is "may not work", and the last word is Cinder's own log.
"""
import argparse
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO, "patcher"))
import cinder_symbols  # noqa: E402
import mapapply  # noqa: E402
from buildinfo import map_finders  # noqa: E402
from mapapply import FINDERS  # noqa: E402
from progress_text import describe  # noqa: E402

GATES = "crash_reports_gate_branch_"      # _2 and up: a build has as many as it has
PLUGINS = os.path.join(REPO, "runtime", "plugins")

# The start of a cinder_symbols group's heading -> (the part of Cinder in plain words, what a plugin
# that uses it has in its source). A group that isn't here is named by its heading, with no plugins.
USES = {
    "REST and async": ("requests to Discord", r"\bRestAPI\b|\bhttp(?:Request|Response|Block):"),
    "Message context menu": ("items in the message menu", r"contextMenus:\s*\{[^}]*?\bmessage\b"),
    "Settings:": ("Cinder's place in Discord's settings", None),
    "Native pages": ("Cinder's settings pages", None),
    "Modals and redraws": ("pop-up windows", r"\bopenModal\b|\bopenModalLazy\b"),
    "Themes and toasts": ("short messages (toasts)", r"\bshowToast\b|\bToasts\b"),
    "Plugin element sites": ("plugins' own buttons in Discord", r"\bChatBarButton\b|\baddSlot(?:Provider|Renderer)\b"),
    "Navigation:": ("jumping to a channel or message", r"\bNavigationRouter\b|\btransitionTo\b"),
    "Plugin element clicks": ("clicks on messages", r"\bonMessageClick\b"),
    "Message hover bar": ("plugins' buttons over a message", r"\bmessagePopoverButton\b|\baddMessagePopoverButton\b"),
    "Above the message text": ("plugins' own parts above a message", r"\brenderMessageAccessory\b"),
    "Inline decorations": ("plugins' own parts next to names", r"\brender(?:Message|MemberList|DM)Decoration\w*\b"),
    "Name colours": ("role colours in names", None),
    "Notices": ("Cinder's notice bar", r"\bshowNotice\b"),
    "Composer:": ("the message box", None),
    "Navigation menus": ("items in the menus of users, channels and servers",
                         r"contextMenus:\s*\{[^}]*?\"?(?:user|channel|gdm|guild|expression|emoji|role)[-\w]*\"?\s*[(:]"),
}
THEMES = ("themes", None)          # its group holds the toasts too, which don't need the theme symbols


def _sources(folder):
    for root, dirs, files in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if d not in ("test", "tests"))
        for fn in sorted(files):
            try:
                with open(os.path.join(root, fn), encoding="utf-8", errors="replace") as f:
                    yield fn, f.read()
            except OSError:
                pass


def index(folder=PLUGINS):
    """{plugin: (string literals in its native code, its TypeScript)}, by the plugin's shown name."""
    out = {}
    for d in sorted(os.listdir(folder)) if os.path.isdir(folder) else ():
        literals, script, name = set(), "", None
        for fn, text in _sources(os.path.join(folder, d)):
            if fn.endswith((".cpp", ".h", ".mm")):
                literals |= set(re.findall(r'"([a-z][a-z0-9_]*)"', text))
            elif fn.endswith((".ts", ".tsx")):
                script += text + "\n"
                m = re.search(r'definePlugin\(\{\s*name:\s*"([^"]+)"', text)
                name = name or (m and m.group(1))
        if literals or script:
            out[name or d] = (literals, script)
    return out


def compare(new, old):
    """What `new` gained and lost against `old`: {"build", "lost", "gained", "fields_lost",
    "fields_gained"}, sorted names. Helpers that only check other patterns aren't counted, nor is a
    symbol whose finder is gone from this Cinder."""
    def names(m):
        return {n for n in m.get("symbols") or {} if cinder_symbols.is_declared(n)
                and not n.startswith(GATES)}
    a, b = names(new), names(old)
    fa, fb = set(new.get("fields") or {}), set(old.get("fields") or {})
    return {"build": old["discord"]["build"], "lost": sorted(b - a), "gained": sorted(a - b),
            "fields_lost": sorted(fb - fa), "fields_gained": sorted(fa - fb)}


def same(a, b):
    """Whether two maps say the same about Discord (status, checks, dates and signature aside). A Mac takes
    only a map from exactly its own finders, so there two maps from other finders are never the same."""
    keys = ("format", "discord", "cinder_min", "files", "edits", "symbols", "fields")
    if (a.get("discord") or {}).get("platform") == "osx" and map_finders(a) != map_finders(b):
        return False
    # which of the symbols it hasn't are really missed (not_in_this_build) follows from the rest: other words, same map
    gone = [set(m.get("missing") or ()) | mapapply.not_needed(m) for m in (a, b)]
    return gone[0] == gone[1] and all(a.get(k) == b.get(k) for k in keys)


def missing(m):
    """The map's optional symbols that weren't found and that Cinder misses there, without the helpers."""
    return sorted(n for n in m.get("missing") or () if cinder_symbols.is_declared(n) and not n.startswith(GATES))


def plugins(names, platform, plugin_index=None):
    """What losing these symbols and fields touches on the platform: {"plugins": {plugin: [names]}
    (its own native code names them), "parts": [{"part", "names", "plugins"}]} (shared by plugins)."""
    letter = FINDERS.get(platform)
    declared = set(cinder_symbols.declared(letter)) if letter else set()
    plugin_index = index() if plugin_index is None else plugin_index
    own, parts = {}, {}
    for n in names:
        if cinder_symbols.is_declared(n) and n not in declared:
            continue
        users = [p for p, (literals, _) in plugin_index.items() if n in literals]
        for p in users:
            own.setdefault(p, []).append(n)
        heading = cinder_symbols.group_of(n)
        if not users and heading and not heading.startswith("Native plugins"):
            part = THEMES if n.startswith("theme_") else next(
                (v for k, v in USES.items() if heading.startswith(k)), (heading.split(" (")[0], None))
            parts.setdefault(part, []).append(n)
    out = []
    for (what, uses), ns in parts.items():
        out.append({"part": what, "names": ns,
                    "plugins": [p for p, (_, script) in plugin_index.items() if uses and re.search(uses, script)]})
    return {"plugins": own, "parts": out}


def _some(names, limit=8):
    names = list(names)
    return ", ".join(names[:limit]) + (f" and {len(names) - limit} more" if len(names) > limit else "")


def lines(change, touched):
    """compare() and plugins() of its losses as a few plain sentences."""
    out = []
    lost = change["lost"] + change["fields_lost"]
    if not lost:
        out.append(f"Nothing lost since {change['build']}.")
    else:
        out.append(f"Lost since {change['build']}: " + "; ".join(
            n if describe(n) == n.replace("_", " ") else f"{n} ({describe(n)})" for n in lost) + ".")
    if change["gained"] or change["fields_gained"]:
        out.append(f"New since {change['build']}: {_some(change['gained'] + change['fields_gained'])}.")
    if touched["plugins"]:
        out.append(f"May not work: {', '.join(sorted(touched['plugins']))}.")
    for p in touched["parts"]:
        out.append(f"May not work in part: {p['part']}"
                   + (f" ({len(p['plugins'])} plugins: {_some(p['plugins'])})" if p["plugins"] else "") + ".")
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("new")
    ap.add_argument("old", nargs="?", help="without it: what isn't in NEW at all")
    a = ap.parse_args(argv)
    maps = []
    for path in filter(None, (a.new, a.old)):
        with open(path, encoding="utf-8") as f:
            maps.append(json.load(f))
    platform = maps[0]["discord"]["platform"]
    if a.old:
        change = compare(*maps)
        print("\n".join(lines(change, plugins(change["lost"] + change["fields_lost"], platform))))
    else:
        gone = missing(maps[0])
        print(f"Not found in this build: {', '.join(gone) or 'nothing'}")
        change = {"build": "-", "lost": [], "fields_lost": [], "gained": [], "fields_gained": []}
        print("\n".join(lines(change, plugins(gone, platform))[1:]))
    return 0


if __name__ == "__main__":
    sys.exit(main())

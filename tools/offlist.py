"""Sign the list that turns off what a new Discord version broke (docs/patch-maps.md, "The off list").

    python tools/offlist.py sign LIST.json [--in-use broken.json] [--out broken.json]
    python tools/offlist.py show LIST.json      the same words, asks for nothing, writes nothing

LIST.json is written by hand: {"entries": [{"platform": "windows", "build": "2.0.101321",
"plugins": ["PinDMs"], "features": [], "symbols": ["dm_sort_key"], "why": "Discord changed its list of chats",
"fixed_in": "0.56.0"}]}. It is always the whole list: what isn't in it comes back on. {"entries": []}
turns everything back on.

sign says in plain words what gets turned off, where and for whom, and what changes against the list in
use, then asks for the map key (tools/mapkey.py). Typing the key is the yes: there is no other way to
sign one, and no stored key is ever used. The signed list goes to --out (default: broken.json next to
LIST.json); `mappipeline.py publish` puts it on the map server.

Refused: Settings, Updater, NoTrack and what they need (the runtime refuses those too), names that don't
exist, and anything an entry doesn't have.

A plugin in the list takes its own hooks along, not those Cinder always puts in for several plugins. show
and sign say so, with the symbols to add.

The time goes into the list, and only a later one replaces it, so a clock that runs ahead would shut out
every list after it. sign compares the clock with the map server's. When the server can't be asked, it
compares with the list in use, and --time-is-right is needed when that is more than a day old.
"""
import argparse
import base64
import email.utils
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path[:0] = [HERE, os.path.join(REPO, "launcher"), os.path.join(REPO, "patcher")]
import brokenlist  # noqa: E402
import cinder_symbols  # noqa: E402
import ed25519  # noqa: E402
import mapapply  # noqa: E402
import mapimpact  # noqa: E402
import mapkey  # noqa: E402
from ownfolder import write_whole  # noqa: E402

# platform in an entry -> (in words, cinder_symbols' letter, mapimpact's name). Only where a launcher asks for the list.
SYSTEMS = {"windows": ("Windows", "w", "win")}
KEYS = {"platform", "build", "plugins", "features", "symbols", "why", "fixed_in"}
NEEDED = {"Settings", "Updater", "NoTrack"}
NEEDED_FEATURES = re.compile(r"(?:settings|http)\..*|slot\.settingsFooter|core|wait|fetch|rest|links|notice|notify|toast|updater|gateway\.(?:events|rewrite)")
# as cinder_broken_needed_symbol in runtime/core/broken.cpp, which has the last word
NEEDED_SYMBOLS = re.compile(r"ui_site_settings_footer|(?!ui_(?:site|node)_)(?:crash_reports_|gateway_|rest_|tokio_|rust_|settings_|ui_|shown_notice_).*"
                            r"|bytes_static_clone|message_notice_new|string_clone|scroll_handle_new|smolstr_new|toast_show|theme_current")
DAY = 24 * 3600


class Bad(Exception):
    """The list can't be signed: the reason is the message."""


def features():
    """{feature: what it is} from the runtime (js/cinder.js FEATURES)."""
    with open(os.path.join(REPO, "runtime", "js", "cinder.js"), encoding="utf-8") as f:
        text = f.read()
    part = text[text.index("const FEATURES = "):text.index("const STATES = ")]
    return dict(re.findall(r'^\s*\["([a-zA-Z.]+)", "[^"]*", "([^"]+)"\]', part, re.M))


def protects(index):
    """{plugin: what it protects} for the plugins that say so."""
    found = ((name, re.search(r'^\s*protects:\s*"([^"]+)"', script, re.M)) for name, (_, script) in index.items())
    return {name: m.group(1) for name, m in found if m}


def check(draft, index, known):
    """Raise Bad unless the draft is a list that can be signed."""
    def need(ok, why):
        if not ok:
            raise Bad(why)
    need(isinstance(draft, dict) and set(draft) == {"entries"} and isinstance(draft["entries"], list),
         'it must be {"entries": [...]} and nothing else')
    need(len(draft["entries"]) <= brokenlist.MAX_ENTRIES, f"more than {brokenlist.MAX_ENTRIES} entries")
    for i, e in enumerate(draft["entries"], 1):
        at = f"entry {i}"
        need(isinstance(e, dict), f"{at} isn't an object")
        need(not set(e) - KEYS, f"{at}: unknown {', '.join(sorted(set(e) - KEYS))}")
        need(e.get("platform") in SYSTEMS, f"{at}: platform must be one of {', '.join(SYSTEMS)}: nowhere else does Cinder ask for the list")
        need(isinstance(e.get("build"), str) and re.fullmatch(r"\d+\.\d+\.\d+", e["build"], re.A), f'{at}: build must be like "2.0.101321"')
        names = {k: e.get(k, []) for k in ("plugins", "features", "symbols")}
        for k, v in names.items():
            need(isinstance(v, list) and len(v) <= 100 and all(isinstance(n, str) for n in v), f"{at}: {k} must be a list of names, at most 100")
            need(len(set(v)) == len(v), f"{at}: a name twice in {k}")
        need(any(names.values()), f"{at} turns nothing off")
        letter = SYSTEMS[e["platform"]][1]
        for n in names["plugins"]:
            need(n not in NEEDED, f"{at}: {n} can't be turned off")
            need(n in index, f"{at}: there is no plugin {n}")
        for n in names["features"]:
            need(not NEEDED_FEATURES.fullmatch(n), f"{at}: {n} can't be turned off, Cinder needs it")
            need(n in known, f"{at}: there is no feature {n}")
        for n in names["symbols"]:
            need(not NEEDED_SYMBOLS.fullmatch(n), f"{at}: {n} can't be turned off, Cinder needs it")
            need(n in cinder_symbols.declared(letter), f"{at}: Cinder looks for no symbol {n} there")
        why = e.get("why")
        need(isinstance(why, str) and re.fullmatch(r"[ -~]{1,200}", why), f"{at}: why must say in at most 200 plain letters what happened")
        need("fixed_in" not in e or brokenlist.version(e["fixed_in"]), f'{at}: fixed_in must be like "0.56.0"')


def off_as_long(e, entries):
    """The symbols that entries turn off for the Discord of entry e, for at least as long as e counts."""
    def until(x):
        return brokenlist.version(x["fixed_in"]) if x.get("fixed_in") else (float("inf"),)
    return {s for x in entries if (x["platform"], x["build"]) == (e["platform"], e["build"]) and until(x) >= until(e) for s in x.get("symbols", [])}


def hooks_left(e, others, system):
    """What stays hooked for the plugins of entry e, with the symbols that would end it. others: the
    symbols that are off for as long (off_as_long)."""
    out = []
    for n, (own, shared) in sorted(mapimpact.hooks(set(e.get("plugins", [])), system).items()):
        still = [(what, [s for s in symbols if s not in others]) for what, symbols in shared]
        still = [(what, symbols) for what, symbols in still if symbols]
        if not shared:
            out.append(f"  no shared hook known for {n}, check by hand")
        if not still:
            continue
        out.append(f"  CAREFUL: {n}'s own hooks go out, but these stay in, so a crash in one of them goes on:" if own else
                   f"  CAREFUL: {n} has no hook of its own. Cinder's hooks it works through stay in, so a crash in one of them goes on:")
        for what, symbols in still:
            can = [s for s in symbols if not NEEDED_SYMBOLS.fullmatch(s)]
            out.append(f"    {what}: " + (f'add to "symbols": {", ".join(can)}' if can else "Cinder needs that one, only an update can help"))
    return out


def words(draft, index, known):
    """What the list does, for the person who signs it."""
    guard, out = protects(index), []
    for e in draft["entries"]:
        name, _, system = SYSTEMS[e["platform"]]
        out.append(f"On {name}, in Discord {e['build']} only:")
        for n in e.get("plugins", []):
            out.append(f"  off: the plugin {n}" + (f". CAREFUL: it protects {guard[n]}. People who use it lose that" if n in guard else ""))
        for n in e.get("features", []):
            out.append(f"  off: {known[n][0].lower()}{known[n][1:]} (plugins that only work through it are off)")
        out += hooks_left(e, off_as_long(e, draft["entries"]), system)
        if e.get("symbols"):
            out.append(f"  Cinder no longer uses these places in Discord: {', '.join(e['symbols'])}")
            touched = mapimpact.plugins(e["symbols"], system, index)
            for n in sorted(set(touched["plugins"]) - set(e.get("plugins", []))):
                out.append(f"    that may stop the plugin {n} too, which isn't in the list: people wouldn't be told")
            for part in touched["parts"]:
                out.append(f"    that may stop: {part['part']}" + (f" ({len(part['plugins'])} plugins)" if part["plugins"] else ""))
        out.append(f'  People read: "Off in this version of Discord: {e["why"]}"')
        out.append(f"  Until: Cinder {e['fixed_in']}, or a list without it" if e.get("fixed_in") else "  Until: a list without it is signed")
    return out or ["Nothing is off: everything comes back on."]


def changes(draft, old):
    """What is different from the list in use, by name."""
    def names(m):
        return {f"{n} (Discord {e.get('build')})" for e in m["entries"] if isinstance(e, dict)
                for k in ("plugins", "features", "symbols") for n in e.get(k) or ()}
    new, had = names(draft), names(old)
    return [f"Newly off: {', '.join(sorted(new - had)) or 'nothing'}.", f"Back on: {', '.join(sorted(had - new)) or 'nothing'}."]


def server_time():
    """The map server's clock in seconds since 1970, or None. It is asked for its index, as anybody asks."""
    base = mapapply.DEFAULT_MAP_BASE
    if not base:
        return None
    try:
        try:
            with mapapply.net.urlopen(urllib.request.Request(f"{base}/index.json", method="HEAD", headers={"User-Agent": "cinder-patch-map"}), timeout=10) as r:
                said = r.headers.get("Date")
        except urllib.error.HTTPError as e:
            said = e.headers.get("Date")
        return email.utils.parsedate_to_datetime(said).timestamp()
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def check_time(here, there, old, sure):
    """Raise Bad when this PC's clock can't be trusted for `made`. there: the server's time or None,
    old: the list in use or None, sure: --time-is-right."""
    def date(t):
        try:
            return time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(t))
        except (OSError, OverflowError, ValueError):
            return f"second {t}"
    if there is not None and abs(here - there) > DAY:
        raise Bad(f"this PC's clock says {date(here)}, the map server's {date(there)}. Set the clock right first")
    if sure:
        return
    if old and old["made"] - here > DAY:
        raise Bad(f"the list in use was made at {date(old['made'])}, and this PC's clock says {date(here)}. If the clock is right, "
                  "that list has a wrong time: --time-is-right signs one that counts as newer")
    if there is None and (not old or here - old["made"] > DAY):
        raise Bad(f"the map server can't be asked for the time, and this PC's clock says {date(here)}, "
                  + (f"more than a day after the list in use ({date(old['made'])})" if old else "with no list in use to compare")
                  + ". If that is the right time, add --time-is-right")


def signed(draft, seed, made, pubkey=None):
    m = {"format": 1, "kind": brokenlist.KIND, "made": made, "entries": draft["entries"]}
    m["signature"] = mapapply.SIG_PREFIX + base64.b64encode(ed25519.sign(seed, brokenlist.signing_bytes(m))).decode("ascii")
    text = json.dumps(m, indent=1) + "\n"
    brokenlist.parse(text.encode("ascii"), pubkey)      # exactly what a launcher will read
    return text


def main(argv=None, ask=None, pubkey=None, now=time.time, log=print, server=server_time):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    for cmd, what in (("sign", "say what it turns off, ask for the key, write the signed list"), ("show", "only say what it turns off")):
        p = sub.add_parser(cmd, help=what)
        p.add_argument("list", metavar="LIST.json")
        p.add_argument("--in-use", metavar="FILE", help="the signed list in use, to say what changes (default: the file sign writes to)")
        if cmd == "sign":
            p.add_argument("--out", metavar="FILE", help="default: broken.json next to LIST.json")
            p.add_argument("--time-is-right", action="store_true", help="you looked: this PC's date and time are right")
    a = ap.parse_args(argv)
    out = getattr(a, "out", None) or os.path.join(os.path.dirname(os.path.abspath(a.list)), brokenlist.NAME)
    try:
        if os.path.realpath(out) == os.path.realpath(a.list):
            raise Bad("the signed list would replace the list itself: call it something else")
        with open(a.list, encoding="utf-8") as f:
            draft = json.load(f)
        index, known = mapimpact.index(), features()
        check(draft, index, known)
        old, path = None, a.in_use or out
        if a.in_use or os.path.exists(path):
            with open(path, "rb") as f:
                old = brokenlist.parse(f.read(brokenlist.MAX_BYTES + 1), pubkey)
        for line in words(draft, index, known) + (changes(draft, old) if old else ["No list in use was given, so this doesn't say what changes."]):
            log(line)
        if a.cmd == "show":
            return 0
        check_time(int(now()), server(), old, a.time_is_right)
        log("\nThis reaches everybody with that Discord at Discord's next start. To sign it, give the key. Ctrl+C: nothing happens.")
        seed = (ask or mapkey.ask)()
        text = signed(draft, seed, max(int(now()), old["made"] + 1 if old else 0), pubkey)
        del seed
    except KeyboardInterrupt:
        log("\nNothing was signed.")
        return 1
    except (OSError, ValueError, Bad, brokenlist.ListError, mapkey.KeyStoreError) as e:
        print(f"Nothing was signed: {e}", file=sys.stderr)
        return 1
    write_whole(out, text)
    log(f"Signed: {out}\nNot published yet. To do that: python tools/mappipeline.py publish \"{os.path.dirname(out)}\" --help")
    return 0


if __name__ == "__main__":
    sys.exit(main())

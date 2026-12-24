"""Small, shareable support report. Never parse doctor text, logs or crash dumps.

Only the literals below and validated release identifiers may appear in output.
Plugin choices stay private. The report never opens settings.json.
"""
import json
import os
import platform
import re
import stat

import net

_CHECKS = (
    "Discord found", "Runtime found", "Launcher active", "Build ready", "Launcher config readable",
    "Prepared copy present", "Launcher", "Scanner", "Notifications", "Clipboard", "Dialogs", "Open links",
)
# js/cinder.js FEATURES (tests/test_support_report.py compares): the parts of Discord that Cinder can report by name.
_FEATURES = (
    "core", "settings.backup", "wait", "settings.open", "settings.pages", "settings.component", "fetch",
    "gateway.events", "gateway.rewrite", "gateway.send", "gateway.inject", "rest", "http.request",
    "http.response", "http.block", "http.url", "message.send", "message.cancel", "clipboard", "links",
    "navigate", "links.hook", "toast", "notice", "notify", "menu.message", "menu.user", "menu.channel",
    "menu.guild", "menu.role", "menu.expression", "menu.element", "modal", "commands", "composer.text",
    "composer.refuse", "composer.stickerToDraft", "slot.chatbar", "slot.message", "slot.serverList",
    "slot.account", "slot.settingsFooter", "message.click", "channel.click", "text.messageHeader",
    "text.authorName", "text.replyName", "text.memberRow", "text.dmRow", "text.channelRow", "text.typing",
    "color.user", "color.voice", "message.authorColor", "redraw", "spoilers.reveal", "image.inline",
    "image.paint", "image.decode", "files.pick", "speech", "theme", "assets", "loading.quotes", "keys",
    "voice.elapsed", "choices", "native.lists", "updater",
)
_ARCH = {"amd64": "x86_64", "x86_64": "x86_64", "arm64": "arm64", "aarch64": "arm64",
         "i386": "x86", "i686": "x86", "x86": "x86", "armv7l": "armv7"}
_VERSION = re.compile(r"[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,8}(?:\+[0-9a-f]{7,40}(?:-dirty)?)?")
_DISCORD = re.compile(r"(?:phoenix-)?([0-9]{1,3}\.[0-9]{1,3}\.(?:[0-9]{1,9}|[0-9]{14}\.[0-9]{1,6}))")
_LIMIT = 1024 * 1024


def read_record(root, filename, *, default=None):
    """Read only a bounded regular file. Missing or damaged state is not a diagnostic string."""
    if default is None:
        default = {}
    try:
        path = os.path.join(root, filename)
        info = os.lstat(path)
        if not stat.S_ISREG(info.st_mode) or info.st_size > _LIMIT:
            return default
        with open(path, "rb") as f:
            data = f.read(_LIMIT + 1)
        if len(data) <= _LIMIT:
            obj = json.loads(data.decode("utf-8-sig"))
            if isinstance(obj, dict):
                return obj
    except (OSError, ValueError, RecursionError):
        pass
    return default


def _discord(value):
    match = _DISCORD.fullmatch(value) if isinstance(value, str) else None
    return match[1] if match else "unknown"


def _parts(health):
    """What the last start found of Discord's parts, by the names above. Of the plugins (health.json names them, and
    whether they are on) only how many can't do all of their work here, on or not."""
    lines = []
    features, plugins = health.get("features"), health.get("plugins")
    if isinstance(features, dict):
        state = {n: f.get("state") for n, f in features.items() if isinstance(f, dict)}
        for word, what in (("yes", "working"), ("missing", "not in this version of Discord"), ("no", "not on this system yet")):
            found = [n for n, s in state.items() if s == word]
            named = ", ".join(n for n in _FEATURES if n in found) if word != "yes" else ""
            if found:
                lines.append(f"Runtime parts {what}: {len(found)}" + (f" ({named})" if named else ""))
    if isinstance(plugins, list):
        found = [p for p in plugins if isinstance(p, dict)]
        off = sum(isinstance(p.get("off"), str) and p["off"] != "" for p in found)
        part = sum(isinstance(p.get("lacks"), str) and p["lacks"] != "" for p in found)
        lines.append(f"Cinder's plugins here: {off} can do nothing, {part} work in part")
    return lines


def _update_failure(error):
    """Classify launcher errors locally. Never include a URL, exception or HTTP reason."""
    text = error if isinstance(error, str) else ""
    stage = "Update"
    for prefix, label in (("Cinder could not check for updates.\n", "Update check"),
                          ("could not read the release manifest: ", "Update check"),     # (an older Cinder)
                          ("download failed: ", "Update download")):
        if text.startswith(prefix):
            stage, text = label, text[len(prefix):]
            break
    if text.startswith("<urlopen error ") and text.endswith(">"):
        text = text[len("<urlopen error "):-1]
    result = stage + ": failed"
    if text == net.UNTRUSTED:
        return result + " (certificate not trusted)"
    http = re.match(r"HTTP(?: Error)? ([45][0-9]{2})(?=[: ]|$)", text)
    if http:
        return result + f" (HTTP {http[1]})"
    if re.fullmatch(r"(?:(?:\[Errno [0-9]+\]|\[WinError [0-9]+\]) )?"
                    r"(?:offline|network is unreachable|network is down|a socket operation was attempted to an unreachable network)",
                    text, re.IGNORECASE | re.ASCII):
        return result + " (offline)"
    return result


def render(root, system, *, checks, version=None, build=None, runtime_root=None):
    """No arbitrary keys or values from a caller, configuration or exception text."""
    system = system if system in ("Windows", "Linux", "macOS") else "unknown"
    arch = _ARCH.get(platform.machine().lower(), "unknown")
    if not isinstance(version, str) or not _VERSION.fullmatch(version):
        version = "unknown"
    lines = ["Cinder support report", f"System: {system} ({arch})", f"Cinder: {version}",
             f"Discord: {_discord(build)}"]
    for name in _CHECKS:
        if name in checks:
            value = checks[name]
            status = "pass" if value is True else "fail" if value is False else "unknown"
            lines.append(f"{name}: {status}")

    # PTB and Canary have a separate updater but share runtime data with Stable.
    runtime_root = root if runtime_root is None else runtime_root
    health = read_record(runtime_root, "health.json")
    entries = health.get("entries")
    if isinstance(entries, list):
        release = _discord(health.get("release"))   # Linux, where "build" is made from the program's hash
        lines.append("Last runtime build: " + (release if release != "unknown" else _discord(health.get("build"))))
        for kind in ("hook", "field", "symbol", "offsets"):
            group = [e for e in entries if isinstance(e, dict) and e.get("kind") == kind]
            good = sum(e.get("ok") is True for e in group)
            bad = [e for e in group if e.get("ok") is False]
            # A baseline-only check leaves offsets unverified on this build. The health
            # record does not say whether any enabled plugin needed them.
            unverified = 0
            if kind == "offsets":
                unverified = sum(isinstance(e.get("why"), str)
                                 and e["why"].startswith("struct offsets checked on ")
                                 and e["why"].endswith(" only") for e in bad)
            failed = len(bad) - unverified
            counts = [f"{good} passed", f"{failed} failed"] if good or failed else []
            if unverified:
                counts.append(f"{unverified} unverified")
            if counts:
                lines.append(f"Runtime {kind}: " + ", ".join(counts))

    lines += _parts(health)

    update = read_record(root, "update.json")
    if update.get("state") == "failed":
        lines.append(_update_failure(update.get("error")))
    last = update.get("last")
    if isinstance(last, dict):
        outcome = last.get("result")
        if outcome in ("ok", "rolled-back", "not-installed"):
            lines.append(f"Last install: {outcome}")

    return "\n".join(lines)

"""After a start of Discord with Cinder: one line per feature from its log, works or off and why.

    python3 startcheck.py LOG [--platform win|linux|osx]        (default: this machine's)

LOG is cindercore.log in Cinder's folder, or cinder.log on a Mac; or the folder (not on a Mac). Without a cindercore.log there,
vpcore.log is read: the log's name before Cinder 1.0.0, which an update leaves where it is.

"Discord starts" is not a test: a build whose map lacks something starts fine, with Cinder's pages empty. This
reads the last start in the log. It is one file for Python 3 alone, so it can be copied to a Mac or a VM.
Exit codes: 0 every feature is ready; 1 one is off, or the log has no word about it; 2 no start in the log, or one of a build too old for this check.

The log only shows that Cinder got its hooks in, not that it looks right. What to look at is said at the end.
"""
import argparse
import os
import re
import sys

# The first line of a start.
START = {"win": "start: Cinder ", "linux": "start: Cinder ", "osx": "cinder: crash reports "}
# Lines that a start of any build has once. Builds that write no "start: Cinder " can't be checked: they don't
# always say which hooks of a group didn't go in.
ONCE = {"win": ("vpcore: crash log on in ", "vpcore loaded: "), "linux": ("vpcore loaded: ",)}
BATCHES = ("gateway", "rest", "Cinder")       # Windows puts its hooks in in these groups, each with a line that says which didn't go in
PAGES_OFF = ("native pages off", "Cinder pages stay empty")
# core/rest.cpp and rest_mac.cpp: the log has "ready" once Discord has made its first request itself
REQUESTS = (("rest: ready",), ("RestAPI off", "REST off", "REST hooks off", "own requests off", "no tokio runtime"))
# core/inline_icons.cpp: a line of text is what they are drawn with, so it says it again when that hook is off
PICTURES = (("inline icons: paint_image found",), ("images are left blank",))
ENTRY = ("hook settings_page_title", "hook settings_category_header", "hook settings_page_visible")


def hooks(*names):
    return tuple(f"hook {n}" for n in names)


# {platform: {feature: (what must be there, what says it is off)}}, pieces of the runtime's own lines. A "hook ..."
# and a piece that ends with a space must be followed by MH_OK in their line. a|b: one of them.
# The features are those of mapneeds.py; test_mapneeds.py checks that, and that the runtime still writes these lines.
# "emojimenu", "voicerows", "wake", "parts", "pictures", "opens" and "layers" are only here: a map without them can still be signed,
# but a test should see that they're off.
LINES = {
    "win": {
        "hooks": (tuple(f"hooks: batch {b}: " for b in BATCHES), ("MH_Initialize failed", "no symbol map beside", "no data folder")),
        "plugincode": (("js: plugins started in ",), ("js: runtime failed to start", "js: cinder.js failed", "js: stores failed to load")),
        "gateway": (hooks("gateway_parse_a", "gateway_parse_b", "gateway_on_message", "gateway_ws_next", "ws_buffer_frame_a", "ws_buffer_frame_b"),
                    ("injection off", "outgoing rewrites off", "no instant delivery", "instant delivery off")),
        "modals": (("modal: ready",), ("modals off",)),
        "settings": (ENTRY + hooks("settings_page_changed"), ("no Cinder category",)),
        "pages": (("native page: ready", "hook settings_page_dispatch|hook settings_page_dispatch_closure"), PAGES_OFF + ("settings pages and plugin modals off",)),
        "plugins": (("native page: ready",), PAGES_OFF + ("settings pages and plugin modals off",) + ("no text fields", "text options read-only")),
        "version": (("native page: ready", " plugin element sites ("), ("site settings_footer", "native pages off", "plugin elements off")),
        "text": (hooks("text_paint", "wrapped_line_paint", "shaped_line_paint", "shaped_line_paint_runs", "rich_text_glyph_runs")
                 + ("inline icons: paint_svg found",), ("icons in text are left blank", "icons and images in text off")),
        "menu": (("hook message_menu_collect|hook message_menu_collect_direct|hook message_menu_next",), ("plugin menu items off", "menu patches off")),
        "toasts": (("toast: hook ",), ("toasts are logged only",)),
        "notices": (("notice: ready",), ("notices fall back to notifications",)),
        "requests": REQUESTS,
        "emojimenu": (("menus: emoji menu: ready",), ("no plugin items in the emoji menu",)),
        "voicerows": (("channel list: name label hook ",), ("plugin names on voice rows off", "plugin channel names off")),
        "pictures": (PICTURES[0], PICTURES[1] + ("icons and images in text off",)),
    },
    "linux": {
        "gateway": (hooks("gateway_utf8", "ws_buffer_frame_a", "ws_buffer_frame_b") + ("hooks: Discord's session is hooked before ",),
                    ("READY MISSED", "READY PARTIAL", "outgoing rewrites off", "injection off")),
        "settings": (ENTRY + hooks("settings_page_changed"), ("no Cinder category",)),
        "pages": (("native page: ready",) + hooks("settings_page_dispatch"), PAGES_OFF),
        "plugins": (("native page: ready",), PAGES_OFF + ("no text fields", "text options read-only")),
        "version": (("native page: ready", " plugin element sites ("), ("site settings_footer", "native pages off", "plugin elements off")),
        "text": (("inline icons: paint_line hook ",), ("icons in text are left blank",)),
        "modals": (("modal: ready",), ("modals off",)),
        "menu": (hooks("message_menu_entry_item", "message_menu_collect"), ("plugin menu items off", "menu patches off")),
        "toasts": (("toast: hook ",), ("toasts are logged only",)),
        "requests": REQUESTS,
        "pictures": PICTURES,
        "wake": (("ui task: ready",), ("what waits for a frame can come late",)),
        # what core/features.h says of every part, also of those that no line above is about
        "parts": (("features: every part that Cinder has for this platform is in",), ("features: not in this version of Discord: ",)),
        "opens": (("navigate: links open inside the client", "menus: profiles open inside the client", "menus: plugins' own menus: ready"),
                  ("links go to the OS", "profiles open in the browser", "openContextMenu off")),
        "layers": (("native page: ready",), ("zIndex ignored",)),
    },
    "osx": {
        "settings": (ENTRY + ("settings entry: pages ",), ("no Cinder category",)),
        "pages": (("native page: ready",) + hooks("settings_page_dispatch"), PAGES_OFF),
        "plugins": (("native page: ready",), PAGES_OFF + ("no text fields", "text options read-only")),
        "version": (("native page: ready",) + hooks("ui_site_settings_footer"),
                    ("no settings-footer slot", "out of call thunks for the settings footer", "native pages off", "plugin elements off")),
        "text": (("inline icons: ready",), ("icons in text are left blank", "inline decorations off")),
        "menu": (hooks("message_menu_item", "message_menu_collect"), ("plugin menu items off", "menu patches off")),
        "toasts": (("toast: ready",), ("toasts off",)),
        "notices": (("notice: ready",), ("notices fall back to notifications", "notices off")),
        "requests": REQUESTS,
    },
}
NAMES = {"hooks": "Cinder's hooks", "plugincode": "Plugins' code", "gateway": "Discord's live connection", "settings": "Cinder in Discord's settings", "pages": "Cinder's settings pages", "plugins": "Plugin list and its settings",
         "version": "Version line under the settings", "text": "Icons and colours in text", "menu": "Plugin entries in the message menu",
         "modals": "Cinder's windows (plugin settings)", "toasts": "Toasts", "notices": "Notice bar",
         "requests": "Cinder's own web requests", "emojimenu": "Plugin entries in the emoji menu",
         "voicerows": "Plugin names on voice channels", "wake": "Toasts and changes at once while Discord is idle",
         "parts": "Everything else that plugins use", "pictures": "Pictures in plugins' parts",
         "opens": "Links, profiles and menus that plugins open", "layers": "Plugin elements on top of others (zIndex)"}
# Hooks a feature can't do without that have no "hook ..." line of their own, or not for every build: only their group's
# line says that they didn't go in.
IN_GROUPS = {"win": {
    "toasts": ("theme_current",),
    "notices": ("shown_notice_get", "shown_notice_dismiss_click", "message_notice_new", "global_banner_new"),
    "modals": ("workspace_lookup",),
    "version": ("ui_site_settings_footer",),
    "menu": ("message_menu_item", "message_menu_entry_item"),
    "requests": ("rest_future_poll", "rest_future_drop", "rest_encode_body"),
    "emojimenu": ("menu_emoji_open", "menu_emoji_click"),
    "voicerows": ("channel_list_label",),
}}
STATUS = {"toast: hook ", "inline icons: paint_line hook ", "channel list: name label hook "}
LOOK = """The log can't show how it looks. Open these before you call this build tested:
  1. Discord's settings, then every Cinder page: is it filled, do the switches and dropdowns work?
  2. The bottom of the settings list: does Cinder's version stand there?
  3. A server with PlatformIndicators on: are there icons, not words, next to the names?
  4. "Server Info" in a server's menu (ServerInfo): are there the server's icon and people's pictures, in their colours?"""


def last_start(text, platform):
    """The lines of the last start, without their times; [] when there is none."""
    lines = [re.sub(r"^\d\d:\d\d:\d\d[.,]\d+ ", "", x) for x in text.splitlines()]
    starts = [i for i, x in enumerate(lines) if x.startswith(START[platform])]
    return lines[starts[-1]:] if starts else []


def too_old(text, platform):
    """Whether the last start in the log is one of a build that this check can't read."""
    lines = last_start(text, platform)
    known = bool(lines)
    lines = lines or [re.sub(r"^\d\d:\d\d:\d\d[.,]\d+ ", "", x) for x in text.splitlines()]
    # after a start that this check can read, a second one of these lines is from an older build that ran later
    return any(sum(x.startswith(once) for x in lines) > known for once in ONCE.get(platform, ()))


def there(piece, lines):
    """(whether the line this piece asks for is there, the line that says it went wrong or None)"""
    status = piece.startswith("hook ") or piece in STATUS
    for x in lines:
        if not (re.match(re.escape(piece) + r"(?: @ |: )", x) if piece.startswith("hook ") else piece in x):
            continue
        if not status or re.search(r"\bMH_OK\b", x):
            return True, None
        return False, x
    return False, None


def not_in(lines):
    """[(the line of a group of hooks, what it says didn't go in)]. Every hook has a name there; an address counts as wrong too."""
    found = [(x, re.findall(r"; (?:NOT in|off again with them): ([^;]*)", x)) for x in lines if x.startswith("hooks: batch ")]
    return [(x, " ".join(out)) for x, out in found if out]


def check(text, platform):
    """{feature: ("ready" | "off" | "no word", why)} of the last start, or None when there is no start in it that can be checked."""
    lines = last_start(text, platform)
    if not lines or too_old(text, platform):
        return None
    out, failed = {}, not_in(lines)
    for feature, (needed, off) in LINES[platform].items():
        said = next((x for x in lines if any(o in x for o in off)), None)
        if feature == "hooks" and failed:
            said = said or failed[0][0]
        for name in IN_GROUPS.get(platform, {}).get(feature, ()):
            said = said or next((x for x, gone in failed if re.search(rf"\b{name}\b", gone)), None)
        silent = []
        for piece in needed:
            ways = [there(way, lines) for way in piece.split("|")]
            # "hook X: MH_OK (queued)" was written before its group went in: the group's line has the last word
            late = [next((x for x, gone in failed if way.startswith("hook ") and re.search(rf"\b{way[5:]}\b", gone)), None) for way in piece.split("|")]
            if not any(ok and not gone for (ok, _), gone in zip(ways, late)):
                said = said or next((x for x in late if x), None) or next((x for _, x in ways if x), None)
                silent.append(piece.strip())
        out[feature] = ("off", said) if said else ("no word", f"the log doesn't say: {', '.join(silent)}") if silent else ("ready", "")
    return out


def log_path(path):
    """The log to read: path, or in a folder its cindercore.log. A cindercore.log that isn't there: vpcore.log beside it,
    when that one is."""
    if os.path.isdir(path):
        path = os.path.join(path, "cindercore.log")
    old = os.path.join(os.path.dirname(path), "vpcore.log")
    if os.path.basename(path) == "cindercore.log" and not os.path.lexists(path) and os.path.lexists(old):
        return old
    return path


def main(argv=None):
    p = argparse.ArgumentParser(description="Which features of Cinder came up at the last start, from its log (cindercore.log, or cinder.log on a Mac).")
    p.add_argument("log")
    p.add_argument("--platform", choices=sorted(LINES), default={"win32": "win", "darwin": "osx"}.get(sys.platform, "linux"))
    a = p.parse_args(argv)
    with open(log_path(a.log), encoding="utf-8", errors="replace") as f:
        text = f.read()
    found = check(text, a.platform)
    if found is None:
        print("The last start in this log is from a build of Cinder that is too old for this check: nothing was checked."
              if too_old(text, a.platform) else "There is no start of Cinder in this log.")
        return 2
    for feature, name in NAMES.items():
        state, why = found.get(feature, ("not checked on this system", ""))
        print(f"{name + ':':<38} {state}" + (f" ({why})" if why else ""))
    print("\n" + LOOK)
    return 0 if all(state == "ready" for state, _ in found.values()) else 1


if __name__ == "__main__":
    sys.exit(main())

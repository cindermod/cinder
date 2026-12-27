"""What `cinder --status` says about plugins that can't do all of their work on this Discord.

The runtime writes it to health.json at every start, once its hooks are in (runtime/core/health.h, core/features.h):
"plugins": [{"name", "on", "off" or "lacks"}] and "features": {id: {"state", "why"}}. Nothing here knows what Linux can do.
"""
import textwrap

LATER = ". It starts by itself once this works"   # js/cinder.js absentLine: said once, below
SAFE = "The last start with Cinder had plugins off. Start Discord normally, then this shows which plugins work."


def _plugins(health):
    found = health.get("plugins") if isinstance(health, dict) else None
    if not isinstance(found, list):
        return None
    return [p for p in found if isinstance(p, dict) and isinstance(p.get("name"), str)
            and any(isinstance(p.get(k), str) and p[k] for k in ("off", "lacks"))]


def _reason(plugin):
    """One line: what is missing, the words that start several lines only once."""
    if plugin.get("off"):
        return plugin["off"].removesuffix(LATER)
    said = {}
    for line in plugin["lacks"].splitlines():
        start, sep, what = line.partition(": ")
        said.setdefault(start if sep else "", []).append(what if sep else line)
    return "; ".join((f"{start}: " if start else "") + "; ".join(what) for start, what in said.items())


def _names(title, plugins):
    text = f"{title} ({len(plugins)}): " + ", ".join(sorted((p["name"] for p in plugins), key=str.lower))
    return textwrap.wrap(text, 100, subsequent_indent="  ", break_long_words=False)


def status_lines(health):
    """The lines for --status, the plugins that the user has on first; None when the runtime didn't say (an older one, or
    Cinder's hooks stayed out)."""
    plugins = _plugins(health)
    if plugins is None:
        return None
    if health.get("safe"):   # (the list is another one then: core/health.h)
        return [SAFE]
    lines = []
    off, part = [p for p in plugins if p.get("off")], [p for p in plugins if not p.get("off")]
    on_off, on_part = [p for p in off if p.get("on") is True], [p for p in part if p.get("on") is True]
    if on_off:
        lines.append("Switched on, but they can't do anything here. They start by themselves once Cinder can do it:")
        lines += [f"  {p['name']}: {_reason(p)}" for p in on_off]
    if on_part:
        lines.append("Switched on, and working in part:")
        lines += [f"  {p['name']}: {_reason(p)}" for p in on_part]
    rest_off, rest_part = [p for p in off if p.get("on") is not True], [p for p in part if p.get("on") is not True]
    if rest_off:
        lines += _names("Not switched on, and can't do anything here", rest_off)
    if rest_part:
        lines += _names("Not switched on, and would work in part", rest_part)
    if not plugins:
        lines.append("every plugin has all it needs")
    features = health.get("features")
    if isinstance(features, dict):   # "no" (nothing for it on this platform yet) is in the reasons above
        lost = [(name, f) for name, f in sorted(features.items()) if isinstance(f, dict) and f.get("state") == "missing"]
        if lost:
            lines.append("Parts that Cinder has for this system, but not for this version of Discord:")
            lines += [f"  {name}: {str(f.get('why', ''))[:160]}" for name, f in lost]
    return lines

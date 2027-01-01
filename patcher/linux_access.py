"""Discord's "No Access" page on Linux: the user's choice (`cinder --app-access on|off`) and what `cinder --status` says.

launcher.json has it under the key Windows uses, "app_access": on unless the user said no. The runtime reads it when Discord
starts and opens the page then, in memory (runtime/core/app_access.h). What came of it is in health.json.
"""
import json, os

KIND = "access"   # of the entry in health.json (runtime/core/vpcore.cpp app_access_open)
SAID = {True: "Cinder lets you in where Discord would show \"No Access\"",
        False: "Cinder leaves Discord's \"No Access\" page as it is"}


def chosen(root):
    """True or False; None when launcher.json, or what it says, can't be read: the runtime leaves the page alone then."""
    path = os.path.join(root, "launcher.json")
    try:
        with open(path, encoding="utf-8-sig") as f:
            cfg = json.load(f)
    except FileNotFoundError:
        return None if os.path.islink(path) else True
    except (OSError, ValueError, RecursionError):
        return None
    on = cfg.get("app_access", True) if isinstance(cfg, dict) else None
    return on if isinstance(on, bool) else None


def choose(root, on, lx):
    """`cinder --app-access on|off`. lx: linux.py."""
    import linux_update
    conf = lx.load_conf(root)
    if not conf.get("cli"):
        raise SystemExit("cinder: Cinder is not installed, so there is nothing to change.")
    paths = linux_update.U.Paths(root)
    cfg = linux_update.config(paths)
    if isinstance(cfg, linux_update.U.Damaged):
        cfg = {"updates": "notify"}   # (it may have said that, or "off": not automatic because it is lost; as launcher/cinder.py)
    cfg["app_access"] = on
    linux_update.U.write_json(paths.config, cfg)
    print(SAID[on] + ".")
    if conf.get("phoenix") and lx.discord_running(conf["phoenix"]):
        print("Discord is running: quit it and start it again for that.")
    return 0


def status_line(root):
    """For --status: the choice, and what the last start with Cinder came to."""
    on = chosen(root)
    if on is None:
        return "launcher.json can't be read, so Discord's \"No Access\" page stays. `cinder --app-access on` lets you in"
    if not on:
        return "stays as Discord shows it, as you chose (`cinder --app-access on` lets you in)"
    try:
        with open(os.path.join(root, "health.json"), encoding="utf-8") as f:
            health = json.load(f)
    except (OSError, ValueError, RecursionError):
        health = None
    entries = health.get("entries") if isinstance(health, dict) else None
    last = next((e for e in entries if isinstance(e, dict) and e.get("kind") == KIND), None) if isinstance(entries, list) else None
    if last is None:
        return "Cinder lets you in from the next start on (`cinder --app-access off` leaves Discord's page)"
    if last.get("ok"):
        return "open: Cinder lets you in (`cinder --app-access off` leaves Discord's page)"
    return f"Discord's page stays: {str(last.get('why', ''))[:160]}"

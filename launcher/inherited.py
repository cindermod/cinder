"""What Cinder doesn't take over from the program that started it (Windows).

An installed Discord sets two settings of its own in its environment, where its data is. Everything it starts inherits them, such as
a browser that is opened by a click on a link, and then an installer that is opened from there. Cinder's copy of Discord must not get
them: it would use the data folders of the installed Discord.
"""
import os

SETTINGS = "LIBDISCORD_DATA_DIR", "LIBDISCORD_ROAMING_DIR"      # Discord's own


def data_folders(local, roaming, folder="Discord"):
    """(data, roaming) of an installed Discord: folder is Discord, DiscordPTB or DiscordCanary."""
    return os.path.join(local, folder, "phoenix"), os.path.join(roaming, folder.lower(), "phoenix")


def same(a, b):
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def drop_settings(env, local, roaming, folders):
    """Takes both out of env when they name the data folders of an installed Discord (one of folders), and says whether it did.
    Settings that name any other folder are somebody's own, and stay."""
    now = [env.get(k) or "" for k in SETTINGS]
    for folder in folders:
        if any(now) and all(not v or same(v, w) for v, w in zip(now, data_folders(local, roaming, folder), strict=True)):
            for k in SETTINGS:
                env.pop(k, None)
            return True
    return False

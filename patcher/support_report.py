"""Small, shareable support report. Never parse doctor text, logs or crash dumps.

Only the literals below and validated release identifiers may appear in output.
Settings describe configured toggles, not whether a hook actually ran.
"""
import json
import os
import platform
import re
import stat

_CHECKS = (
    "Discord found", "Runtime found", "Launcher active", "Build ready", "Launcher config readable",
    "Prepared copy present", "Launcher", "Scanner", "Notifications", "Clipboard", "Dialogs", "Open links",
)
_ARCH = {"amd64": "x86_64", "x86_64": "x86_64", "arm64": "arm64", "aarch64": "arm64",
         "i386": "x86", "i686": "x86", "x86": "x86", "armv7l": "armv7"}
# Reviewed built-ins only. A custom plugin name may itself contain private information.
_PLUGINS = """
AccountPanelServerProfile AddAttachments AlwaysExpandRoles AlwaysTrust AnonymiseFileNames
AutoDNDWhilePlaying BetterFormatting BetterGifPicker BetterRoleContext BetterSearch BetterSessions
BetterUploadButton BiggerStreamPreview BlurNSFW CallTimer CharacterCounter ClearURLs ClientTheme
CopyEmojiMarkdown CopyFileContents CopyUserURLs CustomCommands CustomIdle CustomRPC Dearrow
DisableCallIdle DontRoundMyTimestamps Experiments ExpressionManager FakeNitro FakeProfileThemes
FavoriteEmojiFirst ForceOwnerCrown FriendInvites FullSearchContext GameActivityToggle GifPaste
GifProviderSwitcher GreetStickerPicker HideMedia iLoveSpam IgnoreActivities ImageLink
ImplicitRelationships JumpToTop KeepCurrentChannel LoadingQuotes MemberCount MessageClickActions
MessageLatency MessageLinkEmbeds MessageLogger MutualGroupDMs NewGuildSettings NoBlockedMessages NoF1
NoMaskedUrlPaste NoPendingCount NoProfileThemes NoReplyMention NoServerEmojis NoSystemBadge NoTrack
NoTypingAnimation NotificationVolume OnePingPerDM OpenInApp OverrideForumDefaults PauseInvitesForever
PermissionsViewer petpet PictureInPicture PinDMs PlatformIndicators PreviewMessage QuickMention
QuickReply ReadAllNotificationsButton RelationshipNotifier ReplaceGoogleSearch ReplyTimestamp
ReverseImageSearch ReviewDB RoleColorEverywhere SendTimestamps ServerInfo ServerListIndicators Settings
ShikiCodeblocks ShowAllMessageButtons ShowConnections ShowHiddenChannels ShowHiddenThings ShowMeYourName
ShowTimeoutDuration SilentMessageToggle SilentTyping SpotifyControls SpotifyCrack SpotifyShareCommands
TextReplace Translate TypingIndicator TypingTweaks Unindent UnsuppressEmbeds Updater UserMessagesPronouns
UserVoiceShow ValidReply ValidUser VcNarrator ViewIcons ViewRaw VoiceDownload VoiceMessages VolumeBooster
WhoReacted XSOverlay
""".split()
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
        lines.append("Last runtime build: " + _discord(health.get("build")))
        for kind in ("hook", "field", "symbol", "offsets"):
            results = [e.get("ok") for e in entries if isinstance(e, dict) and e.get("kind") == kind]
            good = sum(x is True for x in results)
            bad = sum(x is False for x in results)
            if good or bad:
                lines.append(f"Runtime {kind}: {good} passed, {bad} failed")

    update = read_record(root, "update.json")
    if update.get("state") == "failed":
        lines.append("Update: failed")
    last = update.get("last")
    if isinstance(last, dict):
        outcome = last.get("result")
        if outcome in ("ok", "rolled-back", "not-installed"):
            lines.append(f"Last install: {outcome}")

    plugins = read_record(runtime_root, "settings.json").get("plugins")
    if isinstance(plugins, dict):
        for state, label in ((True, "enabled"), (False, "disabled")):
            names = [name for name in _PLUGINS if isinstance(plugins.get(name), dict)
                     and plugins[name].get("enabled") is state]
            if names:
                lines.append(f"Plugins configured {label}: " + ", ".join(names))
    return "\n".join(lines)

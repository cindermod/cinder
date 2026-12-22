// Calls, sounds and counts: the six plugins that only choose a value (docs/host-contract.md, "Choices"), from their
// normal files, against the places in Discord's React Native client that read it. Those are written anew after
// Discord 359.0, as deep as Cinder looks.
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { React, jsxRuntime, mount } from "./phone_react.mjs";
import { check, done, ok } from "./harness.mjs";

const { jsx, jsxs } = jsxRuntime;
const memo = type => ({ $$typeof: Symbol.for("react.memo"), type, compare: null });
const lazy = make => [make, [], "lazy"];
const PANEL = "modules/voice_panel/native/", TABS = "modules/main_tabs_v2/native/", VOICE = "modules/user_settings/voice/";
const P = { badge: "lib/pushnotification/PushNotification.tsx", idle: "modules/voice_calls/CallIdleManager.tsx", sounds: "modules/sound_playback/SoundUtils.tsx",
    rtc: "stores/RTCConnectionStore.tsx", context: `${PANEL}VoicePanelStateContext.tsx`, title: `${PANEL}shared/VoicePanelTitleButton.tsx`, dock: `${PANEL}dock/VoicePanelDockStatusViews.tsx`,
    iconButton: "design/components/Button/native/IconButton.native.tsx", requests: `${TABS}shared_components/MessageRequestsButton.tsx`, friends: `${TABS}friends/screens/FriendsScreen.tsx`,
    slider: "components_native/common/VolumeSlider.tsx", media: "stores/MediaEngineStore.tsx", proto: "modules/user_settings/UserSettingsProtoStore.tsx",
    pending: `${VOICE}AudioSettingsPending.tsx`, console: "modules/game_console/GameConsoleActionCreators.tsx", profile: "modules/user_profile/native/UserProfileVoiceSettings.tsx" };
const HOOKS = ["appBadge", "callIdle", "callTimer", "friendBadge", "soundVolume", "volume"].map(h => `hook.${h}`);

function makePlaces() {
    const x = { icon: [], idle: [], sounds: [], sent: [], saved: new Map(), local: {}, account: {}, duration: 65_000, channel: "7", panel: "7", count: 3, dot: true, subLabel: "3 incoming, 1 outgoing" };
    const sound = (name, volume, how) => { const s = { name, volume, how }; x.sounds.push(s); return s; };
    x.files = {
        [P.badge]: lazy(() => ({ default: { setApplicationIconBadgeNumber(n) { x.icon.push(n); } } })),
        [P.idle]: lazy(() => {
            class Timeout { start(ms, f) { this.f = f; x.idle.push(ms); } stop() { this.f = null; x.idle.push("stop"); } }
            class CallIdleManager { idleTimeout = new Timeout(); alone() { this.idleTimeout.start(180000, () => x.idle.push("left")); } }
            return { default: new CallIdleManager() };
        }),
        [P.sounds]: lazy(() => ({
            createSound: (file, name, volume = 1) => sound(name, volume, "made"),
            createSoundForPack: (name, pack, volume = 1) => sound(name, volume, "made"),
            playSound: (name, volume = 1) => sound(name, volume, "played"),
        })),
        [P.rtc]: () => ({ default: { getDuration: () => x.duration, getChannelId: () => x.channel } }),
        [P.context]: () => ({ default: x.context = React.createContext({}) }),
        [P.title]: lazy(() => ({ default: memo(function VoicePanelTitleButton() { return jsx("Title", { accessibilityLabel: "Lounge" }); }) })),
        [P.dock]: lazy(() => ({ DockChannelTitle: ({ name }) => jsxs("View", { style: "titleRow", children: [jsx("Icon", {}), jsx("Name", { children: name })] }) })),
        [P.iconButton]: () => ({ IconButton: props => jsx("IconButton", props) }),
        [P.requests]: lazy(r => ({ default: ({ alternateVariant }) => {
            const press = () => x.sent.push("opened"), label = "Message requests";
            if (!alternateVariant) return jsx("IconActionButton", { icon: "i", buttonText: x.count ? String(x.count) : undefined, badge: x.dot, accessibilityLabel: label, onPress: press });
            return jsxs("View", { children: [x.count ? jsx("Button", { icon: "i", text: String(x.count), accessibilityLabel: label, onPress: press }) : jsx(r(P.iconButton).IconButton, { icon: "i", accessibilityLabel: label, onPress: press }), x.dot && jsx("ButtonBadge", { badgePosition: "top" })] });
        } })),
        [P.friends]: lazy(() => {
            const List = ({ actions, defaultNoResultsFound }) => jsxs("View", { children: x.noFriends ? defaultNoResultsFound : actions.map((a, i) => jsx("Row", { label: a.label, subLabel: a.subLabel, onPress: a.onPress }, i)) });
            return { default: () => jsx("View", { children: jsx(List, {
                actions: [{ label: "Friend Requests", subLabel: x.subLabel, onPress: () => x.sent.push("friends") }, { label: "Add", onPress() { } }],
                defaultNoResultsFound: jsxs("View", { children: [jsx("Row", { label: "Friend Requests", subLabel: x.subLabel }), jsx("Text2", { children: "No friends" })] }) }) }) };
        }),
        [P.slider]: () => ({ default: function VolumeSlider({ value, maxVolume = 200, onValueChange }) { return jsx("Slider", { value, max: maxVolume, set: onValueChange }); } }),
        [P.media]: () => ({ default: { getLocalVolume: (id, c) => x.local[`${c}:${id}`] ?? 100, isLocalMute: () => !!x.muted } }),
        [P.proto]: () => ({ default: { get settings() { return { audioContextSettings: x.account }; } } }),
        [P.pending]: lazy(() => ({ updatePendingSettings: (c, id, s) => { x.saved.set(`${c}:${id}`, s); }, getPendingAudioSettings: (c, id) => x.saved.get(`${c}:${id}`) })),
        [P.console]: lazy(() => ({ remoteAudioSettingsUpdate: (...a) => { x.sent.push(a); } })),
        [P.profile]: lazy(r => {
            const set = (c, id) => v => { x.local[`${c}:${id}`] = v; r(P.pending).updatePendingSettings(c, id, { volume: v }); };
            function UserVoiceSettings({ user }) {
                React.useState(0);
                return jsxs("View", { children: [jsx("Row", { label: "Mute", maxValue: undefined }),
                    x.rows ? jsx("TableSliderRow", { label: "User", value: 100, maxValue: 200, onChange: set("default", user) }) : jsx(r(P.slider).default, { value: 100, onValueChange: set("default", user) }, "set-volume"),
                    jsx("Group", { children: jsx("TableSliderRow", { label: "Stream", value: 100, maxValue: 200, onChange: set("stream", user) }) }),
                    jsx("TableSliderRow", { label: "Other", value: 1, maxValue: 10 })] });
            }
            return { default: function UserProfileVoiceSettings({ user }) { return jsx(UserVoiceSettings, { user }); } };
        }),
    };
    return x;
}
const start = async (plugins, options = {}) => {
    const x = makePlaces();
    Object.assign(x, options.place);
    const p = await startPhone({ plugins, system: others(), settings: options.settings, discord: { ...makeDiscord().files, ...x.files, ...options.files } });
    if (!options.later) for (const path of Object.values(P)) p.discord.r(path);
    p.next = async () => { p.tick(60); await p.settle(); };
    p.set = async (plugin, option, value) => {
        globalThis.__link.native.settingSet(plugin, option, JSON.stringify(value));
        p.host.from(0, "settings.component", "changed", JSON.stringify([plugin, option]));
        await p.next();
    };
    p.draw = (path, name = "default", props = {}) => mount(jsx(p.discord.r(path)[name], props));
    await p.settle();
    return { x, p };
};
const bad = p => [p.failed, p.reports.filter(r => r !== "running" && r !== "messages"), p.log.filter(l => l.startsWith("error"))];

{   // ---- without a plugin everything is Discord's ----
    const { x, p } = await start([]);
    check("every place is found", HOOKS.map(p.state), HOOKS.map(() => "yes"));
    p.discord.r(P.badge).default.setApplicationIconBadgeNumber(4);
    p.discord.r(P.idle).default.alone();
    p.discord.r(P.sounds).playSound("message1", 0.4);
    check("badge, idle call, sound", [x.icon, x.idle, x.sounds.map(s => s.volume)], [[4], [180000], [0.4]]);
    check("no time in the panel", [p.draw(P.title).all("Text").length, p.draw(P.dock, "DockChannelTitle", { name: "n" }).all("Text").length], [0, 0]);
    check("requests", [p.draw(P.requests).all("IconActionButton")[0].props.buttonText, p.draw(P.friends).all("Row")[0].props.subLabel], ["3", x.subLabel]);
    check("sliders end at 200", [p.draw(P.profile, "default", { user: "5" })].map(r => [r.all("Slider")[0].props.max, ...r.all("TableSliderRow").map(s => s.props.maxValue)])[0], [200, 200, 10]);
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- NoSystemBadge ----
    const { x, p } = await start(["noSystemBadge"]);
    check("a number that is already there goes", x.icon, [0]);
    p.discord.r(P.badge).default.setApplicationIconBadgeNumber(4);
    check("none", x.icon, [0, 0]);
    p.setPlugin("NoSystemBadge", false);
    await p.next();
    check("switched off: the count of now", x.icon, [0, 0, 4]);
    p.discord.r(P.badge).default.setApplicationIconBadgeNumber(5);
    check("and the next ones", x.icon.at(-1), 5);
}
{   // ---- DisableCallIdle ----
    const { x, p } = await start(["disableCallIdle"]);
    const manager = p.discord.r(P.idle).default;
    manager.alone();
    check("the timer doesn't start", x.idle, ["stop"]);
    p.setPlugin("DisableCallIdle", false);
    await p.next();
    manager.alone();
    check("switched off", x.idle, ["stop", 180000]);
    p.setPlugin("DisableCallIdle", true);
    await p.next();
    check("switched on while it runs: it stops", [x.idle.at(-1), manager.idleTimeout.f], ["stop", null]);
}
{   // ---- CallTimer ----
    const { x, p } = await start(["callTimer"]);
    p.discord.r(P.context).default.value = { channelId: "7" };
    const root = p.draw(P.title), text = r => r.all("Text").map(t => t.children.join(""));
    check("behind the title, which stays", [root.all("Title").length, text(root)], [1, ["01:05"]]);
    check("VoiceOver reads it as a time", [root.all("Text")[0].props.accessibilityRole, root.all("Text")[0].props.accessibilityLabel], ["timer", "1m 5s"]);
    x.duration = 66_000;
    p.discord.fire(1000);
    check("a second later", text(root), ["01:06"]);
    check("in the small bar, inside its row", p.draw(P.dock, "DockChannelTitle", { name: "n" }).all("View")[0].children.map(c => c.type), ["Icon", "Name", "Text"]);
    const at = ms => { x.duration = ms; p.discord.fire(1000); return text(root)[0]; };
    check("as on desktop", [5_000, 3_600_000, 86_400_000 + 7_384_000, 2_674_842_000].map(at), ["00:05", "01:00:00", "1d 02:03:04", "30d 23:00:42"]);
    await p.set("CallTimer", "format", "human");
    check("in words", [5_000, 3_600_000, 86_400_000 + 7_384_000, 2_674_842_000].map(at), ["5s", "1h 0m 0s", "1d 2h 3m 4s", "30d 23h 0m 42s"]);
    check("not connected yet", at(0), undefined);
    x.channel = "8";
    check("the panel of a channel this device isn't in", at(5_000), undefined);
    x.channel = "7"; at(5_000);
    p.setPlugin("CallTimer", false);
    await p.next();
    p.discord.fire(1000);
    check("switched off", text(root), []);
    root.unmount();
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- NoPendingCount ----
    const { x, p } = await start(["noPendingCount"]);
    let button = p.draw(P.requests).all("IconActionButton")[0].props;
    check("no number and no dot", [button.buttonText, button.badge, button.accessibilityLabel], [undefined, false, "Message requests"]);
    button.onPress();
    const other = p.draw(P.requests, "default", { alternateVariant: true });
    check("the other look: the button for no requests", [other.all("Button").length, other.all("ButtonBadge").length, other.all("IconButton")[0].props.accessibilityLabel, "text" in other.all("IconButton")[0].props], [0, 0, "Message requests", false]);
    other.all("IconButton")[0].props.onPress();
    let row = p.draw(P.friends).all("Row");
    check("friend requests: the row without its line", row.map(r => [r.props.label, r.props.subLabel]), [["Friend Requests", undefined], ["Add", undefined]]);
    row[0].props.onPress();
    check("all of them still open", x.sent, ["opened", "opened", "friends"]);
    x.noFriends = true;
    check("without friends too", [p.draw(P.friends).all("Row")[0].props, p.draw(P.friends).all("Text2").length], [{ label: "Friend Requests", subLabel: undefined }, 1]);
    x.subLabel = undefined;
    check("and without requests", p.draw(P.friends).all("Text2").length, 1);
    x.subLabel = "3 incoming, 1 outgoing";
    x.count = 0; x.dot = false; x.noFriends = false;
    check("nothing waiting: as Discord draws it", p.draw(P.requests, "default", { alternateVariant: true }).all("IconButton").length, 1);
    x.count = 3;
    await p.set("NoPendingCount", "hideFriendRequestsCount", false);
    check("each option for itself", [p.draw(P.friends).all("Row")[0].props.subLabel, p.draw(P.requests).all("IconActionButton")[0].props.buttonText], [x.subLabel, undefined]);
    await p.set("NoPendingCount", "hideMessageRequestsCount", false);
    check("both off", p.draw(P.requests).all("IconActionButton")[0].props.buttonText, "3");
}
{   // ---- NotificationVolume ----
    const { x, p } = await start(["notificationVolume"], { settings: { NotificationVolume: { notificationVolume: 50 } } });
    const s = p.discord.r(P.sounds), last = () => x.sounds.at(-1).volume;
    const played = name => (s.playSound(name, 0.4), last());
    check("half", ["message1", "bit_message1", "halloween_call_ringing", "user_join", "mute"].map(played), [0.2, 0.2, 0.2, 0.2, 0.2]);
    check("without a volume it was full", (s.playSound("mute"), last()), 0.5);
    check("soundboard, music, warnings and what Discord adds later stay", ["soundboard_sound", "stage_waiting", "vibing_wumpus", "emergency_alert", "amber_message", "message1_alarm", undefined].map(played), [0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4]);
    check("other arguments go through", (s.createSound("vibing_wumpus", "vibing_wumpus", 0), last()), 0);
    const ringing = s.createSoundForPack("call_calling", "CLASSIC"), old = s.createSoundForPack("call_calling", "RETRO", 0.8);
    check("a sound that is made once", [ringing.volume, old.volume], [0.5, 0.4]);
    await p.set("NotificationVolume", "notificationVolume", 0);
    check("0 is silent, also for one made before", [played("message1"), old.volume], [0, 0]);
    p.setPlugin("NotificationVolume", false);
    await p.next();
    check("switched off", [played("message1"), old.volume], [0.4, 0.8]);
}
{   // ---- VolumeBooster ----
    const { x, p } = await start(["volumeBooster"], { settings: { VolumeBooster: { multiplier: 2.5 } } });
    const draw = () => p.draw(P.profile, "default", { user: "5" });
    const root = draw();
    check("both sliders, and no other", [root.all("Slider")[0].props.max, ...root.all("TableSliderRow").map(s => s.props.maxValue)], [500, 500, 10]);
    x.rows = true;
    check("Discord's newer rows", draw().all("TableSliderRow").map(s => s.props.maxValue), [500, 500, 10]);
    root.all("Slider")[0].props.set(450);
    check("this device plays it, the account gets 200", [x.local["default:5"], x.saved.get("default:5")], [450, { volume: 200 }]);
    root.all("TableSliderRow")[0].props.onChange(150);
    check("up to 200 as it is", x.saved.get("stream:5"), { volume: 150 });
    p.discord.r(P.console).remoteAudioSettingsUpdate("s", "5", "default", { volume: 450, muted: false });
    check("a console gets 200 too", x.sent, [["s", "5", "default", { volume: 200, muted: false }]]);
    // The answer comes back from the account: Discord asks if a change of its own is still on the way.
    const waits = (c, id) => !!p.discord.r(P.pending).getPendingAudioSettings(c, id);
    x.saved.clear();
    x.account = { user: { 5: { volume: 200, muted: false } }, stream: { 5: { volume: 150, muted: false } } };
    check("the louder volume of this device stays", waits("default", "5"), true);
    check("others come from the account", [waits("stream", "5"), waits("default", "6")], [false, false]);
    x.account = { user: { 5: { volume: 80, muted: false } } };
    check("changed on another device: that counts", waits("default", "5"), false);
    x.account = { user: { 5: { volume: 200, muted: true } } };
    check("muted on another device: that counts", waits("default", "5"), false);
    p.setPlugin("VolumeBooster", false);
    await p.next();
    x.account = { user: { 5: { volume: 200, muted: false } } };
    check("switched off", [draw().all("TableSliderRow")[0].props.maxValue, waits("default", "5")], [200, false]);
    p.discord.r(P.pending).updatePendingSettings("default", "5", { volume: 450 });
    check("the account still never gets more", x.saved.get("default:5"), { volume: 200 });
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- the settings say it ----
    const { p } = await start(["volumeBooster", "notificationVolume"]);
    const text = name => p.C.plugins.find(q => q.name === name).settings.def;
    ok("a warning for the ears", /damage your hearing/.test(text("VolumeBooster").multiplier.description));
    ok("0 is silent", /0 is silent/.test(text("NotificationVolume").notificationVolume.description));
}
{   // ---- another Discord: it says so, and nothing is half done ----
    const broken = { [P.badge]: lazy(() => ({ default: {} })), [P.idle]: lazy(() => ({ default: { idleTimeout: {} } })), [P.sounds]: lazy(() => ({ playSound() { } })),
        [P.title]: lazy(() => ({ default: {} })), [P.requests]: lazy(() => ({})), [P.pending]: lazy(() => ({ updatePendingSettings() { } })) };
    const all = ["noSystemBadge", "disableCallIdle", "callTimer", "noPendingCount", "notificationVolume", "volumeBooster"];
    const { p } = await start(all, { files: broken });
    check("one place of two is enough for the timer and the counts", HOOKS.map(p.state), ["missing", "missing", "yes", "yes", "missing", "missing"]);
    check("the slider ends where the account ends", p.draw(P.profile, "default", { user: "5" }).all("Slider")[0].props.max, 200);
    const q = (await start(["volumeBooster"], { files: { [P.console]: lazy(() => ({})) } })).p;
    check("the same without the console's place", [q.state("hook.volume"), q.draw(P.profile, "default", { user: "5" }).all("Slider")[0].props.max], ["missing", 200]);
    const { p: moved } = await start(["volumeBooster"], { later: true });
    moved.discord.r(P.pending);
    check("and where that place never shows up", moved.draw(P.profile, "default", { user: "5" }).all("Slider")[0].props.max, 200);
    const { p: r } = await start(["noPendingCount", "volumeBooster"], { files: { [P.requests]: lazy(() => ({ default: () => jsx("Else", { children: "kept" }) })), [P.friends]: lazy(() => ({ default: () => "kept" })), [P.profile]: lazy(() => ({ default: () => null })) } });
    check("other trees are drawn as they are", [r.draw(P.requests).text(), r.draw(P.friends).text(), r.draw(P.profile).text(), bad(r)[1]], ["kept", "kept", "", []]);
}
done();

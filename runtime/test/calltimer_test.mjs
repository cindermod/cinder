// Node test: CallTimer's "In voice for ..." line in a user's menu, and VoiceStateStore's connectedAt
// behind it: Discord's connected_at where it is sent, else the join or move this client saw.
// Run: node runtime/test/calltimer_test.mjs (needs npm ci in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let clock = 1_800_000_000_000;
Date.now = () => clock;
const C = bootCinder({
    now: () => clock, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const [{ default: Plugin, formatDuration }, { VoiceStateStore }] = await bundle(["plugins/callTimer", "@webpack/common"], { imports: BOOT_IMPORTS });
C.sync();

// Vencord's formatDuration, by its own examples and at each border.
const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;
const times = [0, 42 * S, 5 * M + 7 * S, H, 23 * H + 42 * S, 30 * D + 23 * H + 42 * S];
check("stopwatch", times.map(t => formatDuration(t)), ["00:00", "00:42", "05:07", "01:00:00", "23:00:42", "30d 23:00:42"]);
check("human", times.map(t => formatDuration(t, true)), ["0s", "42s", "5m 7s", "1h 0m 0s", "23h 0m 42s", "30d 23h 0m 42s"]);

const state = (user, channel, o = {}) => ({ user_id: user, channel_id: channel, session_id: `s${user}`, ...o });
const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const guild = (id, voice_states) => ({ id, name: id, owner_id: "9", roles: [], channels: [{ id: `${id}1`, type: 2, name: "v" }, { id: `${id}2`, type: 2, name: "w" }], voice_states });
const line = id => JSON.parse(C.navMenu("user-context", id, "10")).filter(i => i.id === "vc-call-timer").map(i => [i.label, i.disabled])[0];
event("READY", { user: { id: "1", username: "me" }, guilds: [guild("10", [state("2", "101"), state("3", "101", { connected_at: clock / 1000 - 90 })])] });

check("not in voice: no line", line("7"), undefined);
check("there before Discord started, time unknown: no line", line("2"), undefined);
check("there before, and Discord says since when", line("3"), ["In voice for 01:30", true]);

event("VOICE_STATE_UPDATE", state("4", "101", { guild_id: "10" }));
clock += 65 * S;
check("joined while Discord ran", line("4"), ["In voice for 01:05", true]);
event("VOICE_STATE_UPDATE", state("4", "101", { guild_id: "10", self_mute: true }));
event("VOICE_STATE_UPDATE", state("2", "101", { guild_id: "10", self_mute: true }));
clock += 5 * S;
check("muting changes nothing", [line("4"), line("2")], [["In voice for 01:10", true], undefined]);
event("GUILD_CREATE", guild("10", [state("2", "101"), state("3", "101"), state("4", "101")]));
check("the server sent again: still known", line("4"), ["In voice for 01:10", true]);
event("VOICE_STATE_UPDATE", state("4", "102", { guild_id: "10" }));
clock += 3 * S;
check("moved: from the move on", [line("4"), VoiceStateStore.getVoiceStateForUser("4").channelId], [["In voice for 00:03", true], "102"]);
event("PASSIVE_UPDATE_V2", { guild_id: "10", updated_voice_states: [state("5", "101"), state("4", "102")] });
check("a batch doesn't say when somebody joined", [line("5"), line("4")], [undefined, ["In voice for 00:03", true]]);
event("VOICE_STATE_UPDATE", state("4", null, { guild_id: "10" }));
check("left: no line", line("4"), undefined);

Plugin.settings.store.format = "human";
check("the format setting", line("3")[0], "In voice for 2m 43s");
Plugin.settings.store.showInHoverCard = false;
check("setting off: no line", line("3"), undefined);
done();

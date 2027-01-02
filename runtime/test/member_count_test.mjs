// MemberCount above the member list (the slot "memberlist-above"), as Vencord's, and in the menu on a message where Cinder
// has no such place. No Discord and no requests.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000, place = true;
const states = new Map(), slots = new Map(), prefs = new Map(), asked = [], off = new Set();
const C = bootCinder({
    optionState: (name, json) => states.set(name, JSON.parse(json)), now: () => now, pluginEnabled: name => !off.has(name),
    settingGet: (p, k) => k === "welcomeSeen" ? "true" : prefs.get(p + "." + k),
    settingSet: (p, k, v) => prefs.set(p + "." + k, v),
    uiSet: (name, json) => { if (json) slots.set(name, json); else slots.delete(name); },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64", states: { "slot.memberList": place ? "yes" : "no" } }),
    fetch: (...a) => { asked.push(a); return true; }, rest: (...a) => { asked.push(a); return true; },
});
const [{ default: plugin }] = await bundle(["plugins/memberCount/index.tsx"], { imports: BOOT_IMPORTS });
C.sync();

const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const settle = async () => { for (let i = 0; i < 4; i++) { now += 1100; C.tick(); await Promise.resolve(); } };
flux("READY", {
    user: { id: "1", username: "me" }, session_id: "s1", private_channels: [{ id: "70", type: 1, recipient_ids: ["2"] }],
    guilds: [{ id: "10", owner_id: "9", member_count: 1234, roles: [{ id: "10", permissions: String((1n << 10n) | (1n << 20n)) }],
        channels: [{ id: "100", type: 0 }, { id: "101", type: 2 }, { id: "102", type: 0, permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: "1024" }] }], voice_states: [] }],
});
C.paneChannel("100");
flux("GUILD_MEMBER_LIST_UPDATE", { guild_id: "10", id: "everyone", ops: [], online_count: 12, member_count: 1234, groups: [{ id: "online", count: 12 }, { id: "offline", count: 1222 }] });
await settle();

// The numbers it draws, in order.
const shows = () => (slots.get("memberlist-above") ?? "").match(/"(?:\d[\d,]*|\?)"/g)?.map(s => s.slice(1, -1)) ?? [];
const keys = () => JSON.parse(C.describe()).find(p => p.name === "MemberCount").options.map(o => o.key).filter(k => !states.get("MemberCount").hidden.includes(k));
check("its settings", keys(), ["memberList", "voiceActivity"]);
check("online and all members", shows(), ["12", "1,234"]);
flux("VOICE_STATE_UPDATE", { guild_id: "10", channel_id: "101", user_id: "5", session_id: "v" });
await settle();
check("and who is in a voice channel", shows(), ["12", "1,234", "1"]);
plugin.settings.store.voiceActivity = false;
await settle();
check("unless that is off", shows(), ["12", "1,234"]);
const menu = () => { const c = []; plugin.contextMenus.message(c, { message: { channel_id: "100" } }); return c.map(x => x.props.label); };
check("then not in the message menu as well", menu(), []);
C.paneChannel("70");
await settle();
check("nothing above the people in a direct message", slots.get("memberlist-above") ?? null, null);
C.paneChannel("100");
await settle();
ok("back with the server", shows().length === 2);
// Seen on Linux: back from a channel that not everyone sees, Discord sends no new list.
C.paneChannel("102");
flux("GUILD_MEMBER_LIST_UPDATE", { guild_id: "10", id: "834", ops: [], online_count: 3, member_count: 1234, groups: [{ id: "online", count: 3 }] });
await settle();
check("a channel that not everyone sees: its own list", shows(), ["3", "1,234"]);
C.paneChannel("100");
await settle();
check("back in the other one: that one's number again", shows(), ["12", "1,234"]);
plugin.settings.store.memberList = false;
await settle();
check("the setting takes it away", slots.get("memberlist-above") ?? null, null);
plugin.settings.store.memberList = true;
await settle();
off.add("MemberCount"); C.sync(); await settle();
check("so does turning the plugin off", slots.get("memberlist-above") ?? null, null);

place = false; C.hostChanged(); off.clear(); C.sync(); await settle();
check("where there is no such place, the menu's setting is there instead", keys(), ["showInMenu", "voiceActivity"]);
check("the counts are in the menu there", [slots.get("memberlist-above") ?? null, menu()], [null, ["12 online · 1,234 members"]]);
done();

// Node test: UserVoiceShow's icon in the member list, through the real cinder.js and stores.
// Run: node runtime/test/uservoiceshow_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const stored = new Map();
let now = 1000, draws = 0, icons = true, on = true;
const C = bootCinder({
    now: () => now, pluginEnabled: name => on && name === "UserVoiceShow", decorationsChanged: () => { draws++; return true; },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    iconMarker: (path, _svg, _color, _size, tip) => icons ? `[${path} ${tip}]` : "",
});
const { default: Plugin } = await bundle("plugins/userVoiceShow", { imports: BOOT_IMPORTS });
C.sync();
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));
const wait = () => { now += 400; C.tick(); const n = draws; draws = 0; return n; };

flux("READY", {
    user: { id: "1", username: "me" }, users: ["2", "3", "4"].map(id => ({ id, username: "u" + id })),
    guilds: [{ id: "10", name: "Home", owner_id: "9", roles: [{ id: "10", permissions: String((1n << 10n) | (1n << 20n)) }], channels: [
        { id: "20", type: 2, name: "Lounge" }, { id: "21", type: 2, name: "Locked", permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(1n << 20n) }] },
        { id: "22", type: 2, name: "Secret", permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(1n << 10n) }] }] }],
    merged_members: [[{ user_id: "1", roles: [] }, { user_id: "2", roles: [] }]], relationships: [],
});
wait();
const row = id => C.memberDecoration("10", id, "0");
const voice = (user_id, channel_id, more = {}) => flux("VOICE_STATE_UPDATE", { guild_id: "10", channel_id, user_id, session_id: "s" + user_id, ...more });

check("not in a call: nothing", row("2"), "");
voice("2", "20");
check("in a call: an icon, and where when it is hovered", row("2"), "[icons/VoiceNormal.svg In Voice Chat: Lounge (Home)]");
check("the rows are drawn again", wait(), 1);
voice("3", "20", { self_mute: true });
voice("4", "20", { self_deaf: true });
check("many changes, one drawing", wait(), 1);
check("muted and deafened", ["3", "4"].map(id => row(id).slice(0, 27)), ["[icons/MicrophoneSlash.svg ", "[icons/HeadphonesSlash.svg "]);
voice("2", "21");
ok("a channel one can't join: a lock", row("2").startsWith("[icons/VoiceLock.svg "), row("2"));
voice("2", "22");
check("a channel one can't see: nothing", row("2"), "");
voice("2", "20");
flux("CHANNEL_CREATE", { id: "30", type: 1, recipient_ids: ["2"], recipients: [{ id: "2", username: "u2" }] });
flux("CHANNEL_CREATE", { id: "31", type: 3, recipient_ids: ["2", "3"], recipients: [{ id: "2", username: "u2" }, { id: "3", username: "u3" }] });
ok("a DM's row: the icon of its person", C.dmDecoration("30", "2").startsWith("[icons/VoiceNormal.svg "), C.dmDecoration("30", "2"));
check("a group DM's row: nobody's icon", [C.dmDecoration("31", "2"), C.dmDecoration("31", "")], ["", ""]);
wait();
icons = false;
check("no icons in text: two words, not the whole sentence", row("2"), "in voice");
icons = true;
voice("2", null);
check("left the call: gone", row("2"), "");
voice("2", "20");
wait();
Plugin.settings.store.showInMemberList = false;
check("switched off: gone at once", [row("2"), wait()], ["", 1]);
voice("2", "21");
check("and it doesn't draw for nothing", wait(), 0);
Plugin.settings.store.showInMemberList = true;
wait();
on = false;
C.sync();
check("the plugin off: gone, drawn once more", [row("2"), draws], ["", 1]);
done();

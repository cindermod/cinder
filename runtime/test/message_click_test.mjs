// Node test: MessageClickActions through the real cinder.js. A click on a message (from Phoenix's
// message row, ui/click_actions.cpp) comes in as __cinder.messageClick; the answer says which of
// Phoenix's own commands to run and which channel the message is in, so that the native side starts
// them in that channel's pane. Run: node runtime/test/message_click_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), rest = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => name === "MessageClickActions", log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url) => { rest.push(`${method} ${url}`); return true; },
});
const { default: Plugin } = await bundle("plugins/messageClickActions/index.ts");
C.sync();

// Me ("1"). c1 can be sent in, c1ro can't. dm: a DM with "2".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" }, relationships: [],
    guilds: [{ id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11]) }],
        channels: [{ id: "c1", type: 0 }, { id: "c1ro", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([11]) }] }] }],
    merged_members: [[{ user_id: "1", roles: [] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["2"] }],
} }));
const message = (channel_id, id, author, extra = {}) => ({ id, channel_id, guild_id: channel_id === "dm" ? undefined : "g1", type: 0, content: "x", flags: 0, author: { id: author, username: `u${author}` }, ...extra });
const click = (m, clicks = 2, keys = {}) => { const r = C.messageClick(JSON.stringify(m), String(clicks), JSON.stringify(keys)); return r && JSON.parse(r); };
const reply = (id, channel, mention = true) => ({ cmds: [{ cmd: "reply", id, mention }], prevented: true, channel });
const edit = (id, channel) => ({ cmds: [{ cmd: "edit", id }], prevented: true, channel });

check("double-click on someone's message: a reply, in the message's channel", click(message("c1", "11", "2")), reply("11", "c1"));
check("with Shift: a reply without a mention", click(message("c1", "11", "2"), 2, { shift: true }), reply("11", "c1", false));
check("double-click on your own message: an edit", click(message("c1", "12", "1")), edit("12", "c1"));
check("in a DM: the same", [click(message("dm", "13", "2")), click(message("dm", "14", "1"))], [reply("13", "dm"), edit("14", "dm")]);
check("a single click does nothing", click(message("c1", "11", "2"), 1), "");
check("nor does one where you can't send, on a deleted message, or on one that takes no reply",
    [message("c1ro", "15", "2"), message("c1", "11", "2", { deleted: true }), message("c1", "16", "2", { type: 3 }), message("c1", "17", "2", { flags: 64 })].map(m => click(m)), ["", "", "", ""]);
check("nor on a message whose author is not known", click({ id: "18" }), "");

Plugin.settings.store.requireModifier = true;
check("'only when shift/ctrl is held': a plain double-click does nothing, Ctrl or Shift + one replies",
    [click(message("c1", "11", "2")), click(message("c1", "11", "2"), 2, { ctrl: true }), click(message("c1", "11", "2"), 2, { shift: true })],
    ["", reply("11", "c1"), reply("11", "c1")]);
Plugin.settings.store.requireModifier = false;
Plugin.settings.store.enableDoubleClickToReply = false;
Plugin.settings.store.enableDoubleClickToEdit = false;
check("each of the two can be turned off", [click(message("c1", "11", "2")), click(message("c1", "12", "1"))], ["", ""]);

check("Backspace + click deletes your own message, through Discord's API", [click(message("c1", "12", "1"), 1, { backspace: true }), rest], [{ cmds: [], prevented: true, channel: "c1" }, ["DELETE /channels/c1/messages/12"]]);
done();

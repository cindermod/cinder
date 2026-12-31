// Node test: QuickMention's message menu item through the real cinder.js and stores. "Quick Mention"
// puts "<@author> " in the message box (or copies it where the box can't be written), and is left
// out where Vencord hides its button: a server channel you can't send in.
// Run: node runtime/test/quickmention_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const appended = [], copied = [], toasts = [];
let canAppend = true;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    appendDraftText: t => canAppend && appended.push(t) > 0,
    copy: t => { copied.push(t); return true; },
    toast: t => { toasts.push(t); return true; },
});
await bundle("plugins/quickMention/index.tsx");
C.sync();

// Me ("1"). g1: @everyone can view and send in c1, not send in c1ro. g2: a role that can send in
// c2ro despite the channel's deny. dm: a DM with "8".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [
        { id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11]) }],
            channels: [{ id: "c1", type: 0 }, { id: "c1ro", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([11]) }] }] },
        { id: "g2", owner_id: "9", roles: [{ id: "g2", permissions: P([10, 11]) }, { id: "talk", permissions: "0" }],
            channels: [{ id: "c2ro", type: 0, permission_overwrites: [{ id: "g2", type: 0, allow: "0", deny: P([11]) }, { id: "talk", type: 0, allow: P([11]), deny: "0" }] }] },
    ],
    merged_members: [[{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["talk"] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
} }));

const menu = (channel_id, author, m = {}) =>
    (JSON.parse(C.messageMenu("QuickMention", JSON.stringify({ id: "50", channel_id, author: author && { id: author }, content: "hi", ...m })) ?? "null")?.add ?? [])
        .filter(i => i.label === "Quick Mention");
const labels = (...a) => menu(...a).map(i => i.label);

check("someone's message in a server channel", labels("c1", "8"), ["Quick Mention"]);
check("own message too (as Vencord)", labels("c1", "1"), ["Quick Mention"]);
check("server channel you can't send in: left out", labels("c1ro", "8"), []);
check("send allowed by a role overwrite: shown", labels("c2ro", "8"), ["Quick Mention"]);
check("DM", labels("dm", "8"), ["Quick Mention"]);
check("unknown channel: no destination", labels("c404", "8"), []);
check("no author: left out", labels("c1", null), []);
check("icon", menu("c1", "8")[0]?.icon, "At");

C.paneChannel("c1");
const old = menu("c1", "9")[0];
const fresh = menu("c1", "8")[0];
C.menuAction("QuickMention", old.id);
check("an earlier menu stays inactive", appended.length, 0);
C.menuAction("QuickMention", fresh.id);
check("click puts the mention and a space in the message box", appended, ["<@8> "]);
const prior = menu("c1", "8")[0];
C.paneChannel("dm");
C.menuAction("QuickMention", prior.id);
canAppend = null;
C.menuAction("QuickMention", menu("dm", "42")[0].id);
check("a stale destination leaves both the draft and clipboard alone", [appended.length, copied.length], [1, 0]);
canAppend = false;
C.menuAction("QuickMention", menu("dm", "42")[0].id);
check("no message box to write: copied, with a toast", [appended.length, copied, toasts.length], [1, ["<@42> "], 1]);

const past = menu("dm", "42")[0];
canAppend = true;
C.flux("READY", JSON.stringify({ d: {
    user: { id: "2", username: "other" },
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
} }));
C.paneChannel("dm");
C.menuAction("QuickMention", past.id);
check("old login, same channel: no mention", [appended.length, copied.length], [1, 1]);
C.menuAction("QuickMention", menu("dm", "9")[0].id);
check("a new menu works", appended.at(-1), "<@9> ");
done();

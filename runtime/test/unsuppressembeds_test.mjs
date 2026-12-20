// Node test: UnsuppressEmbeds' message menu item through the real cinder.js and stores: shown where
// Vencord shows it (next to Discord's Delete Message: your own messages, or Manage Messages in a
// server; not your own without Embed Links). Run: node runtime/test/unsuppressembeds_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
await bundle("plugins/unsuppressEmbeds/index.tsx");
C.sync();

// Me ("1"). g1: @everyone can view, send and embed in c1, not embed in c1n. g2: a role with Manage
// Messages (c2). dm: a DM with "8".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [
        { id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11, 14]) }],
            channels: [{ id: "c1", type: 0 }, { id: "c1n", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([14]) }] }] },
        { id: "g2", owner_id: "9", roles: [{ id: "g2", permissions: P([10, 11, 14]) }, { id: "mod", permissions: P([13]) }],
            channels: [{ id: "c2", type: 0 }] },
    ],
    merged_members: [[{ user_id: "1", roles: [] }], [{ user_id: "1", roles: ["mod"] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
} }));

const item = (channel_id, author, m = {}) => {
    const r = C.messageMenu("UnsuppressEmbeds", JSON.stringify({ id: "50", channel_id, author: { id: author }, content: "x", embeds: [{ type: "link" }], flags: 0, ...m }));
    return JSON.parse(r ?? "null")?.add?.map(i => i.label) ?? [];
};
check("own message, server", item("c1", "1"), ["Suppress Embeds"]);
check("own message, suppressed", item("c1", "1", { embeds: [], flags: 4 }), ["Unsuppress Embeds"]);
check("own message, no Embed Links", item("c1n", "1"), []);
check("someone else's, no Manage Messages", item("c1", "8"), []);
check("someone else's, Manage Messages", item("c2", "8"), ["Suppress Embeds"]);
check("own message, DM", item("dm", "1"), ["Suppress Embeds"]);
check("someone else's, DM", item("dm", "8"), []);
check("no embeds, not suppressed", item("c1", "1", { embeds: [] }), []);
check("unknown channel: shown as before", item("c404", "8"), ["Suppress Embeds"]);

done();

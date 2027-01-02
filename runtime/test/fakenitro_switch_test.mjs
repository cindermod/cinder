// Node test: FakeNitro switched on and off while Discord runs. It steps aside for what the real
// account can do, whenever it was switched on.
// Run: node runtime/test/fakenitro_switch_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

async function session(on) {
    let enabled = on;
    const C = bootCinder({ now: () => 1000, pluginEnabled: n => n !== "FakeNitro" || enabled });
    await bundle("plugins/fakeNitro", { imports: BOOT_IMPORTS });
    C.sync();
    // As in Discord: the plugin's rewrite first, then the stores and the flux handlers. Returns the
    // tier Phoenix is told.
    const event = (t, d) => {
        const frame = JSON.stringify({ op: 0, t, d });
        const text = C.intercept(t, frame) || frame;
        C.flux(t, text);
        const user = JSON.parse(text).d;
        return (t === "READY" ? user.user : user).premium_type;
    };
    return {
        switch(to) { enabled = to; C.sync(); },
        login: (id, premium_type) => event("READY", {
            user: { id, username: "u" + id, premium_type },
            guilds: [{ id: "g", roles: [{ id: "g", permissions: String(1n << 18n) }], channels: [{ id: "c", type: 0 }], emojis: [{ id: "102", name: "dance", animated: true }] }],
            merged_members: [[{ user_id: id, roles: [] }]],
        }),
        update: (id, premium_type) => event("USER_UPDATE", { id, username: "u" + id, premium_type }),
        // The user as Phoenix gets it.
        user(t, user) {
            const frame = JSON.stringify({ op: 0, t, d: t === "READY" ? { user, guilds: [], merged_members: [] } : user });
            const d = JSON.parse(C.intercept(t, frame) || frame).d;
            return t === "READY" ? d.user : d;
        },
        // Whether the emoji goes out as it is.
        real() {
            const content = "<a:dance:102>";
            const r = C.http("req:POST /channels/:id/messages", "/channels/c/messages", 0, JSON.stringify({ content }));
            return !r || JSON.parse(r).content === content;
        },
    };
}

let s = await session(false);
s.login("1", 2);
s.switch(true);
check("Nitro, switched on while Discord runs: the emoji is real", s.real(), true);
s = await session(false);
s.login("1", 3);
s.switch(true);
check("Nitro Basic too", s.real(), true);
s = await session(false);
s.login("1", 0);
s.switch(true);
check("no Nitro, switched on while Discord runs: a link", s.real(), false);

s = await session(true);
check("on from the start, no Nitro: Phoenix is told Nitro, the emoji is a link", [s.login("1", 0), s.real()], [2, false]);
s.switch(false);
s.switch(true);
check("... off and on: what Phoenix was told isn't taken for the account's own", s.real(), false);
check("... Nitro bought", [s.update("1", 2), s.real()], [2, true]);
check("... and gone", [s.update("1", 0), s.real()], [2, false]);
s.switch(false);
s.switch(true);
check("... off and on again", s.real(), false);
s.switch(false);
s.update("1", 2);
s.switch(true);
check("bought while the plugin was off", s.real(), true);
s.switch(false);
s.login("2", 0);
s.switch(true);
check("another account while it was off", s.real(), false);

// The picker's locks go by the account's perks.
const perks = (s, t, premium_type, bits) => s.user(t, { id: "1", username: "u1", premium_type, perks: { active_perks_bitmask: bits, config_by_perk: {} } }).perks;
s = await session(true);
check("no perks: only the picker's three", perks(s, "READY", 0, []), { active_perks_bitmask: [14], config_by_perk: {} });
check("... others stay, none is added", perks(s, "READY", 3, [17, 0, 129]).active_perks_bitmask, [31, 0, 129]);
check("... after an update of the account too", perks(s, "USER_UPDATE", 0, []).active_perks_bitmask, [14]);
check("... also one without the tier", perks(s, "USER_UPDATE", undefined, [16]).active_perks_bitmask, [30]);
check("no perks sent: none made up", s.user("READY", { id: "1", username: "u1", premium_type: 0 }).perks, undefined);
check("Nitro: as Discord sent them", perks(s, "READY", 2, [1]).active_perks_bitmask, [1]);
check("... in an update without the tier too", perks(s, "USER_UPDATE", undefined, [1]).active_perks_bitmask, [1]);
s = await session(false);
check("switched off: as Discord sent them", perks(s, "READY", 0, []).active_perks_bitmask, []);
done();

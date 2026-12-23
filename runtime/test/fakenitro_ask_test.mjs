// Node test: FakeNitro's question before a fake emoji goes to a channel where you can't embed links
// (Vencord's CannotEmbedNoticeModal). Enter in the message box asks __cinder.refuseSend
// (ui/composer.cpp); true keeps the message there.
// Run: node runtime/test/fakenitro_ask_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

let now = 1_000_000;
Date.now = () => now;

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const textOf = t => nodes(t).map(x => x.s ?? "").join("");

const SEND = 1n << 10n | 1n << 11n | 1n << 18n, EMBED = 1n << 14n;
async function session({ enter = true, modalWorks = true, premium = 0, user = "1" } = {}) {
    const stored = new Map([["Cinder.welcomeSeen", "true"]]), slots = new Map(), opened = [], closed = [], toasts = [], off = new Set();
    const C = bootCinder({
        now: () => now, pluginEnabled: n => !off.has(n),
        settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
        hostInfo: () => JSON.stringify({ contract: 1, platform: enter ? "windows" : "linux", client: "phoenix", arch: "x64" }),
        composerAtEnter: () => enter,
        modalOpen: key => { if (modalWorks) opened.push(key); return modalWorks; },
        modalClose: key => { closed.push(key); C.modalClosed(key); },
        uiSet: (slot, json) => slots.set(slot, json),
        toast: m => { toasts.push(String(m)); return true; },
    });
    const { default: P } = await bundle("plugins/fakeNitro/index.ts", { imports: BOOT_IMPORTS });
    C.sync();
    const d = {
        user: { id: "1", username: "me", premium_type: premium },
        guilds: [{
            id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: String(SEND | EMBED) }],
            channels: [{ id: "open", type: 0 }, { id: "shut", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: String(EMBED) }] },
                { id: "shut2", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: String(EMBED) }] }],
            emojis: [{ id: "101", name: "cat" }, { id: "102", name: "dance", animated: true }], stickers: [],
        }],
        merged_members: [[{ user_id: "1", roles: [] }]],
        private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
    };
    const login = id => {
        d.user.id = d.merged_members[0][0].user_id = id;
        const event = JSON.stringify({ op: 0, t: "READY", d });
        C.flux("READY", C.intercept("READY", event) || event);
    };
    login(user);
    const send = (channel, content) => {
        const r = C.http("req:POST /channels/:id/messages", `/channels/${channel}/messages`, 0, JSON.stringify({ content }));
        return r ? JSON.parse(r).content : content;
    };
    return {
        C, P, opened, closed, toasts, off, stored, send, login,
        enter: (text, channel = "shut") => C.refuseSend(text, channel),
        tree: () => JSON.parse(slots.get("modal:" + opened.at(-1)) || "null"),
        click(label) {
            const b = nodes(this.tree()).filter(x => x.click && textOf(x).includes(label)).at(-1);
            ok("button: " + label, !!b);
            if (b) C.uiClick(b.click, 0);
        },
    };
}
const FAKE = "look <a:dance:102>";

let s = await session();
check("links aren't shown there: the message is kept in the box, and the question opens", [s.enter(FAKE), s.opened.length], [true, 1]);
ok("... it says why and what to do", /permissions to embed links.*press Enter again/.test(textOf(s.tree())), textOf(s.tree()));
check("Enter held down is no answer", [now += 40, s.enter(FAKE), now += 40, s.enter(FAKE), s.opened.length].filter(x => typeof x === "boolean" || x < 9), [true, true, 1]);
s.click("Let it through");
await new Promise(r => setImmediate(r));
check("Let it through: the question closes, and a note says what is next", [s.closed, s.toasts], [s.opened, ["Press Enter to send it"]]);
check("... the next Enter sends it, as a link", [s.enter(FAKE), s.send("shut", FAKE).includes("cdn.discordapp.com/emojis/102.webp")], [false, true]);
check("... that was for one message: the same text later asks again", [s.enter(FAKE), s.opened.length], [true, 2]);
s.click("Cancel");
check("Cancel: Enter asks again", [s.enter(FAKE), s.opened.length], [true, 3]);
now += 1500;
check("Enter again, a while later, with the question open: a yes, and the question closes", [s.enter(FAKE), s.closed.length], [false, 3]);
s.send("shut", FAKE);

check("another text is another question, and only one is open", [s.enter(FAKE), s.enter(FAKE + "!"), s.opened.length - s.closed.length], [true, true, 1]);
s.click("Let it through");
await new Promise(r => setImmediate(r));
check("a yes is for its channel", [s.enter(FAKE + "!", "shut2"), s.opened.length - s.closed.length], [true, 1]);
s.C.modalClosed(s.opened.at(-1));

let n = s.opened.length;
check("nothing to ask: no emoji, an emoji of this server, links shown, a direct message, an emoji Discord doesn't know",
    [s.enter("hi"), s.enter("<:cat:101>"), s.enter(FAKE, "open"), s.enter(FAKE, "dm"), s.enter("<:what:999>"), s.opened.length - n], [false, false, false, false, false, 0]);

s.enter(FAKE);
s.click("Don't show again");
check("Don't show again: the setting", [s.stored.get("FakeNitro.disableEmbedPermissionCheck"), s.P.settings.store.disableEmbedPermissionCheck], ["true", true]);
check("... no question any more", s.enter(FAKE), false);
s.P.settings.store.disableEmbedPermissionCheck = false;
s.P.settings.store.enableEmojiBypass = false;
check("fake emojis off: no question", s.enter(FAKE), false);
s.P.settings.store.enableEmojiBypass = true;
s.C.modalClosed(s.opened.at(-1));

s.enter(FAKE);
s.off.add("FakeNitro"); s.C.sync();
check("plugin off: the question closes, nothing is held", [s.opened.length - s.closed.length <= 2, s.closed.at(-1) === s.opened.at(-1), s.enter(FAKE)], [true, true, false]);

s = await session();
s.enter(FAKE);
s.click("Let it through");
await new Promise(r => setImmediate(r));
s.login("2");
check("a yes of one account is none of another", [s.enter(FAKE), s.opened.length], [true, 2]);
s.login("1");
check("another account while the question is open: it closes", s.closed.length, 2);

const letThrough = async () => { s.enter(FAKE); s.click("Let it through"); await new Promise(r => setImmediate(r)); };
s = await session();
await letThrough();
now += 29_000;
check("a yes counts for 30 seconds", s.enter(FAKE), false);
check("... also when another plugin stopped the message at that Enter", s.enter(FAKE), false);
now += 2_000;
check("... and no longer", [s.enter(FAKE), s.opened.length], [true, 2]);
now += 1500;
check("Enter as a yes runs out too", [s.enter(FAKE), now += 31_000, s.enter(FAKE), s.opened.length].filter(x => typeof x === "boolean" || x < 9), [false, true, 3]);

s = await session();
s.C.paneChannel("shut");
await letThrough();
s.C.paneChannel("shut");
check("the same channel: the yes stays", s.enter(FAKE), false);
s.C.paneChannel("open");
s.C.paneChannel("shut");
check("another channel opened: the yes is gone", [s.enter(FAKE), s.opened.length], [true, 2]);
s.C.paneChannel("open");
check("... and an open question closes", s.closed.length, 2);

s = await session();
s.enter(FAKE);
s.click("Don't show again");
check("Don't show again, then Enter: sent, and the window is gone", [s.enter(FAKE), s.closed], [false, s.opened]);

s = await session({ premium: 2 });
check("real Nitro: the emoji is real, no question", [s.enter(FAKE), s.opened.length, s.send("shut", FAKE)], [false, 0, FAKE]);
s = await session({ enter: false });
check("a message can't be kept in the box here: it goes out as before", [s.enter(FAKE), s.opened.length], [false, 0]);
s = await session({ modalWorks: false });
check("no window can open: it goes out as before", [s.enter(FAKE), s.enter(FAKE)], [false, false]);
done();

// Node test: GreetStickerPicker's items in a join message's menu, through the real cinder.js and
// stores, and the requests a click sends (Vencord's: a greet, or a reply with the stickers).
// Run: node runtime/test/greetstickerpicker_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const sent = [];   // [method, url, body]
let failNext = false;
const errors = [], toasts = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    log: (level, text) => { if (level === "error") errors.push(String(text)); },
    toast: (text) => { toasts.push(String(text)); },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    rest: (id, method, url, body) => {
        sent.push([method, url, body ? JSON.parse(body) : null]);
        const st = failNext ? 400 : 200;
        failNext = false;
        queueMicrotask(() => globalThis.__cinderRestDone(id, st, "{}", st >= 400 ? "http " + st : ""));
        return true;
    },
}, { allowErrors: /Failed to greet/ });
await bundle("plugins/greetStickerPicker/index.tsx", { imports: BOOT_IMPORTS });
C.sync();

// Me ("1"). g1: @everyone can view and send in c1, not send in c1r. dm: a DM with "8".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    guilds: [{ id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11]) }],
        channels: [{ id: "c1", type: 0 }, { id: "c1r", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([11]) }] }] }],
    merged_members: [[{ user_id: "1", roles: [] }]],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["8"] }],
} }));

const join = (m = {}) => ({ id: "50", channel_id: "c1", guild_id: "g1", type: 7, author: { id: "8" }, content: "", ...m });
const menu = m => JSON.parse(C.messageMenu("GreetStickerPicker", JSON.stringify(m)) ?? "null")?.add ?? [];
const labels = m => menu(m).map(i => i.label);
const setting = k => JSON.parse(stored.get(`GreetStickerPicker.${k}`) ?? "null");
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };   // Cinder replaces setTimeout
const click = async (m, label) => {
    const it = menu(m).find(i => i.label === label);
    if (!it) return false;
    C.menuAction("GreetStickerPicker", it.id);
    await flush();
    return true;
};

const STICKERS = ["Wumpus", "Nelly", "Clyde", "Choco", "Doggo", "Peach"];
check("join message: the mode and every sticker",
    labels(join()), ["Greet Mode: Greet", "Greet Mode: Message", ...STICKERS.map(s => `Greet Stickers: ${s}`)]);
check("item ids fit Phoenix's 23 bytes", menu(join()).every(i => i.id.length <= 23), true);
check("the current mode has the check mark", menu(join()).filter(i => i.icon === "CheckmarkSmall").map(i => i.label), ["Greet Mode: Greet"]);
check("not a join message: nothing", labels(join({ type: 0 })), []);
check("your own join message: nothing", labels(join({ author: { id: "1" } })), []);
check("deleted (MessageLogger): nothing", labels(join({ deleted: true })), []);
check("no Send Messages: nothing", labels(join({ channel_id: "c1r" })), []);
check("unknown channel: shown", labels(join({ channel_id: "c404", guild_id: undefined })).length, 8);

// As the native side may hand it over: MessageLogger's copy without the type; the store has it.
C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: join({ id: "60" }) }));
check("type taken from the store", labels({ id: "60", channel_id: "c1", content: "", author: { id: "8" } }).length, 8);
check("unknown message without a type: nothing", labels({ id: "61", channel_id: "c1", content: "" }), []);
check("join with an unknown author, not in the store: nothing (could be yours)", labels({ id: "62", channel_id: "c1", content: "", type: 7 }), []);

// Greet mode: Discord's greet route, replying to the join message and mentioning.
await click(join(), "Greet Stickers: Clyde");
check("greet: POST /channels/c1/greet", sent.at(-1)?.slice(0, 2), ["POST", "/channels/c1/greet"]);
check("greet: that sticker, as a reply to the join message",
    sent.at(-1)?.[2], { sticker_ids: ["754108890559283200"], message_reference: { guild_id: "g1", channel_id: "c1", message_id: "50" } });

// Message mode: a normal reply with the sticker.
await click(join(), "Greet Mode: Message");
check("mode click saves the setting", setting("greetMode"), "Message");
check("the check mark moves", menu(join()).filter(i => i.icon === "CheckmarkSmall").map(i => i.label), ["Greet Mode: Message"]);
await click(join(), "Greet Stickers: Wumpus");
const msg = sent.at(-1);
check("message: POST /channels/c1/messages", msg?.slice(0, 2), ["POST", "/channels/c1/messages"]);
check("message: the sticker as a reply, no text",
    { ...msg?.[2], nonce: undefined }, { content: "", tts: false, flags: 0, sticker_ids: ["749054660769218631"], message_reference: { guild_id: "g1", channel_id: "c1", message_id: "50" } });

// DMs have no guild.
const before = sent.length;
await click(join({ channel_id: "dm", guild_id: undefined }), "Greet Stickers: Peach");
check("DM: a reply without a guild id", sent.at(-1)?.[2]?.message_reference, { channel_id: "dm", message_id: "50" });
check("DM: one request", sent.length - before, 1);

// A refused greet is reported, not thrown.
await click(join(), "Greet Mode: Greet");
failNext = true;
await click(join(), "Greet Stickers: Choco");
check("a failed greet was still sent once", sent.at(-1)?.slice(0, 2), ["POST", "/channels/c1/greet"]);
check("a failed greet is logged and shown", [errors.filter(e => e.includes("Failed to greet")).length, toasts], [1, ["Could not send the greet"]]);

// Unholy Multi-Greet: only with the private setting, at most three, sent as one message.
check("multi-greet hidden by default", labels(join()).some(l => l.startsWith("Unholy")), false);
stored.set("GreetStickerPicker.unholyMultiGreetEnabled", "true");
C.sync();
const multi = () => menu(join()).filter(i => i.label.startsWith("Unholy Multi-Greet: "));
check("multi-greet items", multi().map(i => i.label.slice(20)), [...STICKERS, "Send Greets"]);
check("Send Greets disabled with nothing picked", multi().at(-1).disabled, true);
for (const s of ["Nelly", "Choco", "Doggo"]) await click(join(), `Unholy Multi-Greet: ${s}`);
check("picked three", setting("multiGreetChoices"), ["751606379340365864", "781291131828699156", "816087792291282944"]);
check("picked ones have the check mark", multi().filter(i => i.icon === "CheckmarkSmall").map(i => i.label.slice(20)), ["Nelly", "Choco", "Doggo"]);
check("a fourth is disabled", multi().filter(i => i.disabled).map(i => i.label.slice(20)), ["Wumpus", "Clyde", "Peach"]);
await click(join(), "Unholy Multi-Greet: Choco");
check("clicking a picked one drops it", setting("multiGreetChoices"), ["751606379340365864", "816087792291282944"]);
await click(join(), "Unholy Multi-Greet: Send Greets");
check("multi-greet: one message with both stickers, even in Greet mode",
    [sent.at(-1)?.[1], sent.at(-1)?.[2]?.sticker_ids], ["/channels/c1/messages", ["751606379340365864", "816087792291282944"]]);

// Hand-edited settings with more than three: only the first three are sent.
stored.set("GreetStickerPicker.multiGreetChoices", JSON.stringify(["749054660769218631", "751606379340365864", "754108890559283200", "781291131828699156"]));
await click(join(), "Unholy Multi-Greet: Send Greets");
check("multi-greet sends at most three", sent.at(-1)?.[2]?.sticker_ids, ["749054660769218631", "751606379340365864", "754108890559283200"]);

done();

// Node test: iLoveSpam clears the likely-spammer flag (1 << 20) on message authors in what Phoenix
// gets: new and edited messages, history and replied-to messages. Run: node runtime/test/ilovespam_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
});
const { default: Plugin } = await bundle("plugins/iLoveSpam");
C.sync();

const SPAM = 1 << 20, OTHER = 1 << 6;
const gw = (type, d) => { const r = C.intercept(type, JSON.stringify({ op: 0, t: type, d })); return r && r !== "DROP" ? JSON.parse(r).d : d; };
const msg = (flags, ref) => ({ id: "5", channel_id: "c", content: "hi", author: { id: "8", public_flags: flags, flags }, ...(ref ? { referenced_message: ref } : {}) });

check("new message: flag cleared, others kept", gw("MESSAGE_CREATE", msg(SPAM | OTHER)).author, { id: "8", public_flags: OTHER, flags: OTHER });
check("new message without the flag: untouched", C.intercept("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: msg(OTHER) })) || "", "");
check("edited message", gw("MESSAGE_UPDATE", msg(SPAM)).author.public_flags, 0);
check("reply to a flagged author", gw("MESSAGE_CREATE", msg(0, msg(SPAM))).referenced_message.author.public_flags, 0);
const history = C.http("res:GET /channels/:id/messages", "/channels/c/messages", 200, JSON.stringify([msg(0), msg(SPAM | OTHER), msg(0, msg(SPAM))]));
check("history", JSON.parse(history).map(m => [m.author.public_flags, m.referenced_message?.author.public_flags]), [[0, null], [OTHER, null], [0, 0]]);
check("history without flags: untouched", C.http("res:GET /channels/:id/messages", "/channels/c/messages", 200, JSON.stringify([msg(0)])) || "", "");

done();

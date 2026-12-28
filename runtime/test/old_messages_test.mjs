// Scrolled far up in a long channel, a plugin's text beside old messages needs those messages. The stores keep the ones around
// where the channel is read, load what they never had once, and don't ask Discord for it again and again. Made-up names and ids.
// Run: node runtime/test/old_messages_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

let clock = 1_000_000, answer;
Date.now = () => clock;
const asked = [];
const C = bootCinder({
    now: () => clock, pluginEnabled: name => name === "Beside",
    rest: (id, method, url) => { asked.push(url); const { status = 200, body } = answer(url); queueMicrotask(() => globalThis.__cinderRestDone(id, String(status), JSON.stringify(body ?? []), status === 200 ? "" : `HTTP ${status}`)); return true; },
});
const { MessageStore } = await bundle("cinder/stores");
await bundle({ ts: `
    import definePlugin from "@utils/types";
    definePlugin({ name: "Beside", renderMessageDecoration: ({ message }) => "by " + message.author.username });
` });
C.sync();
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const wait = async ms => { for (const end = clock + ms; clock < end;) { clock += 100; C.tick(); } await settle(); };

// Messages 1 to 3000 of a channel, one number after the other. Discord has them all.
const idOf = n => String(1_000_000_000_000 + n), numberOf = id => Number(id) - 1_000_000_000_000;
const message = (n, channel_id = "11") => ({ id: idOf(n), channel_id, content: `line ${n}`, author: { id: "2", username: "carol" }, mentions: [] });
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const history = (from, to) => range(from, to).reverse().map(n => message(n));   // newest first, as Discord sends it
const around = url => { const n = numberOf(/around=(\d+)/.exec(url)[1]); return { body: history(n - 25, n + 24) }; };
// Phoenix loads a page itself, then draws what is on screen: it knows only the ids.
const page = (from, to) => C.http("res:GET /channels/:id/messages", "/channels/11/messages", "200", JSON.stringify(history(from, to)));
const draw = (from, to) => range(from, to).filter(n => C.messageDecoration(JSON.stringify({ id: idOf(n), channel_id: "11" })) !== "by carol");
const has = (from, to) => range(from, to).filter(n => MessageStore.getMessage("11", idOf(n))).length;
const size = () => MessageStore.getMessages("11").length;

answer = around;
flux("READY", { user: { id: "1", username: "alice" }, session_id: "s", guilds: [{ id: "10", name: "Lantern", channels: [{ id: "11", type: 0 }, { id: "12", type: 0 }] }], relationships: [] });
C.paneChannel("11");
for (let top = 2951; top > 2400; top -= 50) page(top, top + 49);
check("ten pages up", [size(), draw(2401, 2430)], [500, []]);
let lost = 0;
for (let top = 2351; top >= 1001; top -= 50) { page(top, top + 49); lost += draw(top, top + 29).length; }
check("every page further up is there when it is drawn, and nothing is asked for", [lost, asked.length], [0, 0]);
check("no more than 500, the newest 100 among them", [size(), has(2901, 3000), has(1001, 1400)], [500, 100, 400]);
for (let n = 3001; n <= 3150; n++) flux("MESSAGE_CREATE", message(n));
check("while others write below, what you read stays", [size(), has(3051, 3150), has(2901, 3000), draw(1001, 1030)], [500, 100, 0, []]);
check("oldest first, and none twice", MessageStore.getMessages("11").toArray().map(m => numberOf(m.id)), [...range(1001, 1400), ...range(3051, 3150)]);

// Down again to what Phoenix has kept and the stores haven't: loaded, once.
for (let i = 0; i < 1200; i++) { draw(1801, 1824); await wait(500); }
check("ten minutes in front of old messages: asked for once", [asked, draw(1801, 1824)], [["/channels/11/messages?around=" + idOf(1801) + "&limit=50"], []]);
asked.length = 0;
for (let i = 0; i < 1200; i++) { draw(1801, 1824); await wait(500); }
check("(and those that are there not at all)", asked, []);

// One that was deleted, which a plugin keeps on screen
answer = url => ({ body: around(url).body.filter(m => m.id !== idOf(1500)) });
for (let i = 0; i < 1200; i++) { draw(1500, 1500); await wait(500); }
check("one that Discord doesn't have: asked for once", asked.length, 1);
const first = draw(1700, 1700);
await wait(500);
check("the next one still is asked for", [first, asked.length, draw(1700, 1700)], [[1700], 2, []]);

asked.length = 0;
answer = () => ({ status: 403, body: { code: 50001, message: "Missing Access" } });
await wait(31_000);
for (let i = 0; i < 1200; i++) { draw(901, 930); await wait(500); }
check("a channel whose history Discord doesn't give out: not every 30 seconds", asked.length, 1);
asked.length = 0;
answer = () => ({ status: 503 });
await wait(11 * 60_000);
for (let i = 0; i < 180; i++) { draw(901, 930); await wait(500); }
ok("when it only didn't work just then it is tried again", asked.length === 3, String(asked.length));

// Another channel is opened while the answer is on its way: it isn't in vain, only not needed.
asked.length = 0;
let late;
answer = url => { late = around(url).body; return { body: (C.paneChannel("12"), late) }; };
await wait(31_000);
draw(601, 601);
await wait(500);
check("left meanwhile: the newest 100 are kept", [asked.length, size(), has(3051, 3150)], [1, 100, 100]);
C.paneChannel("11");
answer = around;
await wait(31_000);
draw(601, 601);
await wait(500);
check("... and back there it is loaded", [asked.length, draw(601, 601)], [2, []]);

// A mention from another channel, drawn over the open one: not there now, but once its channel is open.
asked.length = 0;
const mention = message(700, "12"), drawn = () => C.messageDecoration(JSON.stringify({ id: idOf(700), channel_id: "12" }));
answer = url => ({ body: url.includes("/12/") ? [mention] : around(url).body.filter(m => m.id !== mention.id) });
await wait(31_000);
for (let i = 0; i < 180; i++) { drawn(); await wait(500); }
check("a message of another channel: asked for once in this one", asked.length, 1);
C.paneChannel("12");
drawn();
await wait(500);
check("... and found when that one is open", [asked.length, drawn()], [2, "by carol"]);
done();

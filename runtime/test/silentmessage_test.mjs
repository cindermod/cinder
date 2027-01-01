// Node test: SilentMessageToggle, NoReplyMention and SilentTyping with files, on the desktop core (its
// Enter hook asks the pre-send listeners about the text when Enter is pressed; the message's request
// comes once the files are uploaded).
// Run: node runtime/test/silentmessage_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages";
const SILENT = 1 << 12, FILE = { attachments: [{ id: "0", filename: "a.png", uploaded_filename: "x/a.png" }] };
let now = 1000;
const stored = new Map(), off = new Set(["AnonymiseFileNames"]);
const realNow = Date.now;
Date.now = () => now;   // (the plugin's clock)
const C = bootCinder({
    now: () => now,
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }),
    composerAtEnter: () => true, pluginEnabled: n => !off.has(n),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { allowErrors: /executing command "silenttype" \(a text\)$/ });
const [SilentModule, NoReplyModule, SilentTypingModule, , { FluxDispatcher }] = await bundle(["plugins/silentMessageToggle/index.tsx", "plugins/noReplyMention/index.tsx",
    "plugins/silentTyping/index.tsx", "plugins/anonymiseFileNames/index.ts", "@webpack/common"], { imports: BOOT_IMPORTS });
const Silent = SilentModule.default;
C.sync();

const button = ch => Silent.chatBarButton.render({ isMainChat: true, channel: { id: ch } });
const isOn = ch => (button(ch).props["aria-label"] ?? button(ch).props.tooltip) === "Disable Silent Message";
const click = ch => button(ch).props.onClick();
const enter = (text, ch) => C.preSend(text, ch);
let nonce = 0;
const body = (content, extra = {}) => ({ content, nonce: String(++nonce), flags: 0, ...extra });
const post = (b, ch) => { const r = C.http(SEND, `/channels/${ch}/messages`, 0, JSON.stringify(b)); return r ? JSON.parse(r) : b; };
const silent = b => !!((b.flags ?? 0) & SILENT);

click("1");
check("on for a message", isOn("1"), true);
enter("hi", "1");
check("a text: silent, and off again", [silent(post(body("hi"), "1")), isOn("1")], [true, false]);
check("... the next one isn't", silent(post(body("hi again"), "1")), false);

for (const [name, ms] of [["a small", 500], ["a big", 60000], ["a very big", 20 * 60000]]) {
    click("2");
    enter(`${name} file`, "2");
    now += ms;
    check(`${name} file with a text (${ms} ms to upload): silent`, silent(post(body(`${name} file`, FILE), "2")), true);
    check("... off again", isOn("2"), false);
}

// Enter with files and no text: the core's hook doesn't ask then. The upload starts at once.
const slot = (names, ch) => { const b = { files: names.map((filename, i) => ({ id: String(i), filename, file_size: 1 })) }; const r = C.http("req:POST /channels/:id/attachments", `/channels/${ch}/attachments`, 0, JSON.stringify(b)); return (r ? JSON.parse(r) : b).files.map(f => f.filename); };
const files = names => ({ attachments: names.map((filename, id) => ({ id: String(id), filename })) });
const text = (t, ch) => { enter(t, ch); return post(body(t), ch); };
click("3");
slot(["a.png"], "3"); now += 60000;
check("a file without a text: silent", silent(post(body("", files(["a.png"])), "3")), true);
check("... off again", isOn("3"), false);
check("... the next one isn't", silent(post(body("", files(["a.png"])), "3")), false);

click("3");
slot(["b.png"], "3");
check("a text sent while the file uploads is silent, and switches it off", [silent(text("meanwhile", "3")), isOn("3")], [true, false]);
check("... the file's message is silent all the same", silent(post(body("", files(["b.png"])), "3")), true);
check("... the text after it isn't", silent(text("after", "3")), false);

click("3");
slot(["c.png"], "3");
click("4");   // (without "persistState" this switches it off in channel 3)
check("switched on in another channel while the file uploads: silent", silent(post(body("", files(["c.png"])), "3")), true);
check("... still on in the other one", [isOn("4"), silent(text("there", "4"))], [true, true]);

click("3");
slot(["d.png"], "3");
click("3");
check("switched off while the file uploads: silent, as when it was sent", silent(post(body("", files(["d.png"])), "3")), true);
click("3");
slot(["e.png"], "3");
click("3"); click("3");
check("switched on anew meanwhile: the file's message is silent and leaves it on for the next", [silent(post(body("", files(["e.png"])), "3")), isOn("3")], [true, true]);
check("... which is silent too", [silent(text("next", "3")), isOn("3")], [true, false]);

slot(["f.png"], "3");
check("started while it was off: not silent", silent(post(body("", files(["f.png"])), "3")), false);
click("3");
slot(["g.png"], "3"); slot(["h.png"], "3");
check("two files, a request each: silent, and the next isn't", [silent(post(body("", files(["g.png", "SPOILER_h.png"])), "3")), silent(post(body("", files(["h.png"])), "3"))], [true, false]);

const again = body("", files(["i.png"]));
click("3");
slot(["i.png"], "3");
post(again, "3");
check("a message with a file tried again: silent again", silent(post(again, "3")), true);
check("another channel can reuse a nonce without inheriting silence", silent(post({ ...again, flags: 0 }, "4")), false);
const again2 = body("try"), typedFile = body("try file", files(["j.png"]));
click("3"); enter("try", "3"); post(again2, "3");
check("... a text too", silent(post(again2, "3")), true);
click("3"); enter("try file", "3"); post(typedFile, "3");
check("... and a file with a text", [silent(post(typedFile, "3")), isOn("3")], [true, false]);

click("3");
slot(["k.png"], "3");
check("a voice message keeps its own flag", post(body("", { flags: 1 << 13, ...files(["k.png"]) }), "3").flags, 1 << 13 | SILENT);

Silent.settings.store.autoDisable = false;
click("3");
slot(["l.png"], "3");
check("without autoDisable: silent, and it stays on", [silent(post(body("", files(["l.png"])), "3")), isOn("3"), silent(text("more", "3"))], [true, true, true]);
click("3");
Silent.settings.store.autoDisable = true;

off.delete("AnonymiseFileNames"); C.syncOne("AnonymiseFileNames");
click("3");
const made = slot(["secret-name.png"], "3");
check("AnonymiseFileNames changed the name", made[0] !== "secret-name.png", true);
click("3");   // (off again)
const anon = post(body("", files(["secret-name.png"])), "3");
check("... silent with it too, under the made-up name", [silent(anon), anon.attachments[0].filename], [true, made[0]]);
off.add("AnonymiseFileNames"); C.syncOne("AnonymiseFileNames");

click("5");
enter("same words", "5"); now += 5 * 60000;
check("a decision at Enter waits longer only for files: the same text later, without one, is asked anew", silent(post(body("same words"), "5")), false);

const photo = token => ({ attachments: [{ id: "0", filename: "image.png", uploaded_filename: token }] });
function reserve(ch, token) {
    slot(["image.png"], ch);
    C.http("res:POST /channels/:id/attachments", "/channels/" + ch + "/attachments", 200,
        JSON.stringify({ attachments: [{ id: "0", upload_filename: token }] }));
}
click("31");
reserve("31", "one/image.png"); reserve("31", "two/image.png");
const first = body("", photo("two/image.png"));
check("second file finishes first", silent(post(first, "31")), true);
check("retry leaves the other slot intact", silent(post(first, "31")), true);
check("first upload keeps its own decision", silent(post(body("", photo("one/image.png")), "31")), true);
click("32"); reserve("32", "cancel/image.png"); click("32"); reserve("32", "next/image.png");
check("cancelled upload does not silence another file", silent(post(body("", photo("next/image.png")), "32")), false);
click("33"); slot(["image.png"], "33"); click("33"); slot(["image.png"], "33");
check("new audible slot without response", silent(post(body("", files(["image.png"])), "33")), false);
click("34"); enter("duplicate", "34"); now += 60000; enter("duplicate", "34");
check("failed silent caption then audible", silent(post(body("duplicate", FILE), "34")), false);
enter("duplicate", "34"); now += 60000; click("34"); enter("duplicate", "34");
check("failed audible caption then silent", silent(post(body("duplicate", FILE), "34")), true);

function pendingPhoto(ch, id) {
    const path = "/channels/" + ch + "/attachments";
    C.http("req:POST /channels/:id/attachments", path, 0,
        JSON.stringify({ files: [{ id: "0", filename: "image.png" }] }), "", id);
    return () => C.http("res:POST /channels/:id/attachments", path, 200,
        JSON.stringify({ attachments: [{ id: "0", upload_filename: id + "/image.png" }] }), "", id);
}
for (const ch of ["41", "42", "43", "44"]) {
    const caption = +ch > 42 ? "same caption" : "";
    click(ch);
    if (caption) enter(caption, ch);
    const one = pendingPhoto(ch, "early");
    if (caption) enter(caption, ch);
    else click(ch);
    const two = pendingPhoto(ch, "late");
    if (+ch % 2) { one(); two(); } else { two(); one(); }
    click(ch);
    check(ch + " audible upload leaves the next toggle on", [silent(post(body(caption, photo("late/image.png")), ch)), isOn(ch)], [false, true]);
    check(ch + " silent upload stays silent", [silent(post(body(caption, photo("early/image.png")), ch)), isOn(ch)], [true, true]);
    click(ch);
}

click("45"); enter("text only", "45");
pendingPhoto("45", "unrelated")();
check("unrelated reservation cannot steal text", silent(post(body("text only"), "45")), true);
check("unrelated upload remains audible", silent(post(body("", photo("unrelated/image.png")), "45")), false);
click("46"); enter("caption on retry", "46");
pendingPhoto("46", "fail");
C.http("res:POST /channels/:id/attachments", "/channels/46/attachments", 503, "{}", "", "fail");
pendingPhoto("46", "retry")();
check("caption survives failed reservation", silent(post(body("caption on retry", photo("retry/image.png")), "46")), true);

// NoReplyMention: decided on the request, where the reply is known, with files or not.
C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "70", channel_id: "6", type: 0, flags: 0, content: "q", author: { id: "880000000000000001", username: "someone" } } }));
const reply = extra => ({ message_reference: { channel_id: "6", message_id: "70" }, allowed_mentions: { parse: ["users"], replied_user: true }, ...extra });
const pings = b => b.allowed_mentions.replied_user;
enter("answer", "6"); now += 60000;
check("NoReplyMention: a reply with a file and a text doesn't ping", pings(post(body("answer", reply(FILE)), "6")), false);
check("... a reply with only a file doesn't either", pings(post(body("", reply(FILE)), "6")), false);

const replySettings = NoReplyModule.default.settings.store;
replySettings.userList = "8800000000000000012";
check("one author ID is not a prefix match", pings(post(body("prefix", reply()), "6")), false);
replySettings.userList = "880000000000000002, 880000000000000001";
check("a listed author may receive an enabled ping", pings(post(body("listed", reply()), "6")), true);
const quietReply = extra => reply({ ...extra, allowed_mentions: { parse: ["users"], replied_user: false } });
enter("silent reply", "6");
check("the user explicitly turned the ping off", pings(post(body("silent reply", quietReply()), "6")), false);
enter("quiet with file", "6"); now += 60000;
check("an upload with a caption keeps the ping off", pings(post(body("quiet with file", quietReply(FILE)), "6")), false);
check("a file by itself keeps the ping off", pings(post(body("", quietReply(FILE)), "6")), false);
replySettings.shouldPingListed = false;
replySettings.userList = "";
check("the opposite list mode also respects a silent reply", pings(post(body("silent", quietReply()), "6")), false);

C.flux("GUILD_CREATE", JSON.stringify({ d: { id: "80", channels: [{ id: "6", type: 0 }] } }));
C.flux("GUILD_MEMBER_UPDATE", JSON.stringify({ d: { guild_id: "80", user: { id: "880000000000000001" }, roles: ["880000000000000003"] } }));
replySettings.shouldPingListed = true;
replySettings.roleList = "8800000000000000039";
check("one role ID is not a prefix match", pings(post(body("role prefix", reply()), "6")), false);
replySettings.roleList = "880000000000000004\n880000000000000003";
check("exact role ID on another line", pings(post(body("listed role", reply()), "6")), true);
check("a listed role cannot re-enable a ping", pings(post(body("quiet role", quietReply()), "6")), false);

// SilentTyping: the typing request itself is blocked, whatever is sent.
check("SilentTyping: blocked", C.http("block:POST /channels/:id/typing", "/channels/6/typing", 0, ""), "BLOCK");
const typing = SilentTypingModule.default.settings.store;
const typingBlocked = id => C.http("block:POST /channels/:id/typing", `/channels/${id}/typing`, 0, "");
typing.showTypingIn = "8800000000000000012,  880000000000000003  ,";
check("SilentTyping: no partial match", typingBlocked("880000000000000001"), "BLOCK");
check("SilentTyping: both whole IDs pass despite spaces", [typingBlocked("8800000000000000012"), typingBlocked("880000000000000003")], ["", ""]);
typing.showTypingIn = "";
const signIn = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "test" }, guilds: [] } }));
signIn("1");
const oldClick = button("55").props.onClick;
click("50");
enter("same text", "50");
click("51");
slot(["again.png"], "51");
click("51");
const retry = body("retry");
click("52");
check("first send is silent", silent(post(retry, "52")), true);
click("53");
signIn("1");
check("the same account keeps its toggle", isOn("53"), true);
signIn("2");
check("another account starts with a fresh toggle", isOn("53"), false);
oldClick();
check("a queued click belongs to its original account", isOn("55"), false);
check("the same text does not reuse an old Enter", silent(post(body("same text"), "50")), false);
check("the same file name does not reuse an old upload", silent(post(body("", files(["again.png"])), "51")), false);
check("the same nonce cannot inherit another account's choice", silent(post({ ...retry, flags: 0 }, "52")), false);

// A malformed privacy command is consumed, leaves typing hidden and explains the error privately.
const feedback = [];
FluxDispatcher.subscribe("MESSAGE_CREATE", ({ message }) => feedback.push(message));
typing.isEnabled = true;
check("SilentTyping: typo consumed", C.runCommand("/silenttype value:treu", "6"), true);
await new Promise(resolve => setImmediate(resolve));
check("SilentTyping: typo leaves typing hidden", [typing.isEnabled, typingBlocked("6")], [true, "BLOCK"]);
check("SilentTyping: private help", [feedback.length, feedback[0]?.channel_id, feedback[0]?.flags, /true.*false/.test(feedback[0]?.content ?? "")],
    [1, "6", 64, true]);
Date.now = realNow;
done();

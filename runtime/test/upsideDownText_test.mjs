// Run normally and with --no-segmenter to exercise engines without Intl.Segmenter.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
let enabled = false;
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled,
    settingGet: (p, k) => stored.get(p + "." + k),
    settingSet: (p, k, v) => stored.set(p + "." + k, v),
});
if (process.argv.includes("--no-segmenter")) globalThis.Intl = undefined;
const { default: Plugin } = await bundle("plugins/upsideDownText/index.ts", { imports: BOOT_IMPORTS });
function rewrite(body, edit = false) {
    const route = edit ? "req:PATCH /channels/:id/messages/:id" : "req:POST /channels/:id/messages";
    const result = C.http(route, "/channels/123/messages" + (edit ? "/5" : ""), 0, JSON.stringify(body));
    return result ? JSON.parse(result) : body;
}
const send = content => rewrite({ content }).content;
const edit = content => rewrite({ content }, true).content;
C.sync();
check("off", send("abc"), "abc");
const attachment = { attachments: [{ id: "1" }] };

enabled = true;
C.sync();
check("default send", send("Hello!"), "¡ollǝH");
check("link", send("abc https://example.invalid/path hi"), "ᴉɥ https://example.invalid/path ɔqɐ");
check("inline and block code", send("a `b` ```c``` d"), "p ```c``` `b` ɐ");
check("markup", send("a <@123> <:wave:456> <t:10:R> b"), "q <t:10:R> <:wave:456> <@123> ɐ");
check("timestamps of every style, and from before 1970", send("a <t:10:s> <t:-10:S> <t:-10> b"), "q <t:-10> <t:-10:S> <t:10:s> ɐ");
check("grapheme clusters", send("abc 👩🏽‍💻 🇸🇪 a\u0301"), "a\u0301 🇸🇪 👩🏽‍💻 ɔqɐ");
check("CRLF", send("a\r\nb"), "q\r\nɐ");
check("empty draft", send(""), "");
Plugin.onBeforeMessageSend("123", attachment);
check("hook adds no text to an attachment", Object.hasOwn(attachment, "content"), false);
// An active send hook lets the host normalize missing content and tts.
const uploaded = rewrite(attachment);
check("attachment-only leaves text empty", [uploaded.attachments, uploaded.content ?? ""], [attachment.attachments, ""]);
check("attachment preserved", rewrite({ content: "abc", attachments: [{ id: "1" }] }).attachments, [{ id: "1" }]);
check("edits off by default", edit("abc"), "abc");
Plugin.settings.store.flipEdits = true;
check("edits enabled", edit("abc"), "ɔqɐ");
for (const token of [
    "<https://example.invalid/a>", "HTTPS://example.invalid/b", "hTTp://example.invalid/z",
    "[Some text](https://example.invalid/a)", "[Nested](https://example.invalid/a_(b))",
    "[Label](<https://example.invalid/b>)", '[Label](https://example.invalid/a "title")',
    "``a ` b``", "</öffne tür:123>", "<t:10:s>", "<t:-20:S>", "<t:-5>",
]) {
    const original = "a " + token + " b", expected = "q " + token + " ɐ";
    check("send keeps " + token, send(original), expected);
    check("edit keeps " + token, edit(original), expected);
}
check("a masked link ends before the next word", send("a [X](https://example.invalid/a)b"), "q[X](https://example.invalid/a) ɐ");
check("a time is not an emoji", send("12:30:45"), [..."12:30:45"].map(c => send(c)).reverse().join(""));
check("an emoji made of digits is kept", send("a :100: b"), "q :100: ɐ");
check("adjacent links stay distinct", edit("<https://example.invalid/a><https://example.invalid/b>"),
    "<https://example.invalid/b><https://example.invalid/a>");
Plugin.settings.store.flipMessages = false;
check("master toggle", [send("abc"), edit("abc")], ["abc", "abc"]);
Plugin.settings.store.flipMessages = true;
enabled = false;
C.sync();
check("stop", [send("abc"), edit("abc")], ["abc", "abc"]);
enabled = true;
C.sync();
check("restart once with saved setting", [send("abc"), edit("abc")], ["ɔqɐ", "ɔqɐ"]);
done();

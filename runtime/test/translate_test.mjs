// Node test: Translate through the real cinder.js (fetch faked): the requests each service gets,
// how answers and errors come back (toasts), the message menu item, and Auto Translate. The
// expected requests are what Vencord's Translate sends. Run: node test/translate_test.mjs
// (needs tools/npm install).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const { URL, URLSearchParams } = await import("../js/cinder/url.js");
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

const stored = new Map(), toasts = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true, 
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    toast: (message, kind) => { toasts.push([message, kind]); return true; },
});
const [{ default: Translate }, common] = await bundle(["plugins/translate/index.tsx", "@webpack/common"]);
C.sync();
const s = Translate.settings.store;

// fetch: each request recorded; answers queued per call (an Error is thrown as a network failure).
const requests = [], answers = [];
globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body });
    const a = answers.shift() ?? { status: 200, json: {} };
    if (a instanceof Error) throw a;
    const text = a.text ?? JSON.stringify(a.json);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, statusText: "", text: async () => text, json: async () => JSON.parse(text) };
};
const google = (sourceLanguage, translation) => ({ status: 200, json: { sourceLanguage, translation } });

const run = async p => { try { return await p; } catch (e) { return { threw: typeof e === "string" ? e : e.message }; } };
const reset = () => { requests.length = 0; answers.length = 0; toasts.length = 0; };
const googleUrl = (from, to, text) => "https://translate-pa.googleapis.com/v1/translate?" + new URLSearchParams({
    "params.client": "gtx", "dataTypes": "TRANSLATION", "key": "AIzaSyDLEeFI5OtFBwYBIoK_jj5m32rZK5CkCXA",
    "query.sourceLanguage": from, "query.targetLanguage": to, "query.text": text,
});

// ---- Google -----------------------------------------------------------------------------------
reset(); answers.push(google("fr", "hello & bye!"));
check("google: answer, language named", await Translate.translate("received", "bonjour & (salut)!"), { sourceLanguage: "French", text: "hello & bye!" });
check("google: the request", requests[0].url, googleUrl("auto", "en", "bonjour & (salut)!"));
check("google: the text form-encoded like the web (! ' ( ) ~)", requests[0].url.endsWith("query.text=bonjour+%26+%28salut%29%21"), true);
s.sentInput = "de"; s.sentOutput = "ja";
reset(); answers.push(google("de", "x"));
await Translate.translate("sent", "hallo");
check("sent: the sent languages", requests[0].url, googleUrl("de", "ja", "hallo"));
reset(); answers.push({ status: 500, json: {} });
check("google error: thrown", await run(Translate.translate("received", "x")), { threw: "Failed to translate (auto -> en): 500" });
check("google error: Vencord's toast", toasts, [["Something went wrong. If this issue persists, please check the console or ask for help in the support server.", 2]]);

// ---- DeepL ------------------------------------------------------------------------------------
s.service = "deepl";
check("changing service resets the languages (DeepL codes)", [s.receivedInput, s.receivedOutput, s.sentInput, s.sentOutput], ["", "en-us", "", "en-us"]);
s.deeplApiKey = "k:fx";
reset(); answers.push({ status: 200, json: { translations: [{ detected_source_language: "FR", text: "hi" }] } });
// DeepL answers "FR"; Vencord's DeepL names are keyed lowercase, so it shows the code, as here.
check("deepl: answer", await Translate.translate("received", "salut"), { sourceLanguage: "FR", text: "hi" });
check("deepl: the request, as Vencord sends it (codes as stored, source_lang \"\" to detect)", requests[0],
    { url: "https://api-free.deepl.com/v2/translate", method: "POST", headers: { "Content-Type": "application/json", "Authorization": "DeepL-Auth-Key k:fx" }, body: '{"text":["salut"],"target_lang":"en-us","source_lang":""}' });
s.receivedInput = "pt-br";
reset(); answers.push({ status: 200, json: { translations: [{ detected_source_language: "PT", text: "hi" }] } });
await Translate.translate("received", "oi");
check("deepl: source_lang without the region", JSON.parse(requests[0].body).source_lang, "pt");
s.service = "deepl-pro"; s.deeplApiKey = "k";
reset(); answers.push({ status: 200, json: { translations: [{ detected_source_language: "FR", text: "hi" }] } });
await Translate.translate("received", "salut");
check("deepl pro: the pro endpoint", requests[0].url, "https://api.deepl.com/v2/translate");
reset(); answers.push({ status: 403, text: "" });
check("deepl 403: thrown", await run(Translate.translate("received", "x")), { threw: "Invalid DeepL API key or version" });
check("deepl 403: toast", toasts, [["Invalid DeepL API key or version", 2]]);
reset(); answers.push({ status: 456, text: "" }, google("fr", "a"), { status: 456, text: "" }, google("fr", "b"));
check("deepl 456: Google instead", (await Translate.translate("received", "x")).text, "a");
check("deepl 456: Google with Google's codes", requests[1].url, googleUrl("auto", "en", "x"));
await Translate.translate("received", "x");
check("deepl 456: the quota toast once", toasts, [["Deepl API quota exceeded. Falling back to Google Translate", 2]]);
reset(); answers.push(new Error("offline"));
check("deepl can't connect: thrown", await run(Translate.translate("received", "x")), { threw: "Failed to connect to DeepL API" });
s.deeplApiKey = "";
reset(); answers.push(google("fr", "c"));
check("deepl without a key: Google", (await Translate.translate("received", "x")).text, "c");
check("deepl without a key: toast", toasts, [["DeepL API key is not set. Resetting to Google", 2]]);
check("deepl without a key: service set to Google, languages reset", [s.service, s.receivedInput, s.receivedOutput], ["google", "auto", "en"]);

// ---- Kagi -------------------------------------------------------------------------------------
s.service = "kagi"; s.kagiSession = "tok";
reset(); answers.push({ status: 200, json: { translation: "hi", detected_language: { label: "French" } } });
check("kagi: answer", await Translate.translate("received", "salut"), { sourceLanguage: "French", text: "hi" });
check("kagi: the request", requests[0], { url: "https://translate.kagi.com/api/translate", method: "POST",
    headers: { "Content-Type": "application/json", "Cookie": "kagi_session=tok" }, body: '{"text":"salut","from":"auto","to":"en","model":"standard"}' });
reset(); answers.push({ status: 401, json: {} });
check("kagi 401: toast", (await run(Translate.translate("received", "x")), toasts), [["Invalid or expired Kagi session token", 2]]);
s.service = "google";

// ---- message menu -----------------------------------------------------------------------------
const { Menu } = common;
const menu = () => [Menu.MenuGroup({ children: [Menu.MenuItem({ id: "copy-text", label: "Copy Text" }), Menu.MenuItem({ id: "copy-link", label: "Copy Link" })] })];
const ids = children => children[0].props.children.map(c => c.props.id);
const open = message => { const c = menu(); Translate.contextMenus.message(c, { message: { channel_id: "1", embeds: [], ...message } }); return c; };
let c = open({ id: "50", content: "bonjour" });
check("menu: Translate right after Copy Text", ids(c), ["copy-text", "vc-trans", "copy-link"]);
check("menu: no text, no item", ids(open({ id: "51", content: "" })), ["copy-text", "copy-link"]);
check("menu: a forwarded message's text", ids(open({ id: "52", content: "", message_snapshots: [{ message: { content: "hola" } }] })), ["copy-text", "vc-trans", "copy-link"]);
check("menu: an AutoMod alert's text", ids(open({ id: "53", content: "", embeds: [{ type: "auto_moderation_message", description: "bad word" }] })), ["copy-text", "vc-trans", "copy-link"]);
const noCopy = [Menu.MenuGroup({ children: [Menu.MenuItem({ id: "reply" })] })];
Translate.contextMenus.message(noCopy, { message: { id: "54", channel_id: "1", content: "x", embeds: [] } });
check("menu: nothing added without a Copy Text group", noCopy[0].props.children.length, 1);
// What the native side gets: the item and the stock item it goes after (core/context_menu.cpp keeps it there).
const native = JSON.parse(C.messageMenu("Translate", JSON.stringify({ id: "55", channel_id: "1", content: "bonjour", embeds: [] })));
check("native menu: Translate goes after copy-text", native.add.map(it => [it.label, it.after]), [["Translate", "copy-text"]]);

reset(); answers.push(google("fr", "hello"));
await c[0].props.children[1].props.action();
const shown = () => JSON.stringify(Translate.renderMessageAccessory({ message: { id: "50" } }));
check("clicking Translate: the translation is shown under the message", shown().includes("hello") && shown().includes("French"), true);
check("menu: still Translate while it is shown (no Hide item)", c[0].props.children[1].props.label, "Translate");
check("forwarded-message previews get no translation", Translate.renderMessageAccessory({ message: { id: "50" }, isMessageSnapshot: true }), null);

// Translate from the message menu. Hide before asking any provider, even on fallback.
const byClick = m => open({ id: "77", ...m })[0].props.children[1].props.action();
for (const [label, source, expected] of [
    ["mixed", { content: "bon ||a\nb|| jour" }, "bon [spoiler] jour"],
    ["forward", { message_snapshots: [{ message: { content: "mot ||cache||" } }] }, "mot [spoiler]"],
    ["AutoMod", { embeds: [{ type: "auto_moderation_message", rawDescription: "un ||deux||" }] }, "un [spoiler]"],
    ["only spoilers", { content: " ||mot||\n||autre|| " }, " ||mot||\n||autre|| "],
    ["literal code", { content: "`||mot||` ||un `||` deux||" }, "`||mot||` [spoiler]"],
]) {
    reset(); answers.push(google("fr", "ok"));
    await byClick(source);
    check("Translate click: " + label, requests.map(r => r.url), [googleUrl("auto", "en", expected)]);
}
s.service = "deepl"; s.deeplApiKey = "k:fx";
reset(); answers.push({ status: 456, text: "" }, google("fr", "ok"));
await byClick({ content: "ici ||un||" });
check("DeepL and fallback mask the same words", [JSON.parse(requests[0].body).text, requests[1].url],
    [["ici [spoiler]"], googleUrl("auto", "en", "ici [spoiler]")]);
s.service = "kagi";
reset(); answers.push({ status: 200, json: { translation: "ok" } });
await byClick({ content: "ici ||deux||" });
check("Kagi gets the visible words", JSON.parse(requests[0].body).text, "ici [spoiler]");
s.service = "google";

// ---- Auto Translate ---------------------------------------------------------------------------
s.sentInput = "auto"; s.sentOutput = "fr";
const msg = { content: "hello" };
const off = Translate.onBeforeMessageSend("1", msg);
check("Auto Translate off: unchanged, and nothing to wait for", [msg.content, off], ["hello", undefined]);
s.autoTranslate = true;
check("Auto Translate on, an empty message: nothing to wait for", Translate.onBeforeMessageSend("1", { content: "" }), undefined);
s.autoTranslate = false;
s.autoTranslate = true;
reset(); answers.push(google("en", "bonjour"));
await Translate.onBeforeMessageSend("1", msg);
check("Auto Translate: sent translated, with the sent languages", [msg.content, requests[0].url], ["bonjour", googleUrl("auto", "fr", "hello")]);
const warning = "Auto Translate changed the spoiler markers. Keeping the original message.";
for (const [label, draft, reply] of [
    ["lost both markers", "the ||answer||", "la reponse"],
    ["lost one bar", "the ||answer||", "la ||reponse|"],
    ["separated bars", "the ||answer||", "la | |reponse| |"],
    ["one of two lost", "||one|| and ||two||", "||un|| et deux"],
    ["moved into code", "||one||", "`||un||`"],
    ["unexpected spoiler", "one", "||un||"],
]) {
    const outgoing = { content: draft };
    reset(); answers.push(google("en", reply));
    const failed = await run(Translate.onBeforeMessageSend("1", outgoing));
    check("Auto Translate: " + label, [outgoing.content, failed, toasts, requests.map(r => r.url)],
        [draft, { threw: warning }, [[warning, 2]], [googleUrl("auto", "fr", draft)]]);
}
const order = { content: "||one|| and ||two||" };
reset(); answers.push(google("en", "||deux|| et ||un||"));
await Translate.onBeforeMessageSend("1", order);
check("Auto Translate accepts reordered closed spoilers", [order.content, toasts], ["||deux|| et ||un||", []]);

// ---- translations that no longer fit
const text = (id, content) => ({ id, channel_id: "1", content });
const drawn = m => { const a = Translate.renderMessageAccessory({ message: m }); const out = a && typeof a.type === "function" ? a.type(a.props) : a; return out ? JSON.stringify(out) : ""; };
const item = m => { const kids = [{ type: "MenuItem", props: { id: "copy-text" } }]; Translate.contextMenus.message(kids, { message: m }); return kids[1].props; };
const out = [];
const direct = globalThis.fetch;
globalThis.fetch = () => new Promise(done => out.push(t => done({ ok: true, status: 200, json: async () => ({ sourceLanguage: "fr", translation: t }) })));
const m = text("60", "un");
let clicked = item(m).action();
out.shift()("one"); await clicked;
check("a translation is shown", drawn(m).includes("one"), true);
check("after an edit it isn't", drawn(text("60", "deux")), "");

// Vencord's Parser.parse: a translation reads as Discord shows a message, not as it is typed.
const typed = { ...text("63", "fois <t:1798847252:d> **un**") };
clicked = item(typed).action();
out.shift()("times <t:1798847252:d> <:hi:123> **one**"); await clicked;
check("timestamps, emoji and bold in a translation aren't shown as typed",
    ["times ", ":hi:", "one", "<t:", "<:hi", "**"].map(t => drawn(typed).includes(t)), [true, true, true, false, false, false]);
const secret = text("64", "mot ||cache||");
clicked = item(secret).action();
out.shift()("word ||hidden||"); await clicked;
check("a spoiler in a translation stays closed", ["word", "hidden"].map(t => drawn(secret).includes(t)), [true, false]);
const only = text("65", "||cache||");
clicked = item(only).action();
out.shift()("||hidden||"); await clicked;
check("translating just a spoiler shows its words", ["hidden", "||"].map(t => drawn(only).includes(t)), [true, false]);

// A missing content field is not an edit to an empty caption.
const caption = { ...text("61", "un"), attachments: [{ id: "123", filename: "image.png" }] };
C.storeFeed("MESSAGE_CREATE", caption);
clicked = item(caption).action();
out.shift()("one"); await clicked;
C.storeFeed("MESSAGE_UPDATE", { id: "61", channel_id: "1", pinned: true });
check("an update without the caption keeps its translation", drawn(caption).includes("one"), true);
C.storeFeed("MESSAGE_UPDATE", text("61", ""));
check("deleting the caption hides its translation even on the old row", drawn(caption), "");
check("an ID-only row can't bring the old translation back", drawn({ id: "61" }), "");

C.storeFeed("MESSAGE_UPDATE", text("61", "deux"));
clicked = item(caption).action();
C.storeFeed("MESSAGE_UPDATE", text("61", ""));
out.shift()("two"); await clicked;
check("a reply after the caption was deleted is dropped", drawn({ id: "61" }), "");

const forward = { ...text("62", ""), message_snapshots: [{ message: { content: "trois" } }] };
clicked = item(forward).action();
out.shift()("three"); await clicked;
check("a forwarded message with an empty caption still has text", drawn(forward).includes("three"), true);
check("a row that only has an id still shows a valid translation", drawn({ id: "62" }).includes("three"), true);
check("the row itself can report the empty edit", drawn(text("62", "")), "");

const first = item(m).action(), second = item(m).action();
out[1]("newer"); await second;
out[0]("older"); await first; out.length = 0;
check("two at once, answered the other way round: the later click's", [drawn(m).includes("newer"), drawn(m).includes("older")], [true, false]);
clicked = item(m).action();
Translate.stop();
out.shift()("late"); await clicked;
check("answered after the plugin was turned off: not shown", drawn(m), "");
globalThis.fetch = direct;

done();

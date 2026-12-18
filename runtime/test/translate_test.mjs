// Node test: Translate through the real cinder.js (fetch faked): the requests each service gets,
// how answers and errors come back (toasts), the message menu item, and Auto Translate. The
// expected requests are what Vencord's Translate sends. Run: node test/translate_test.mjs
// (needs tools/npm install).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-translate-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { default as Translate } from ${JSON.stringify(path.join(R, "plugins/translate/index.tsx"))};`,
    `export * as common from "@webpack/common";`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const { URL, URLSearchParams } = await import(pathToFileURL(path.join(R, "js/cinder/url.js")).href);
globalThis.URL = URL; globalThis.URLSearchParams = URLSearchParams;

const stored = new Map(), toasts = [];
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    toast: (message, kind) => { toasts.push([message, kind]); return true; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Translate, common } = await import(pathToFileURL(bundle).href);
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

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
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
check("google error: thrown", await run(Translate.translate("received", "x")), { threw: 'Failed to translate "x" (auto -> en)\n500 ' });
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
check("deepl can't connect: thrown", await run(Translate.translate("received", "x")), { threw: "Failed to connect to DeepL API: Error: offline" });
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
check("native menu: Translate goes after copy-text", native.add.map(it => [it.id, it.after]), [["vc-trans", "copy-text"]]);

reset(); answers.push(google("fr", "hello"));
await c[0].props.children[1].props.action();
const shown = () => JSON.stringify(Translate.renderMessageAccessory({ message: { id: "50" } }));
check("clicking Translate: the translation is shown under the message", shown().includes("hello") && shown().includes("French"), true);
check("menu: still Translate while it is shown (no Hide item)", c[0].props.children[1].props.label, "Translate");
check("forwarded-message previews get no translation", Translate.renderMessageAccessory({ message: { id: "50" }, isMessageSnapshot: true }), null);

// ---- Auto Translate ---------------------------------------------------------------------------
s.sentInput = "auto"; s.sentOutput = "fr";
const msg = { content: "hello" };
await Translate.onBeforeMessageSend("1", msg);
check("Auto Translate off: unchanged", msg.content, "hello");
s.autoTranslate = true;
reset(); answers.push(google("en", "bonjour"));
await Translate.onBeforeMessageSend("1", msg);
check("Auto Translate: sent translated, with the sent languages", [msg.content, requests[0].url], ["bonjour", googleUrl("auto", "fr", "hello")]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

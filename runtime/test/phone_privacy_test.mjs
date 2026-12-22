// What a phone keeps to itself: which settings are secret, whose lines are in the log, and that Translate's
// errors have nothing of a message or a key in them. The native half: platform/ios/Tests/PrivacyTests.swift.
// Run: node test/phone_privacy_test.mjs
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";

const TEXT = "meet me at the old harbour", KEY = "made-up-key:fx";
const asked = [];
const phone = await startPhone({
    plugins: ["translate", "textReplace", "sendTimestamps"],
    settings: { Translate: { service: "deepl", deeplApiKey: KEY } },
    system: { fetch: { start(...args) { asked.push(args); return true; } } },
    client: ["menu.message", "slot.message", "toast", "gateway.events", "message.send"],
});
for (const f of ["menu.message", "slot.message", "toast", "gateway.events", "message.send"]) phone.client.state(f, "yes");
await phone.settle();

const about = name => phone.info.plugins.find(p => p.name === name);
check("the secret settings, by plugin", phone.info.plugins.map(p => p.secrets), [["deeplApiKey", "kagiSession"], [], []]);
check("who saves lists of their own", [about("TextReplace").keeps, about("SendTimestamps").keeps], [true, undefined]);

// A service that repeats what it was sent.
const translate = phone.C.plugins.find(p => p.name === "Translate").translate;
let threw;
const wait = translate("received", TEXT).catch(e => { threw = e.message; });
await phone.settle();
check("the text goes to the service with its key", [asked.length, JSON.stringify(asked[0]).includes(KEY)], [1, true]);
check("and the user was told before", phone.sent.filter(([f]) => f === "toast").map(s => JSON.stringify(s).includes("Translate sends the text to DeepL")), [true]);
phone.host.from(0, "fetch", "done", JSON.stringify([asked[0][0], 500, "", "HTTP/1.1 500", btoa(`${TEXT} ${KEY}`)]));
await phone.settle();
await wait;
check("the error", threw, "Failed to translate (auto -> en): 500");
check("nothing of it in the log or in what Discord's side got", [TEXT, KEY].filter(t => (phone.log.join() + JSON.stringify(phone.sent)).includes(t)), []);

// Whose lines they are.
const lines = f => { const from = phone.log.length; f(); return phone.about.slice(from); };
check("a plugin's own line", lines(() => phone.C.runAs("Translate", () => console.log(TEXT))), ["Translate"]);
check("nobody's", lines(() => console.warn(TEXT)), [""]);
check("a plugin that fails", lines(() => { phone.C.plugins.find(p => p.name === "Translate").stop = () => { throw new Error(TEXT); }; phone.setPlugin("Translate", false); })[0], "Translate");

// Before a reset: no plugin runs, and none starts again.
check("a plugin runs", phone.status("TextReplace").started, true);
globalThis.__phone.stop();
check("all are stopped", ["TextReplace", "SendTimestamps"].map(n => phone.status(n).started), [false, false]);
globalThis.__phone.sync();
check("and stay it", phone.status("TextReplace").started, false);

{   // The runtime of after a reset: a client may still wait for an answer of the one before.
    const p = await startPhone({ plugins: ["translate"], settings: { Translate: { autoTranslate: true } }, system: { fetch: { start: () => true } },
        client: ["menu.message", "slot.message", "toast", "gateway.events", "message.send"] });
    for (const f of ["menu.message", "slot.message", "toast", "gateway.events", "message.send"]) p.client.state(f, "yes");
    await p.settle();
    const send = () => p.client.from("message.send", "message", { kind: "send", channelId: "1", body: { content: TEXT, tts: false } });
    check("answers have numbers", send(), { pending: 1 });
    p.C.laterFrom = 1e6;
    check("that are never used again", send(), { pending: 1e6 + 1 });
}

{   // An error in Discord's engine, and one in the host's own code: the kind and the place, never what it says.
    const p = await startPhone({ system: { "slot.message": { set() { } } }, discord: { "a/b.tsx": () => ({}) } });
    globalThis.__link.send(p.discord.session, "commands", "list", "SECRET {");
    await p.settle();
    const line = p.log.find(l => l.includes("[commands]"));
    ok("Discord's side", /^error \[commands\]list SyntaxError( \d+:\d+)*$/.test(line) && p.failed.join() === "commands", line);
    const e = Object.assign(new TypeError("SECRET"), { stack: "TypeError: SECRET\n    at 12:30\n    at SECRET (SECRET.js:1:2)\n    at f (cinder/rest.js:3:4)" });
    check("the host's own lines", p.C.errorWords(e), "TypeError\n    at js/cinder/rest.js:3");
    ok("nothing else", !p.log.some(l => l.includes("SECRET")));
}

{   // What Swift calls: an error that gets there is written into the phone's log with its text.
    const p = await startPhone({ plugins: ["ignoreActivities"], client: ["activity.hide", "rest"] });
    const why = fn => { try { fn(); return "nothing"; } catch (e) { return `${e}`; } };
    const { C, host } = globalThis.__phone, odd = () => { throw Object.assign(new TypeError("SECRET"), { name: "SECRET" }); };
    check("a call that can't be read", why(() => host.from(p.client.session, "activity.hide", "hides", '{"SECRET')), "Error: SyntaxError, invalid JSON");
    const { hidesActivity, pluginEnabled } = { hidesActivity: C.plugins[0].hidesActivity, pluginEnabled: globalThis.__native.pluginEnabled };
    C.plugins[0].hidesActivity = odd;
    check("a plugin's own mistake", p.client.from("activity.hide", "hides", [{ type: 0, name: "SECRET" }]).hides, [true]);
    C.plugins[0].hidesActivity = hidesActivity;
    const { sync } = C;
    C.sync = odd;
    check("sync, stop", [why(() => globalThis.__phone.sync()), why(() => globalThis.__phone.stop())], ["Error: Error", "Error: Error"]);
    C.sync = sync;
    const { runAs, plugins } = C;
    C.plugins = { find: odd, [Symbol.iterator]: odd };
    check("the list for the settings", why(() => globalThis.__phone.status()), "Error: TypeError, not a function");
    C.plugins = plugins;
    ok("nothing of it in the log", !p.log.some(l => l.includes("SECRET")) && p.log.some(l => /IgnoreActivities: Error, so an activity isn't shown/.test(l)), p.log.join(" | "));
    // The start itself.
    const { source } = globalThis.__link, { start } = await import("../host/phone.mjs");
    globalThis.__link.source = () => 'throw new Error("SECRET")';
    check("a start that fails", why(() => start(p.info)), "Error: Error");
    globalThis.__link.source = source;
}

done();

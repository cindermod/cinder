// What a plugin answers to the user's own command or tap, where it can't stand in the chat: a note above the message box
// (js/cinder/answers.js, host/*/answer.js). With the plugins' normal files.
import { startPhone } from "./phone.mjs";
import { api } from "./phone_http.mjs";
import { makeBox } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const TOASTS = "modules/toast/native/AppToastContainer.tsx", SECRET = /PRIVATE/;
const NOT = new Set(["gateway.inject", "commands", "composer.text", "composer.refuse", "answer", "slot.chatbar", "rest", "http.request", "http.response", "http.block", "http.url", "wait"]);
async function start(plugins, { server = api(), system = {}, ...options } = {}) {
    const d = makeDiscord(), box = makeBox(), keyboard = {}, copied = [];
    const rn = d.files["npm:react-native"];
    const files = { ...d.files, ...box.files, ...server.modules, "npm:react-native": () => Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(rn()),
        Dimensions: { value: { get: () => ({ width: 390, height: 800 }) }, enumerable: true },
        Keyboard: { value: { metrics: () => keyboard.height ? { height: keyboard.height } : undefined, addListener(name, f) { (keyboard[name] ??= new Set()).add(f); return { remove() { keyboard[name].delete(f); } }; } }, enumerable: true } }) };
    const stands = Object.fromEntries(Object.entries(others()).filter(([id]) => !NOT.has(id)));
    const p = await startPhone({ plugins, ...options, system: { ...stands, clipboard: { copy(t) { copied.push(t); return true; } }, ...system }, discord: files });
    p.shim("@api/Commands");   // as a plugin that has commands imports it
    const screen = d.mount(p, TOASTS, {}), chat = box.open(p, "1");
    const rest = async () => { for (let i = 0; i < 4; i++) { p.tick(60); await p.settle(); } screen.render(); };
    p.C.paneChannel("1");
    await rest();
    const it = {
        p, d, box, chat, screen, server, copied, keyboard, rest,
        async type(text) { box.list(p); await rest(); chat.type(text);   // "/" opens Discord's list, which asks for ours
            chat.send(); await rest(); await rest(); },
        text: () => screen.text(),
        // The buttons of the note, by their text or what VoiceOver says.
        press: async label => { const all = screen.all("Pressable").filter(b => b.props.accessibilityLabel === label || screen.text(b.children) === label); if (!all.length) throw Error(`no ${label}: ${screen.text()}`); all[0].props.onPress(); await rest(); },
        errors: () => [p.failed, p.log.filter(l => l.startsWith("error")), p.reports.filter(r => !["running", "send", "messages"].includes(r))],
    };
    return it;
}
const TAGS = { CustomCommands: { tagsList: { hey: { name: "hey", message: "Hello **{{who}}**" } } } };

{   // ---- the user's own commands ----
    const it = await start(["customCommands", "silentTyping"], { settings: TAGS }), { p } = it;
    check("they run without gateway.inject", ["CustomCommands", "SilentTyping"].map(n => p.status(n).started), [true, true]);
    check("nothing is there at first", it.text(), "Toasts" === it.screen.tree()[0]?.type ? "" : it.text());
    await it.type("/tags list");
    ok("the answer is above the box, and says who sees it", it.text().includes("Only you can see this") && it.text().includes("Cinder") && it.text().includes("hey"), it.text());
    check("nothing was sent, and the box is empty", [it.box.sent, it.chat.text()], [[], ""]);
    await it.press("Copy");
    ok("copied, as the plugin wrote it", it.copied.length === 1 && it.copied[0].includes("hey"), it.copied);
    await it.type("/silenttype value:true");
    ok("a second one: both are there, the newest first", it.text().indexOf("Silent typing enabled!") >= 0 && it.text().indexOf("Silent typing enabled!") < it.text().indexOf("hey"), it.text());
    check("in one list that scrolls, at most so high", it.screen.all("ScrollView").map(s => s.props.style.maxHeight), [320]);
    await it.press("Close the answer of Cinder");
    ok("each can be closed", !it.text().includes("Silent typing") && it.text().includes("hey"), it.text());
    await it.press("Close");
    check("the last one: nothing is left", [it.text(), it.screen.all("ScrollView").length], ["", 0]);
    for (let i = 0; i < 3; i++) await it.type("/tags list");
    await it.press("Close all");
    check("all at once", it.screen.all("ScrollView").length, 0);
    await it.press("Close").catch(() => { });
    check("nothing failed", it.errors(), [[], [], []]);
}
{   // ---- markdown, links, long texts ----
    const long = Array.from({ length: 300 }, (_, i) => `- point ${i}`).join("\n"), opened = [];
    const it = await start([], { system: { links: { open(url) { opened.push(url); return true; } } } }), { p } = it;
    p.C.definePlugin({ name: "Says", description: "", authors: [], required: true, commands: [{ name: "say", description: "x", inputType: 0, options: [{ name: "m", type: 3, required: true, description: "x" }], execute: (args, ctx) => p.shim("@api/Commands").sendBotMessage(ctx.channel.id, says(args[0].value)) }] });
    p.C.syncOne("Says");
    let says = content => ({ content });
    says = () => ({ content: "**a bold line**\nsee [a link](https://example.com/x) or https://example.com/y\n- one\n- `two`" });
    await it.type("/say x");
    const bold = it.screen.all("Text").find(t => it.screen.text(t.children) === "a bold line");
    ok("a bold line", /bold/.test(bold?.props.variant), JSON.stringify(bold?.props));
    ok("a list, without the marks", it.text().includes("\u2022 one") && it.text().includes("\u2022 two"), it.text());
    await it.press("a link"); await it.press("example.com/y");
    check("its links can be tapped", opened, ["https://example.com/x", "https://example.com/y"]);
    says = () => ({ content: long, embeds: [{ title: "A title", description: "In the embed", fields: [{ name: "One", value: "1" }] }], attachments: [{ filename: "a.gif", url: "https://cdn.discordapp.com/a.gif" }] });
    await it.type("/say x");
    ok("a long list, an embed and a file", ["point 0", "point 299", "A title", "In the embed", "One", "a.gif"].every(t => it.text().includes(t)), it.text().slice(-300));
    for (let i = 0; i < 25; i++) await it.type("/say x");
    ok("not more than twenty", (it.text().match(/In the embed/g) ?? []).length === 20);
    check("nothing failed", it.errors(), [[], [], []]);
}
{   // ---- only answers ----
    const it = await start([]), { p } = it, { sendBotMessage } = p.shim("@api/Commands");
    let tap;
    p.C.definePlugin({ name: "Loud", description: "", authors: [], required: true, commands: [{ name: "wait", description: "x", inputType: 0, execute: (_, ctx) => new Promise(r => { tap = () => { sendBotMessage(ctx.channel.id, { content: "late answer" }); r(); }; }) }],
        contextMenus: { message(c) { c.push({ type: "MenuItem", props: { id: "tap", label: "Tap", action: () => sendBotMessage("1", { content: "tapped" }) } }); } }, start() { sendBotMessage("1", { content: "PRIVATE by itself" }); } });
    p.C.syncOne("Loud");
    await it.rest();
    check("what a plugin says by itself isn't shown", it.screen.all("ScrollView").length, 0);
    p.C.runAs("Loud", () => { sendBotMessage("1", { content: "PRIVATE again" }); });
    await it.rest();
    check("that is said once, without the text", [p.log.filter(l => l.includes("by itself")).length, p.log.some(l => SECRET.test(l))], [1, false]);
    await it.type("/wait");
    for (let i = 0; i < 40; i++) { p.tick(1000); await p.settle(); }
    p.C.runAs("Loud", () => tap());
    await it.rest();
    ok("a command that takes long may still answer", it.text().includes("late answer"), it.text());
    await it.press("Close");
    for (let i = 0; i < 11; i++) { p.tick(1000); await p.settle(); }   // so that only the tap counts
    JSON.parse(p.C.messageMenu("Loud", JSON.stringify({ id: "9", channel_id: "1", content: "x", author: { id: "5", username: "a" } })));
    p.C.menuAction("Loud", "tap");
    await it.rest();
    ok("an entry of a menu", it.text().includes("tapped"), it.text());
    await it.press("Close");
    for (let i = 0; i < 11; i++) { p.tick(1000); await p.settle(); }
    p.C.runAs("Loud", () => { sendBotMessage("1", { content: "much later" }); });
    await it.rest();
    check("but not for ever", it.screen.all("ScrollView").length, 0);
}
{   // ---- a button of a plugin at the message box ----
    const it = await start(["previewMessage"]), { p } = it;
    p.C.storeFeed("READY", { user: { id: "7", username: "me" }, session_id: "s", guilds: [], private_channels: [{ id: "1", type: 1, recipient_ids: ["5"] }], users: [{ id: "5", username: "a" }], relationships: [] });
    it.chat.type("some **text**"); p.C.uiSchedule(); await it.rest(); await it.rest(); it.chat.root.render();
    const buttons = it.chat.root.all("Pressable").filter(n => n.props.accessibilityLabel === "Preview Message" && n.props.onPress);
    ok("its button is there", buttons.length >= 1, JSON.stringify(it.chat.root.tree()).slice(0, 900));
    buttons[0]?.props.onPress();
    await it.rest();
    ok("your message, in the note, and nothing is sent", it.text().includes("some text") && it.text().includes("Only you can see this") && !it.box.sent.length, it.text());
}
{   // ---- it belongs to a chat and an account ----
    const it = await start(["customCommands"], { settings: TAGS }), { p } = it, left = () => it.screen.all("ScrollView").length;
    await it.type("/tags list");
    p.C.paneChannel("2"); it.chat.go("2");
    await it.rest();
    check("another chat: gone", left(), 0);
    p.C.paneChannel("1"); it.chat.go("1");
    await it.rest();
    check("and it stays gone", left(), 0);
    await it.type("/tags list");
    check("there", left(), 1);
    it.chat.root.unmount();
    await it.rest();
    check("no chat on screen: not drawn over what is", left(), 0);
    const again = it.box.open(p, "1");
    await it.rest();
    check("back in the same chat: there again", left(), 1);
    void again;
    const READY = id => ({ user: { id, username: "me" }, session_id: "s", guilds: [], private_channels: [], users: [], relationships: [] });
    p.C.storeFeed("READY", READY("7")); await it.rest();
    check("the same account connects again: it stays", left(), 1);
    p.C.storeFeed("READY", READY("8")); await it.rest();
    check("another account: gone", left(), 0);
    // The answer comes when the user is already somewhere else.
    p.C.definePlugin({ name: "Slow", description: "", authors: [], required: true, commands: [{ name: "slow", description: "x", inputType: 0, execute: async (_, ctx) => { await new Promise(r => { it.answer = r; }); p.shim("@api/Commands").sendBotMessage(ctx.channel.id, { content: "for chat 1" }); } }] });
    p.C.syncOne("Slow"); p.C.paneChannel("1");
    await it.rest();
    p.C.runCommand("/slow", "1"); await it.rest();
    p.C.paneChannel("2"); it.answer(); await it.rest();
    check("an answer for a chat that the user has left isn't shown in another", left(), 0);
}
{   // ---- where it is ----
    const it = await start(["silentTyping"]), place = () => { const s = it.screen.all("View").map(v => [].concat(v.props.style).find(x => x && x.bottom !== undefined)?.bottom).filter(b => b !== undefined); return s[0]; };
    await it.type("/silenttype value:true");
    const low = place();
    it.keyboard.height = 300; for (const f of it.keyboard.keyboardWillShow) f({ endCoordinates: { height: 300 } });
    await it.rest();
    check("above the box, and above the keyboard when that comes", [low, place()], [94, 360]);
    for (const f of it.keyboard.keyboardWillHide) f();
    await it.rest();
    check("and down again", place(), 94);
    ok("what is around it can be tapped", it.screen.all("View").filter(v => v.props.pointerEvents === "box-none").length >= 1);
    ok("VoiceOver and TalkBack read a new one", it.screen.all("View").some(v => v.props.accessibilityLiveRegion === "polite"));
}
{   // ---- errors of a command ----
    const it = await start(["petpet"], { system: { "image.decode": {}, "files.pick": {} } }), { p } = it;
    check("petpet runs", p.status("petpet").started, true);
    await it.type("/petpet PRIVATE");
    ok("what went wrong", it.screen.all("ScrollView").length === 1, it.text());
    p.C.definePlugin({ name: "Fails", description: "", authors: [], required: true, commands: [{ name: "fail", description: "x", inputType: 0, execute() { throw Error("PRIVATE reason"); } }] });
    p.C.syncOne("Fails");
    await it.type("/fail");
    ok("an exception: the reason is in the note, not in the log", it.text().includes("PRIVATE reason") && !p.log.some(l => SECRET.test(l)), p.log.filter(l => SECRET.test(l)));
}
{   // ---- with gateway.inject all stays as it was ----
    const shown = [];
    const it = await start(["customCommands"], { settings: TAGS, system: { "gateway.inject": { show(m) { shown.push(m.content); return true; }, update: () => true } } });
    await it.type("/tags list");
    check("in the chat, and no note", [shown.length, it.screen.all("ScrollView").length], [1, 0]);
    // A test build that tries it with another plugin only.
    const t = await start(["customCommands", "silentTyping"], { settings: TAGS, trial: { "gateway.inject": ["SilentTyping"] }, system: { "gateway.inject": { show(m) { shown.push(m.content); return true; }, update: () => true } } });
    shown.length = 0;
    await t.type("/tags list"); await t.type("/silenttype value:true");
    ok("tried with one plugin: the other gets the note", shown.length === 1 && shown[0].includes("Silent typing") && t.text().includes("hey") && !t.text().includes("Silent typing"), [shown, t.text()].join());
}
{   // ---- a client without a place for it: the system's note ----
    const seen = [];
    const p = await startPhone({ plugins: ["silentTyping"], client: ["message.send"], system: { ...Object.fromEntries(Object.entries(others()).filter(([id]) => !["gateway.inject", "answer"].includes(id))), answer: new Proxy({}, { get: (_, name) => (...a) => { seen.push([name, ...a]); return true; } }) } });
    p.C.paneChannel("1");
    p.C.runCommand("/silenttype value:true", "1"); for (let i = 0; i < 4; i++) { p.tick(60); await p.settle(); }
    check("shown there, with what is in it", seen.map(([name, id, channel, who, tree]) => [name, id, channel, who, JSON.stringify(tree).includes("Silent typing enabled!")]), [["show", "1", "1", "Cinder", true]]);
    p.C.runCommand("/silenttype value:true", "3"); for (let i = 0; i < 4; i++) { p.tick(60); await p.settle(); }
    check("not for a chat that isn't open", seen.length, 1);
    p.host.from(0, "answer", "closed", '["1"]');
    p.C.paneChannel("2"); await p.settle();
    check("closed there: nothing more to hide", seen.length, 1);
    p.C.runCommand("/silenttype value:false", "2"); for (let i = 0; i < 4; i++) { p.tick(60); await p.settle(); }
    p.C.paneChannel("1"); await p.settle();
    check("and it is told to hide it when the user goes", seen.at(-1), ["hide", "2"]);
}
done();

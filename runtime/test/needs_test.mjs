// Node test: what the build for phones finds out from a plugin's file (host/needs.mjs, host/build.mjs). The plugins
// here are written into a folder of their own, as somebody would who has never seen host/, and nothing is told
// about them anywhere.
// Run: node runtime/test/needs_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, check, done, ok } from "./harness.mjs";
import { startPhone } from "./phone.mjs";
import { contract, decided, folders, reactNative, runtime } from "../host/build.mjs";
import { IMPORTS } from "../host/needs.mjs";

const tmp = fs.mkdtempSync(path.join(R, "out-needs-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
let count = 0;
// A plugin file, with files next to it. Returns its folder for runtime() and startPhone().
function write(source, more = {}) {
    const dir = path.join(tmp, `p${++count}`);
    for (const [name, text] of Object.entries({ "index.tsx": source, ...more })) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
    return path.relative(path.join(R, "plugins"), dir).replaceAll("\\", "/");
}
const plugin = (fields, imports = "", name = `P${count + 1}`) => `import definePlugin, { OptionType } from "@utils/types"; import { definePluginSettings } from "@api/Settings"; ${imports}
    export default definePlugin({ name: "${name}", description: "What it does", authors: [{ name: "Somebody" }], ${fields} });`;
const describe = async (source, more) => { const { info, modules } = await runtime([write(source, more)]); return { ...info.plugins[0], modules }; };
const needs = async (...a) => { const p = await describe(...a); return [p.needs, p.also.sort()]; };
const fails = async source => { try { await runtime([write(source)]); return "built"; } catch (e) { return e.message.replace(/^.*p\d+: /, ""); } };

{   // ---- a whole plugin, only its file: built, listed, switched on, works, stops and comes back ----
    const file = plugin(`settings, tags: ["Chat"],
        onBeforeMessageSend(_channel, message) { message.content = settings.store.label + ": " + message.content; },
        contextMenus: { message(children) { children.push(Menu.MenuItem({ id: "x", label: "Copy", action: () => copyWithToast("x") })); } }`,
    `import { Menu } from "@webpack/common"; import { copyWithToast } from "@utils/clipboard";
     const settings = definePluginSettings({ label: { type: OptionType.SELECT, description: "Which label", options: [{ label: "A note", value: "Note", default: true }, { label: "A question", value: "Question" }] } });`, "Labels");
    const folder = write(file);
    const p = await startPhone({ plugins: [folder], settings: { Labels: { label: "Question" } }, client: ["message.send", "menu.message"] });
    const [about] = p.info.plugins;
    check("name, description and authors", [about.name, about.description, about.authors], ["Labels", "What it does", ["Somebody"]]);
    check("a select's values are its options, as the plugin wrote them", about.options, [{ key: "label", type: 4, description: "Which label", default: "Note", options: [{ label: "A note", value: "Note" }, { label: "A question", value: "Question" }] }]);
    check("one of its two ways in is enough, the rest it only uses", [about.needs, about.also], [[["message.send", "menu.message"]], ["clipboard", "toast"]]);
    const send = () => p.client.from("message.send", "message", { kind: "send", channelId: "1", body: { content: "hi" } })?.body?.content;
    p.client.state("message.send", "yes");
    check("the saved value counts", [p.status("Labels").started, send()], [true, "Question: hi"]);
    p.client.state("message.send", "missing");
    check("one way in left: on, and its page says what is missing", [p.status("Labels").started, p.status("Labels").missing, p.status("Labels").without.includes("message.send")], [true, [], true]);
    p.client.state("menu.message", "missing");
    check("none left: off, with both", [p.status("Labels").state, p.status("Labels").started, p.status("Labels").missing], ["no", false, ["message.send", "menu.message"]]);
    p.client.state("message.send", "yes");
    check("back, with its setting", [p.status("Labels").started, send()], [true, "Question: hi"]);
}
{   // ---- the file changes: nothing old stays ----
    const folder = write(plugin(`contextMenus: { message() { } }`, "", "Changing"));
    const look = async () => { const p = (await runtime([folder])).info.plugins[0]; return [p.name, p.needs]; };
    check("before", await look(), ["Changing", ["menu.message"]]);
    fs.writeFileSync(path.join(R, "plugins", folder, "index.tsx"), plugin(`commands: [{ name: "x", execute() { } }]`, "", "Changed"));
    check("after", await look(), ["Changed", ["commands"]]);
}
{   // ---- what is found ----
    check("start() with something in it starts it, whatever is missing", await needs(plugin(`start() { showToast("x"); }, flux: { MESSAGE_CREATE() { } }`, `import { showToast } from "@webpack/common";`)), [[], ["gateway.events", "toast"]]);
    check("the empty start() of a new plugin doesn't", (await needs(plugin(`start() { }, stop() { }, onBeforeMessageSend() { }`)))[0], ["message.send"]);
    // However it is written, and the same for what runs (js/cinder.js) as for what the settings say.
    for (const [how, start] of Object.entries({ "start() {}": "start() { }", "an arrow": "start: () => {}", "a function": "start: function () { }", "async": "async start() { }", "an async arrow": "start: async () => { }", "only a comment": "start() { /* nothing yet */ }" })) {
        const p = await startPhone({ plugins: [write(plugin(`${start}, contextMenus: { message() { } }`, "", "Empty"))], client: ["message.send"] });
        check(`empty, ${how}: off without menus`, [p.info.plugins[0].needs, p.status("Empty").state, p.status("Empty").started, p.C.host.usable(p.C.plugins.find(x => x.name === "Empty") ?? { name: "Empty" })], [["menu.message"], "no", false, false]);
    }
    for (const [how, start] of Object.entries({ "start()": "start() { this.on = 1; }", "an arrow": "start: () => { globalThis.on = 1; }", "an arrow without braces": "start: () => showToast(\"x\")", "async": "async start() { await 1; this.on = 1; }" })) {
        const p = await startPhone({ plugins: [write(plugin(`${start}, contextMenus: { message() { } }`, `import { showToast } from "@webpack/common";`, "Full"))], client: ["toast"] });
        check(`something in it, ${how}: on without menus`, [p.info.plugins[0].needs, p.status("Full").state, p.status("Full").started], [[], "yes", true]);
    }
    check("requires", await needs(plugin(`requires: ["message.send"], start() { addMessagePreSendListener(() => { }); }`, `import { addMessagePreSendListener } from "@api/MessageEvents";`)), [["message.send"], []]);
    const oneOf = `requires: ["rest", ["menu.user", "menu.guild"]], start() { console.log(1); }, contextMenus: { "user-context"() { }, "guild-context"() { } }`;
    check("requires one of several", await needs(plugin(oneOf)), [["rest", ["menu.user", "menu.guild"]], []]);
    check("a list with one in it is that one", await needs(plugin(`requires: [["rest"]], start() { console.log(1); }`)), [["rest"], []]);
    check("without a start(): what starts it isn't asked for twice", await needs(plugin(oneOf.replace("start() { console.log(1); },", ""))), [["rest", ["menu.user", "menu.guild"]], []]);
    check("one of fewer than start it is enough as well", await needs(plugin(`requires: [["menu.user", "menu.guild"]], contextMenus: { "user-context"() { }, "guild-context"() { }, message() { } }`)), [[["menu.user", "menu.guild"]], ["menu.message"]]);
    check("one that starts nothing doesn't replace what does", await needs(plugin(`requires: [["rest", "menu.user"]], contextMenus: { "user-context"() { } }`)), [[["rest", "menu.user"], "menu.user"], []]);
    {
        const state = async (features, source = oneOf) => {
            const p = await startPhone({ plugins: [write(plugin(source, "", "Several"))], client: features });
            for (const f of features) p.client.state(f, "yes");
            const { state, started, missing, without } = p.status("Several");
            return [state, started, missing, without];
        };
        check("both are there", await state(["rest", "menu.user", "menu.guild"]), ["yes", true, [], []]);
        check("one of them is enough, the other has a line", [await state(["rest", "menu.user"]), await state(["rest", "menu.guild"])], [["yes", true, [], ["menu.guild"]], ["yes", true, [], ["menu.user"]]]);
        check("none: off, with a name for each", await state(["rest"]), ["no", false, ["menu.user", "menu.guild"], []]);
        check("the other one that it requires isn't there", await state(["menu.user"]), ["no", false, ["rest"], ["menu.guild"]]);
        check("nothing at all: each name once", await state(["toast"], oneOf.replace(`["rest", [`, `["rest", ["rest", "menu.user"], [`)), ["no", false, ["rest", "menu.user", "menu.guild"], []]);
    }
    check("an import that isn't used doesn't count", await needs(plugin(`contextMenus: { "user-context"() { } }`, `import { openModal } from "@utils/modal"; import { showToast } from "@webpack/common";`)), [["menu.user"], []]);
    check("under another name, from a file next to it, and through a whole module", await needs(plugin(`contextMenus: { "user-context"() { go(); all.RestAPI.get({ url: "/x" }); } }`, `import { go } from "./more"; import * as all from "@webpack/common";`), { "more.ts": `import { showNotification as tell } from "@api/Notifications"; import { UserStore } from "@webpack/common"; export const go = () => { tell({}); UserStore.getUser("1"); fetch("https://example.com"); __native.copy("x"); };` }),
        [["menu.user"], ["clipboard", "fetch", "gateway.events", "notify", "rest"]]);
    check("a part of something imported", (await needs(plugin(`contextMenus: { message() { FluxDispatcher.dispatch({ type: "X" }); MessageActions.jumpToMessage({}); } }`, `import { FluxDispatcher, MessageActions } from "@webpack/common";`)))[1], ["gateway.inject", "navigate"]);
    check("what it asks the host about itself isn't missing", (await needs(plugin(`contextMenus: { message() { if (hostHas("toast")) showToast("x"); } }`, `import { hostHas } from "cinder/host"; import { showToast } from "@webpack/common";`)))[1], []);
    check("texts and regular expressions are no calls", (await needs(plugin(`tags: ["fetch()", 'open("x")', \`fetch(\${1})\`], find: [/fetch\\("/, /["']open\\(/g], description2: "it's __native.copy(x)", contextMenus: { message() { return <b title="window.open()">fetch() and open()</b>; } }`)))[1], []);
    check("a real call next to such texts, and inside a template", (await needs(plugin(`contextMenus: { message() { const quote = /"/; const a = "/"; fetch(a); return \`\${open("https://example.com")} fetch\`; } }`)))[1], ["fetch", "links"]);
    check("a method called fetch or open isn't the global one", (await needs(plugin(`contextMenus: { message() { this.fetch(); this.open("x"); } }`)))[1], []);
    check("listeners with their kind", (await needs(plugin(`start() { addHttpInterceptor("block", "POST /science", () => true); addContextMenuPatch("guild-context", () => { }); }`, `import { addHttpInterceptor } from "@api/Http"; import { addContextMenuPatch } from "@api/ContextMenu";`)))[1], ["http.block", "menu.guild"]);
    check("its own part of the settings", (await needs(plugin(`settings: definePluginSettings({ a: { type: OptionType.COMPONENT, component: () => null } }), contextMenus: { message() { } }`)))[1], ["settings.component"]);
    check("a request for a message is message.send's", (await needs(plugin(`httpRequest: { "POST /channels/:id/messages"() { } }`)))[0], ["message.send"]);
    {   // and it runs with message.send alone
        const p = await startPhone({ plugins: [write(plugin(`httpRequest: { "POST /channels/:id/messages"(body) { return { ...body, content: body.content + "!" }; } }`, "", "Raw"))], client: ["message.send"] });
        p.client.state("message.send", "yes");
        const out = p.client.from("message.send", "message", { kind: "send", channelId: "1", body: { content: "hi" } });
        check("its handler runs without http.request", [p.status("Raw").state, p.status("Raw").started, out?.body?.content], ["yes", true, "hi!"]);
    }
    check("a choice needs its place in Discord", (await needs(plugin(`choices: { "gifs.tap": "insert" }`)))[0], ["hook.gifPicker"]);
    check("two choices in one place", (await needs(plugin(`choices: { "forums.layout": "list", "forums.order": "created" }`)))[0], ["hook.forumDefaults"]);
}
{   // ---- C++ next to it ----
    const cpp = { "native.cpp": "" };
    check("nothing but C++: not here", (await needs(plugin(""), cpp))[0], ["cpp"]);
    check("a choice takes its place, and its start() is for the C++", (await needs(plugin(`start() { VencordNative.pluginHelpers.X.go(); }, flux: { MESSAGE_CREATE() { } }, choices: { "gifs.tap": "insert" }`), cpp))[0], ["hook.gifPicker"]);
    check("its start() is for the C++, so it isn't what starts it here", (await needs(plugin(`start() { VencordNative.pluginHelpers.X.go(); }, flux: { MESSAGE_CREATE() { } }`), cpp))[0], ["gateway.events"]);
    {   // js/cinder.js alone would say that start() can start it. On a phone the build's answer is the only one.
        const p = await startPhone({ plugins: [write(plugin(`start() { this.on = 1; }, choices: { "gifs.tap": "insert" }`, "", "One"), cpp)], client: ["choices"] });
        p.shim(`plugin:${p.info.plugins[0].folder}`);
        const made = p.C.plugins.find(x => x.name === "One");
        check("one answer for the settings and for what runs", [p.status("One").state, p.C.host.usable(made), p.C.isEnabled(made)], ["no", false, false]);
        check("a plugin the build doesn't know: cinder.js decides", p.C.host.usable({ name: "Unknown", start() { this.on = 1; } }), true);
    }
    const own = call => plugin(`contextMenus: { message() { ${call} } }`, `const Native = VencordNative.pluginHelpers.X as any;`);
    check("it calls its C++", (await needs(own("Native.go();"), cpp))[0], ["cpp", "menu.message"]);
    check("it asks first whether that is there", [(await needs(own("Native?.go();"), cpp))[0], (await needs(own("Native.go?.();"), cpp))[0]], [["menu.message"], ["menu.message"]]);
    check("a feature does here what its C++ does (helpers in features/speech.js)", (await needs(plugin(`flux: { MESSAGE_CREATE() { Native.speak("x"); } }`, `const Native = VencordNative.pluginHelpers.VcNarrator as any;`, "VcNarrator"), cpp))[0], ["speech"]);
    const p = await startPhone({ plugins: [write(plugin("", "", "OnlyCpp"), cpp)], client: [] });
    check("its page says so", [p.status("OnlyCpp").state, p.info.names[p.status("OnlyCpp").missing[0]]], ["no", "the part of it that is written in C++"]);
}
{   // ---- one that protects something ----
    const guard = await describe(plugin(`protects: ["file names", "message text"], httpRequest: { "POST /channels/:id/messages"() { }, "POST /channels/:id/attachments"() { } }, chatBarButton: { icon: () => null, render: () => null }`, "", "Guard"));
    check("needs everything it does that with", [guard.needs, guard.protects, guard.holds], [["message.send", "http.request"], ["file names", "message text"], { "message.send": ["POST /channels/:id/messages"], "http.request": ["POST /channels/:id/attachments"] }]);
    const files = await describe(plugin(`protects: ["file names"], httpRequest: { "POST /channels/:id/messages"() { }, "POST /channels/:id/attachments"() { } }`, "", "Files"));
    check("files get their name in the upload, so message.send may be missing", [files.needs, files.also.includes("message.send")], [["http.request"], true]);
    check("a word that isn't there", await fails(plugin(`protects: ["names"], httpRequest: { "POST /channels/:id/attachments"() { } }`, "", "X")), 'X: protects "names", which contract.json doesn\'t have');
    const script = await reactNative([guard, { name: "Other", needs: [] }]);
    ok("Discord's side is told, before any plugin runs", script.includes('"Guard"') && script.includes("/attachments") && !script.includes('"Other"'));
}
{   // ---- mistakes in a plugin stop the build and say what is wrong ----
    check("choices instead of options in a setting", await fails(plugin(`settings: definePluginSettings({ a: { type: OptionType.SELECT, description: "", choices: [{ label: "A", value: 1 }] } })`)), 'the setting "a" is a select without options: [{ label, value }]');
    check("the same in a hidden setting", await fails(plugin(`settings: definePluginSettings({ a: { type: OptionType.SELECT, description: "", hidden: true, choices: [{ label: "A", value: 1 }] } })`)), 'the setting "a" is a select without options: [{ label, value }]');
    check("a feature that doesn't exist", await fails(plugin(`requires: ["message.sent"]`)), 'there is no feature "message.sent" to require (docs/host-contract.md, "All features")');
    check("one that doesn't exist among several", await fails(plugin(`requires: [["rest", "menu.server"]]`)), 'there is no feature "menu.server" to require (docs/host-contract.md, "All features")');
    check("one of none", await fails(plugin(`requires: ["rest", []]`)), "requires has an empty list in it, and one of none can never be there");
    check("a list in a list in the list", await fails(plugin(`requires: [[["rest"]]]`)), 'there is no feature ["rest"] to require (docs/host-contract.md, "All features")');
    check("no name, and no list", [await fails(plugin(`requires: [5]`)), await fails(plugin(`requires: "rest"`))], ['there is no feature 5 to require (docs/host-contract.md, "All features")', "requires must be a list"]);
    check("a choice that doesn't exist", await fails(plugin(`choices: { "gifs.size": 3 }`)), 'there is no choice "gifs.size" (docs/host-contract.md, "Choices")');
}
{   // ---- the plugins there are ----
    const { info, modules } = await runtime(folders);
    check("every plugin is in the list", info.plugins.map(p => p.folder).sort(), folders.slice().sort());
    const out = info.plugins.filter(p => p.leftOut);
    check("only those we decided to are left out, with the reason", out.map(p => [p.folder, p.leftOut]).sort(), Object.entries({ ...decided.leftOut, ...decided.offLimits }).sort());
    check("and they aren't in the app", info.plugins.filter(p => !!modules[`plugin:${p.folder}`] === !!p.leftOut).map(p => p.folder), []);
    const ids = new Set([...info.features, ...contract.closed.map(f => f.id)]);
    check("only features there are", info.plugins.flatMap(p => [...p.needs.flat(), ...p.also].filter(f => !ids.has(f))), []);
    const need = Object.fromEntries(info.plugins.map(p => [p.folder, p.needs]));
    // Those that have more than one way to do their work: one of them is enough, and without any they are off.
    const several = {
        reviewDB: [[["menu.user"], ["menu.guild"]], ["rest", "gateway.events"]],
        platformIndicators: [[["text.messageHeader"], ["text.memberRow"], ["text.dmRow"], ["http.response"]], ["gateway.events"]],
        showConnections: [[["menu.message", "http.response"], ["menu.message", "rest"]], ["menu.message"], ["http.response", "rest"]],
        accountPanelServerProfile: [[["menu.element"], ["menu.user"]], ["gateway.events"]],
        betterFormatting: [[["message.send"]], ["composer.text", "slot.chatbar"]],
    };
    for (const [folder, [enough, ...not]] of Object.entries(several)) {
        const state = async features => {
            const p = await startPhone({ plugins: [folder], client: features }), { name } = p.info.plugins[0];
            for (const f of features) p.client.state(f, "yes");
            return p.status(name).state;
        };
        const each = async lists => { const out = []; for (const l of lists) out.push(await state(l)); return out; };
        check(`${folder}: with any of these it runs`, await each(enough), enough.map(() => "yes"));
        check(`${folder}: with none of them it is off`, await each(not), not.map(() => "no"));
    }
    check("some of them", ["quickMention", "gifPaste", "betterSessions", "customRPC", "silentTyping", "noTrack", "noMaskedUrlPaste", "vcNarrator"].map(f => need[f]),
        [["composer.text", "menu.message"], ["hook.gifPicker"], ["signin"], ["activity.own"], ["http.block"], ["http.block", "http.request"], ["cpp"], ["speech"]]);
    const phone = await startPhone({ plugins: ["fakeNitro", "alwaysTrust"], client: [] });
    check("one that is left out can't be on, whatever is saved", [phone.status("FakeNitro").state, phone.status("FakeNitro").started], ["never", false]);
    // Paid features, Discord's rollout and other people's DRM.
    for (const f of ["fakeNitro", "fakeProfileThemes", "clientTheme", "experiments", "spotifyCrack"]) ok(`${f} isn't on phones`, decided.offLimits[f] && !modules[`plugin:${f}`]);
    ok("each reason is a sentence", Object.values(decided).every(list => Object.values(list).every(t => /^[A-Z].{10,}\.$/.test(t))));
}
{   // ---- IMPORTS: the modules in js/ have these names, and one that calls something of the host is in it ----
    const text = f => fs.readFileSync(path.join(R, "js", `${f}.js`), "utf8");
    const exported = f => new Set([...text(f).matchAll(/^export (?:async )?(?:const|let|function|class) (\w+)/gm)].map(m => m[1]).concat([...text(f).matchAll(/^export \{([^}]*)\}/gm)].flatMap(m => m[1].split(",").map(s => s.trim().split(" as ").pop()).filter(Boolean))));
    const wrong = [];
    for (const [module, names] of Object.entries(IMPORTS)) {
        const has = exported(module);
        for (const n of Object.keys(names).join(" ").split(" ").map(n => n.split(".")[0])) if (n[0] === "*" ? ![...has].some(x => x.endsWith(n.slice(1))) : !has.has(n)) wrong.push(`${module} has no ${n}`);
        for (const f of Object.values(names).join(" ").split(" ")) if (!contract.features.some(x => x.id === f)) wrong.push(`${module}: no feature ${f}`);
    }
    check("only names there are", wrong, []);
    // What these do with the host isn't something a plugin asked for: the stores keep themselves up to date.
    const OWN = { "cinder/stores": "redraw composer.text", "cinder/ui": "settings.component image.inline", "@api/MessageEvents": "wait", "@api/Notifications": "toast", "@api/MessageAccessories": "settings.component", "@api/MemberListDecorators": "redraw", "@api/MessageDecorations": "redraw", "@webpack/common": "", "@api/Gateway": "" };
    const missing = [];
    for (const f of fs.readdirSync(path.join(R, "js"), { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => f.includes("/") && f.endsWith(".js")).map(f => f.slice(0, -3))) {
        const listed = `${Object.values(IMPORTS[f] ?? {}).join(" ")} ${OWN[f] ?? ""}`.split(" ");
        for (const { id, functions } of contract.features) if (id !== "core" && functions.some(n => new RegExp(`(?:\\bN|__native)\\??\\.${n}\\b`).test(text(f))) && !listed.includes(id)
            && !(f === "@api/Http" && id === "gateway.rewrite")) missing.push(`${f} uses ${id}`);
    }
    check("a module that uses the host says so in IMPORTS", missing, []);
}
done();

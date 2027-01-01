// What a plugin of the user's gets for a part of Vencord's that Cinder doesn't have (js/cinder/standin.js) and for `document`
// (js/cinder/page.js): it can be named, and using it says so in words. It must not get into a message, a request, a setting or
// a picture of Cinder's own. test/stand_ins_test.cpp has which imports get one, test/translate_test.cpp the import itself.
// Run: node runtime/test/stand_in_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const settings = new Map([["Cinder.welcomeSeen", "true"]]), logged = [], asked = [], cuts = [], requests = [], slots = new Map(), toasts = [], opened = [];
let clock = 1000;
const C = bootCinder({
    now: () => clock,
    log: (level, text) => { if (level === "error" || level === "warn") logged.push(text); },
    pluginSettings: p => JSON.stringify(Object.fromEntries([...settings].filter(([k]) => k.startsWith(p + ".")).map(([k, v]) => [k.slice(p.length + 1), v]))),
    settingGet: (p, k) => settings.get(`${p}.${k}`), settingSet: (p, k, v) => { settings.set(`${p}.${k}`, v); return true; },
    pluginEnabled: (name, def) => settings.get(name + ".enabled") ?? def,
    toast: text => { toasts.push(text); return true; }, uiSet: (slot, json) => { slots.set(slot, json); },
    modalOpen: key => { opened.push(key); return true; }, composerAtEnter: () => true,
    rest: (...a) => { requests.push(a); return "1"; },
    userPluginCut: (name, text) => { cuts.push([name, text]); return true; },
    userPluginAsked: (name, names, failed) => { asked.push([name, names, !!failed]); },
}, { allowErrors: /./ });
const [{ missingPart, missingNode }, page, ui, common, { addMessagePreSendListener, removeMessagePreSendListener }, { Logger }, boundary, , , { definePluginSettings }, webpack, electron] = await bundle(
    ["cinder/standin", "cinder/page", "cinder/ui", "@webpack/common", "@api/MessageEvents", "@utils/Logger", "@components/ErrorBoundary", "@api/ContextMenu", "@api/ChatButtons", "@api/Settings", "@webpack", "cinder/electron"], { imports: BOOT_IMPORTS });
const { document, window, addEventListener, VencordNative } = globalThis;   // (Cinder's, since they are loaded)
const { h } = C;
const MAIN = "user plugin 1 of 2", short = what => `Cinder doesn't have ${what}.`, lacks = what => `This plugin uses ${what}, which Cinder doesn't have.`;
const why = fn => { try { return ["no error", typeof fn()]; } catch (e) { return e.message; } };
const turn = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(setImmediate); };
// A plugin whose file is run between beginUser and endUser, as core/js.cpp does it.
function load(name, main, make) {
    C.beginUser("{}", "[]", "[]", main);
    C.definePlugin({ name, authors: [], ...make((id, from = "@webpack/common") => missingPart(main, from)(id)) });
    const about = JSON.parse(C.endUser());
    settings.set(name + ".enabled", true);
    return about[0];
}
const since = (list, fn) => { const from = list.length; fn(); return list.slice(from); };

// ---- what it does in the plugin's hands
let part, parts;
const about = load("Asker", MAIN, take => {
    part = take("ColorPicker");
    parts = { part, same: take("ColorPicker"), other: take("MediaEngineStore"), plugin: take("startAll", "@plugins/otherOne"), whole: take("default", "@components/settings/tabs"), list: take("default", "~plugins"), deep: part.Item.Title };
    // Files read into it at their top, and some make a class of it.
    parts.klass = class extends take("Flux").Store { };
    parts.read = (({ Types: { A, ...rest } }) => 0) instanceof Function;
    return { description: "asks", start() { }, flux: { ASK() { parts.run?.(); }, async LATER() { await null; parts.run?.(); } } };
});
C.sync();
check("the plugin is described and starts", [about.name, C.plugins.find(p => p.name === "Asker").started, logged, asked.filter(a => a[1])], ["Asker", true, [], []]);
check("the same part is the same stand-in", [parts.same === part, parts.other === part], [true, false]);
const COLOR = lacks("Vencord's ColorPicker");
check("calling it", why(() => part()), COLOR);
check("new", why(() => new part()), COLOR);
check("a class made from it", [typeof parts.klass, why(() => new parts.klass())], ["function", lacks("Vencord's Flux.Store")]);
check("in a text", [why(() => `${part}`), why(() => part + ""), why(() => String(part)), why(() => "a".concat(part)), why(() => [part].join())], Array(5).fill(COLOR));
check("as a number, in a comparison", [why(() => +part), why(() => part < 1), why(() => part == "a"), why(() => part & 1)], Array(4).fill(COLOR));
check("as JSON, alone and in something", [why(() => JSON.stringify(part)), why(() => JSON.stringify({ a: [part] }))], Array(2).fill(COLOR));
check("in a loop", [why(() => [...part]), why(() => { for (const x of part) return x; }), why(() => ({ ...part })), why(() => Object.keys(part)), why(() => { for (const x in part) return x; }), why(() => part.map(x => x)), why(() => part.length)],
    [COLOR, COLOR, COLOR, COLOR, COLOR, COLOR, COLOR]);
check("writing, asking, taking away", [why(() => { part.x = 1; }), why(() => "x" in part), why(() => delete part.x), why(() => Object.defineProperty(part, "x", { value: 1 })), why(() => ({}) instanceof part)], Array(5).fill(COLOR));
check("as a key of an object", why(() => ({ [part]: 1 })), COLOR);
check("reading one of its values while the plugin runs: no answer is better than a wrong one", [why(() => parts.other.isSelfMute()), why(() => part.REPLY), why(() => part["some text"])],
    [lacks("Vencord's MediaEngineStore"), COLOR, COLOR]);
check("other names", [why(() => parts.plugin()), why(() => parts.whole()), why(() => parts.list.some), why(() => parts.deep())],
    [lacks("code of another plugin (otherOne: startAll)"), lacks("Vencord's tabs"), lacks("Vencord's list of its plugins"), lacks("Vencord's ColorPicker.Item.Title")]);
check("it is a function to ask, and no promise", [typeof part, await part === part, await Promise.resolve(part) === part, part.then, Array.isArray(part)], ["function", true, true, undefined, false]);
check("listening to it does nothing", [parts.other.addChangeListener(() => 0), parts.other.removeChangeListener(() => 0), missingPart(MAIN, "@api/Styles")("enableStyle")("x")], [undefined, undefined, undefined]);
check("a list can hold it, and a filter with it fails", [[part].includes(part), why(() => [1].filter(part)), why(() => [2, 1].sort(part))], [true, COLOR, COLOR]);
{
    let node = part, steps = 0, text = "";
    C.beginUser("{}", "[]", "[]", MAIN);
    try { while (node) { node = node.parent; steps++; } } catch (e) { text = e.message; }
    C.endUser("");
    ok("a loop over its parents ends", steps > 0 && steps < 50 && /^This plugin uses Vencord's ColorPicker/.test(text), `${steps} ${text}`);
}
check("writing it into the log", why(() => { new Logger("Asker").info("have", part, { part }); console.log(part, [part]); })[0], "no error");

// ---- the log and the page
{
    asked.length = logged.length = 0;
    const first = missingPart(MAIN, "@webpack/common")("Clickable"), second = missingPart(MAIN, "@webpack/common")("ChannelRouter");
    parts.run = () => first();
    for (let i = 0; i < 12; i++) C.flux("ASK", "{}");
    check("twelve times: once in the log, once on the page, and it stays on", [logged.map(x => x.split("\n")[0]), asked.map(([name, names]) => [name, names.split(" ").at(-1)]), cuts, C.plugins.find(p => p.name === "Asker").started],
        [[`Asker flux ASK: Error, ${lacks("Vencord's Clickable")}`], [["Asker", "Clickable"]], [], true]);
    parts.run = () => second.transitionTo();
    for (let i = 0; i < 12; i++) { C.flux("LATER", "{}"); await turn(); }
    check("also after an await of its own", [logged.length, asked.length, asked.at(-1)[1].split(" ").at(-1), cuts], [2, 2, "ChannelRouter", []]);
    parts.run = () => { throw new TypeError("its own mistake"); };
    for (let i = 0; i < 5; i++) C.flux("ASK", "{}");
    check("its own mistakes still count", cuts.map(c => c[0]), ["Asker"]);
    cuts.length = toasts.length = 0;
    parts.run = undefined;
}

// ---- drawing
{
    asked.length = 0;
    const tree = C.runAs?.("Asker", () => h("div", null, h(part, { color: 1 }, "inside"), h(part.Item, null), h("span", null, "after")));
    const drawn = tree ?? h("div", null, h(part, { color: 1 }, "inside"), h(part.Item, null), h("span", null, "after"));
    check("a component that isn't there draws nothing, and what is around it stays", drawn.props.children.filter(Boolean).map(x => x.type), ["span"]);
    const Wrapped = (boundary.default ?? boundary.ErrorBoundary).wrap(part, { noop: true });
    check("... in an ErrorBoundary too", Wrapped({}), null);
}

// ---- in the hands of Cinder's own functions
{
    const pic = missingPart(MAIN, "@webpack/common")("Clickable"), sentence = lacks("Vencord's Clickable"), plain = '{"content":"as typed"}';
    const send = () => { const enter = C.preSend("as typed", "1"), out = C.http("req:POST /channels/:id/messages", "/channels/1/messages", 0, plain); return [enter, JSON.parse(out || plain).content]; };
    const plugin = load("User", MAIN, take => ({
        authors: [take("SomeDevs", "@utils/constants").Ann], start() { }, renderMessageAccessory: pic, chatBarButton: { icon: pic, render: pic },
        settings: definePluginSettings({ colour: { type: C.OptionType.STRING, description: "a colour", default: "red" }, odd: { type: C.OptionType.STRING, description: "odd", default: pic }, own: { type: C.OptionType.COMPONENT, description: "its own", component: pic } }),
        contextMenus: { "user-context"(children) { children.push(pic, h(pic, null), h(C.Menu.MenuItem, { id: "a", label: pic, action() { } }), h(C.Menu.MenuItem, { id: "b", label: "Open", icon: pic, action: () => pic() })); } },
    }));
    load("After", "user plugin 2 of 2", () => ({ start() { } }));
    settings.set("User.enabled", true); settings.set("After.enabled", true);
    C.sync();
    check("described, with its author's name", [plugin.authors, plugin.options.map(o => [o.key, o.default])], [["Ann"], [["colour", "red"], ["odd", null], ["own", null]]]);
    const user = C.plugins.find(p => p.name === "User"), store = user.settings.store;
    check("it starts", user.started, true);
    check("a setting: nothing is saved", [why(() => { store.colour = pic; }), why(() => { store.colour = [pic]; }), settings.has("User.colour"), store.colour], [sentence, sentence, false, "red"]);

    const mine = (_, m) => { m.content = pic; }, next = (_, m) => { m.content += "!"; };
    C.runAs("User", addMessagePreSendListener, undefined, mine);
    check("a message that it is put into goes as it was typed", send(), ["", "as typed"]);
    check("... and whoever sent it is told, in words that fit a toast", toasts.splice(0), [`Sent without User: ${short("Clickable")}`]);
    C.runAs("After", addMessagePreSendListener, undefined, next);
    check("... and the next plugin has its turn", send(), ["", "as typed!"]);
    removeMessagePreSendListener(mine);
    C.runAs("User", addMessagePreSendListener, undefined, (_, m) => { m.content = `${m.content} ${pic}`; });
    check("... also as a part of the text", send(), ["", "as typed!"]);
    check("... once for the same part", toasts.splice(0), []);
    const other = missingPart(MAIN, "@webpack/common")("MaskedStore");
    C.runAs("User", addMessagePreSendListener, undefined, () => { other.isMasked("1"); });
    check("... and again for another one (after an await: later_test.mjs)", [send()[1], toasts.splice(0)], ["as typed!", [`Sent without User: ${short("MaskedStore")}`]]);
    C.runAs("User", addMessagePreSendListener, undefined, () => { throw new TypeError("its own mistake"); });
    check("a mistake of the plugin's own is told too, once", [send()[1], send()[1], toasts.splice(0)], ["as typed!", "as typed!", ["Sent without User: it had an error."]]);

    const { RestAPI, showToast } = common;
    check("a request that has it isn't sent", [[{ url: `/users/${""}`, body: { a: pic } }, { url: "/x", body: pic }, { url: pic }, { url: "/x", query: { a: pic } }].map(o => why(() => RestAPI.post(o))), requests], [Array(4).fill(sentence), []]);
    check("a toast", [why(() => showToast(pic)), toasts], [sentence, []]);

    const items = JSON.parse(C.navMenu("user-context", JSON.stringify({ user: { id: "1" } })));
    check("a menu: the items that can be read stay", items.map(i => [i.id, i.label, i.icon]), [["b", "Open", ""]]);
    C.menuAction("User", `user-context|${items[0].id}`);
    check("... and a click says what is missing", toasts, [short("Clickable")]);
    toasts.length = 0;
    const tree = ui.describe([h("b", null, "a"), { type: pic, props: {} }, pic, h("i", { title: pic, onClick: () => pic() }, "c")]);
    check("a tree with it", tree.c.map(x => x.s ?? x.c[0].s), ["a", "c"]);
    C.uiClick(tree.c[1].click, 0);
    check("a click on a plugin's own button says it too", toasts, [short("Clickable")]);
    toasts.length = opened.length = 0;
    check("a window that would be empty doesn't open, and whoever wanted it is refused", [why(() => common.openModal(props => h(pic, props))), why(() => common.openModal(() => h(pic.Root, null))), why(() => common.openModal(() => pic())), opened],
        [sentence, lacks("Vencord's Clickable.Root"), sentence, []]);
    check("... and it says why", toasts.splice(0), [short("Clickable"), short("Clickable.Root"), short("Clickable")]);
    const asking = ui.describe([h("b", null, "a"), h("i", { onClick: () => common.openModal(() => h(pic, null)) }, "c")]);
    C.uiClick(asking.c[1].click, 0);
    check("... once, after a click", toasts.splice(0), [short("Clickable")]);
    const late = ui.describe([h("b", null, "a"), h("i", { onClick: async () => { await null; pic(); } }, "c")]);
    C.uiClick(late.c[1].click, 0); await turn();
    check("a click whose function is refused after an await says it too", toasts.splice(0), [short("Clickable")]);
    // A plugin that asks before a message goes out, in a window that Cinder has nothing of.
    let waits = false;
    const ask = async () => {
        if (waits) return { cancel: true };
        waits = true;
        try { if (!await new Promise(yes => common.openModal(() => h(pic, { onConfirm: () => yes(true), onCancel: () => yes(false) })))) return { cancel: true }; } finally { waits = false; }
    };
    check("... so it doesn't wait for an answer for ever, and hold all messages back", [await ask().then(() => "", e => e.message), await ask().then(() => "", e => e.message)], [sentence, sentence]);
    toasts.length = 0;
    common.openModal(() => h("div", null, h(pic, null), "a text"));
    check("... one with more in it does", opened.length, 1);
    toasts.length = 0;
    setTimeout(pic, 1); clock += 10; C.tick(); await turn();
    check("as a timer's function: nothing but a line in the log", [cuts, user.started], [[], true]);
}
// ---- a start that asks for it
{
    asked.length = 0;
    load("Early", MAIN, take => { const gone = take("ChannelRouter"); return { start() { gone.open(); } }; });
    C.sync();
    check("it isn't started, and its page says why", [C.plugins.find(p => p.name === "Early").started, asked.at(-1)], [false, ["Early", "ChannelRouter", true]]);
    check("only its page", asked.filter(a => a[1] && a[0] !== "Early"), []);
}
// ---- document
{
    asked.length = logged.length = 0;
    const web = what => `This plugin uses ${what}, a part of Discord's web page. The new app has none.`;
    let use = () => 0;
    load("Page", "user plugin 2 of 2", () => ({
        start() {
            document.addEventListener("keydown", () => 0); window.addEventListener?.("x", () => 0); addEventListener("blur", () => 0);
            const style = document.createElement("style");
            style.id = "mine"; style.textContent = "a{}"; document.head.appendChild(style); document.head.append(style);
            this.found = document.getElementById("mine") === style; style.remove(); this.gone = document.getElementById("mine");
        },
        flux: { ASK() { use(); } },
    }));
    C.sync();
    const p = C.plugins.find(p => p.name === "Page");
    check("listening and a style sheet don't stop it, and its page names them", [p.started, p.found, p.gone, asked.at(-1)[1].split(" ").sort()], [true, true, null, ["document.addEventListener", "document.getElementById", "document.head", "window.addEventListener"].sort()]);
    check("everything else says what it is", [why(() => document.querySelector("a")), why(() => document.createElement("div")), why(() => document.body.appendChild), why(() => { document.title = "a"; }), why(() => document.head.querySelector("a")), why(() => document.head.appendChild({})), why(() => `${document}`), why(() => Object.keys(document))],
        [web("document.querySelector"), web("document.createElement"), web("document.body"), web("document.title"), web("document.head.querySelector"), web("document.head.appendChild"), web("document"), web("document")]);
    check("it is no promise", await document === document, true);
    for (let i = 0; i < 10; i++) { use = () => document.querySelector("a"); C.flux("ASK", "{}"); }
    check("ten of them don't switch the plugin off, and the log has one line", [cuts, logged.filter(l => l.includes("querySelector")).length], [[], 1]);
    load("Web", MAIN, () => ({ start() { document.querySelector("#app").remove(); } }));
    C.sync();
    check("a start that needs more of it", [C.plugins.find(p => p.name === "Web").started, asked.at(-1)], [false, ["Web", "document.querySelector", true]]);
    check("what doesn't throw", [page.documentHas.filter(k => why(() => document[k])[0] !== "no error"), page.windowHas], [[], ["addEventListener", "removeEventListener"]]);
}
// ---- isPluginEnabled(OtherPlugin.name), which many write in a setting's hidden()
{
    const from = missingPart(MAIN, "@plugins/asker");
    check("the name of another plugin", [missingPart(MAIN, "@equicordplugins/otherOne.web")("default").name, from("default").name], ["otherOne", "Asker"]);
    check("... and nothing else of it", [why(() => from("default").settings), why(() => from("settings").name), why(() => missingPart(MAIN, "@plugins/asker/ui")("default").name)],
        [lacks("code of another plugin (asker: asker)"), lacks("code of another plugin (asker: settings)"), lacks("code of another plugin (asker: ui)")]);
}

// ---- what the finders of "@webpack" give, and a getter at the top of a file
{
    const at = {};
    load("Finder", "user plugin 2 of 2", take => {
        Object.assign(at, { lazy: take("getUserSettingLazy", "@api/UserSettings"), props: webpack.findByPropsLazy("startWarp", "b"), code: webpack.findComponentByCodeLazy("x:1,("), store: webpack.findStoreLazy("WarpStore"),
            mangled: webpack.mapMangledModuleLazy("x", { openWarp: () => true }), there: webpack.findStoreLazy("UserStore") });
        at.setting = at.lazy("status", "x");
        return { description: "finds", start() { at.late = webpack.findByProps("lateWarp"); } };
    });
    const lines = since(logged, () => C.sync());
    const LAZY = lacks("Vencord's getUserSettingLazy");
    check("a getter that says what will be needed can be called while the file loads", [typeof at.setting, why(() => at.setting.getSetting()), why(() => at.lazy("a", "b"))], ["function", LAZY, LAZY]);
    check("what a finder can't find refuses", [why(() => at.props.startWarp()), why(() => at.code()), why(() => at.store.getWarp()), why(() => `${at.mangled.openWarp}`), why(() => at.late.lateWarp())],
        [lacks("startWarp of Discord's web code"), lacks("something of Discord's web code"), lacks("WarpStore of Discord's web code"), lacks("openWarp of Discord's web code"), lacks("lateWarp of Discord's web code")]);
    check("what it finds is Cinder's", at.there === common.UserStore, true);
    check("the log says what was looked for", lines.filter(l => l.includes("lateWarp")), ["[webpack] not available on Phoenix: findByProps(lateWarp)"]);
    check("an expression that is made of Vencord's own can be made", new RegExp(`name:"x".+?${webpack.DefaultExtractAndLoadChunksRegex.source}`).test('name:"x" function'), false);
    check("Cinder's own plugins get what they always got", [why(() => webpack.findByProps("ownWarp").ownWarp()), why(() => webpack.findComponentByCode("x")())], [["no error", "undefined"], ["no error", "object"]]);
}

// ---- Node's and Electron's modules in a native.ts
{
    const main = "user plugin 3 of 3", at = {}, NO = "This plugin wants to start programs. Cinder doesn't allow that.";
    load("Runner", main, () => {
        const run = missingNode(main, "node:child_process", NO), os = missingNode(main, "os", 'This plugin uses Node\'s "os", which Cinder doesn\'t have.');
        Object.assign(at, { exec: run("exec"), whole: run("default"), home: os("homedir"), top: run("promises").spawn });
        return { start() { at.start?.(); } };
    });
    C.sync();
    check("a function of a module that isn't there says what the module would do", [why(() => at.exec("ls")), why(() => at.whole.exec("ls")), why(() => at.top())], [NO, NO, NO]);
    check("... or its name", why(() => at.home()), "This plugin uses Node's os.homedir, which Cinder doesn't have.");
    at.start = () => { electron.shell.openPath("/"); };
    const lines = since(logged, () => { C.sync(); settings.set("Runner.enabled", false); C.sync(); settings.set("Runner.enabled", true); C.sync(); });
    check("what Electron has and Cinder doesn't allow is such a refusal too", [lines.length, asked.at(-1), cuts.length], [2, ["Runner", "shell.openPath", true], 0]);
    check("what stands for Electron's", ["webFrameMain", "powerMonitor", "utilityProcess"].map(n => why(() => electron[n].x()).replace(/^This plugin wants to (.*)\. Cinder doesn't allow that\.$/, "$1")), ["reach into Discord's windows", "see whether you are at your computer", "start programs"]);

    const asks = f => { at.start = f; settings.set("Runner.enabled", false); C.sync(); settings.set("Runner.enabled", true); C.sync(); return asked.at(-1)[1]; }, CONTROL = "This plugin wants to control Discord's program. Cinder doesn't allow that.";
    check("new and a call say it too, and each has its own name", [why(() => new electron.BrowserWindow({})), why(() => electron.nativeImage()), asks(() => new electron.BrowserWindow()), asks(() => electron.session.defaultSession)],
        [CONTROL, CONTROL, "BrowserWindow", "session.defaultSession"]);
    check("... and it is no promise, and no text", [await electron.net === electron.net, why(() => `${electron.app}`), why(() => JSON.stringify(electron.app))], [true, CONTROL, CONTROL]);

    // native.ts that can't be loaded
    const begin = before => C.beginUser("{}", JSON.stringify(before), '["Half"]', "user plugin 4 of 4"), helpers = VencordNative.pluginHelpers, define = () => C.definePlugin({ name: "Half", authors: [], start() { } });
    begin([]);
    check("a plugin whose native.ts can't run is loaded", C.noUserNative(NO), "1");
    const early = helpers.Half.run;
    define(); C.endUser("1"); settings.set("Half.enabled", true);
    const told = since(logged, () => C.sync());
    const says = p => p.then(() => "nothing", e => e.message), WHY = "Its native.ts can't run: " + NO;
    check("... and each of its functions says why", [await says(early()), await says(helpers.Half.run(1)), await says(helpers.Half.other())], [WHY, WHY, WHY]);
    const unheard = [], from = logged.length;
    for (let i = 0; i < 10; i++) await helpers.Half.run().catch(e => C.report("Half", e, "Half"));
    unheard.push(...logged.slice(from));
    check("... which is no error of the plugin's", [told, unheard.length, cuts.length, asked.filter(a => a[0] === "Half" && a[1])], [[], 1, 0, []]);
    begin(["Half"]); C.userNative({ run: () => "ran" }); define(); C.endUser("1");
    check("one that runs takes its place", await says(helpers.Half.run().then(x => { throw Error(x); })), "ran");
    begin(["Half"]);
    check("the next one that can't doesn't", C.noUserNative(NO), "");
    C.endUser("");
    check("... and the one before answers", await helpers.Half.run(), "ran");
}

done();

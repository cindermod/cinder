// The small modules of Vencord's that its plugins are built on, and those of Equicord's: texts, lists that wait, things made
// late, components, the saved settings and who hears of a change.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

delete globalThis.Blob; delete globalThis.File;   // QuickJS has none: cinder.js brings its own
let now = 1000, running = true, dialog = {}, saves = [], toasts = [];
const slots = new Map(), saved = {}, warned = [];
const C = bootCinder({
    now: () => now, log: (level, text) => { if (level !== "debug" && level !== "info") warned.push(text); },
    pluginSettings: p => saved[p] ? JSON.stringify(saved[p]) : undefined,
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : saved[p]?.[k] == null ? undefined : JSON.stringify(saved[p][k]),
    settingSet: (p, k, v) => { (saved[p] ??= {})[k] = JSON.parse(v); return true; },
    toast: text => { toasts.push(text); return true; },
    pluginEnabled: () => running, openFile: id => queueMicrotask(() => dialog.before?.() ?? globalThis.__cinderFileDone(id, dialog.name, dialog.error, new TextEncoder().encode(dialog.text ?? "").buffer)),
    saveFile: (id, title, name, bytes) => { saves.push([name, new TextDecoder().decode(bytes)]); queueMicrotask(() => globalThis.__cinderFileSaved(id, !dialog.error, dialog.error)); },
    uiSet: (name, json) => { slots.set(name, json); },
}, { allowErrors: /^(The file couldn't be|Lazy factory failed|a settings listener)/ });
const [api, components, text, lazy, lazyReact, { Queue }, { onlyOnce }, { mergeDefaults }, guards, { Margins }, web, { debounce }, misc, react, settings, bar, ui, common, upload] = await bundle([
    "@api/index", "@components/index", "@utils/text", "@utils/lazy", "@utils/lazyReact", "@utils/Queue", "@utils/onlyOnce", "@utils/mergeDefaults", "@utils/guards", "@utils/margins", "@utils/web",
    "@shared/debounce", "@utils/misc", "@utils/react", "@api/Settings", "@api/HeaderBar", "cinder/ui", "@webpack/common", "@api/Upload",
], { imports: BOOT_IMPORTS });
const { h } = C;
const later = async (ms = 0) => { for (let left = ms; ; left -= 50) { now += Math.min(50, left); C.tick(); for (let i = 0; i < 10; i++) await Promise.resolve(); if (left <= 50) return; } };

// ---- @api and @components
ok("@api has the modules", api.Settings.Settings === settings.Settings && typeof api.DataStore.get === "function" && typeof api.MessageEvents.addMessagePreSendListener === "function");
ok("@components has the components", ["Button", "Card", "ErrorBoundary", "Heading", "CopyIcon", "Notice", "UnorderedList", "ExpandableSection", "Paragraph"].every(n => components[n]) && components.default === undefined);
check("@utils/margins", Margins.top8, "vc-margin-top-8");

// ---- texts (test values from Vencord's own functions)
check("a time in words", [[3661, "seconds"], [0, "minutes"], [1, "days"], [8, "days"], [14, "days"], [400, "days"], [90, "minutes", true], [1.5, "hours"]].map(a => text.formatDurationVerbose(...a)),
    ["1 hour, 1 minute and 1 second", "0 minutes", "1 day", "1 week and 1 day", "2 weeks", "1 year, 1 month, 0 weeks and 4 days", "1 h and 30 m", "1 hour and 30 minutes"]);
check("a time as a clock", [text.formatDuration(90000), text.formatDuration(90000, true), text.formatDuration(3600000), text.formatDuration(90061000), text.formatDuration(5000, true)], ["01:30", "1m 30s", "01:00:00", "1d 01:01:01", "5s"]);
check("Equicord's", [text.formatDurationMs(90061000), text.formatDurationMs(90061000, true), text.formatDurationMs(60000, true, false), text.formatDurationMs(5000)], ["1:01:01:01", "1d 1h 1m 1s", "0h 1m", "00:05"]);
check("words", [text.wordsFromCamel("someHTMLText"), text.wordsToTitle(["my", "words"]), text.wordsToCamel(["my", "words"]), text.wordsToKebab(text.wordsFromPascal("MyWords")), text.wordsToSnake(["a", "b"])], [["some", "HTML", "text"], "My Words", "myWords", "my-words", "A_B"]);
check("a list as a sentence", [[], ["a"], ["a", "b"], ["a", "b", "c"]].map(l => text.humanFriendlyJoin(l, x => x.toUpperCase())), ["", "A", "A and B", "A, B and C"]);
check("code", [text.makeCodeblock("x```y", "js"), text.toInlineCode("a`b")], ["```js\nx\\`\\`\\`y\n```", "``\u200ba\u200b`\u200bb\u200b``"]);
ok("a text in a regular expression", new RegExp(`^${text.escapeRegExp("a.b*(c)[d]\\")}$`).test("a.b*(c)[d]\\"));
check("less space in front", text.stripIndent`
    one
      two ${2}
`, "one\n  two 2");

// ---- small functions
check("guards", [[0, 1, "", "a", null].filter(guards.isTruthy), [0, null, undefined, ""].filter(guards.isNonNullish)], [[1, "a"], [0, ""]]);
let calls = 0;
const once = onlyOnce(() => ++calls);
check("only once", [once(), once(), calls], [1, 1, 1]);
check("defaults", mergeDefaults({ a: 0, b: { c: 1 }, l: [1] }, { a: 5, b: { c: 2, d: 3 }, l: [9], e: { f: 4 } }), { a: 0, b: { c: 1, d: 3 }, l: [1], e: { f: 4 } });
check("misc", [misc.isObjectEmpty({}), misc.isObjectEmpty({ a: 1 }), misc.parseUrl("https://example.com/a").pathname, misc.parseUrl("no"), misc.identity(3), misc.pluralize(2, "cat"),
    misc.interpolateIfDefined`a${1}b`, misc.interpolateIfDefined`a${null}b`, misc.tryOrElse(() => { throw 1; }, "else"), misc.tryOrElse(() => 4, 5)], [true, false, "/a", null, 3, "2 cats", "a1b", "", "else", 4]);
check("a promise that fails", await misc.tryOrElse(() => Promise.reject(new Error("no")), "else"), "else");
const list = [1, 2, 3, 2];
misc.removeFromArray(list, x => x === 2); misc.removeFromArray(list, x => x === 9);
check("one taken out of a list", list, [1, 3, 2]);
// Before anybody is logged in.
dialog = { name: "early.json", text: "{}" };
check("a file for the plugin itself needs no login", [(await web.chooseFile("*/*"))?.name, (await upload.openFile({ forUpload: false }))?.name, await upload.openFile()], ["early.json", "early.json", null]);
const alice = { id: "100000000000000001", avatar: "abc", discriminator: "0" };
const ready = () => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1" }, session_id: "s", private_channels: [], guilds: [{ id: "10", owner_id: "1", roles: [], channels: [], members: [{ user: alice, roles: [], avatar: "a_own" }] }] } }));
ready();
await later();
check("the picture of somebody in a server and elsewhere", [misc.getUserAvatarUrl(alice, "10", true, 80), misc.getUserAvatarUrl(alice, "11", false, 80), misc.getUserAvatarUrl(alice)].map(u => u.replace("https://cdn.discordapp.com", "")),
    ["/guilds/10/users/100000000000000001/avatars/a_own.webp?size=80&animated=true", "/avatars/100000000000000001/abc.webp?size=80", "/avatars/100000000000000001/abc.webp?size=128"]);

// ---- things that wait
const order = [], queue = new Queue(2);
queue.push(async () => { order.push("a"); await null; order.push("a done"); });
queue.push(() => order.push("b")); queue.push(() => order.push("c")); queue.push(() => order.push("d")); queue.unshift(() => order.push("first"));
check("two wait at most", queue.size, 2);
await later();
check("one after the other", order, ["a", "a done", "first", "c"]);
// (as in Vencord, nobody catches the error of the job that failed)
const uncaught = [];
process.once("unhandledRejection", e => uncaught.push(e.message));
queue.push(() => { throw new Error("no"); }); queue.push(() => order.push("next"));
await later();
await new Promise(done => setImmediate(done));
check("a job that fails doesn't stop the next one", [order.at(-1), uncaught, queue.size], ["next", ["no"], 0]);
const typed = [];
const say = debounce(t => typed.push(t), 100);
say("a"); await later(60); say("b"); await later(60);
check("not yet", typed, []);
await later(60);
check("only the last", typed, ["b"]);

// The timers are the plugin's: what it began before it was switched off doesn't come later.
C.definePlugin({ name: "Typist", description: "", authors: [], start() { say("from Typist"); } });
C.sync();
running = false; C.sync(); running = true;
await later(200);
check("nothing comes from a plugin that is off", typed, ["b"]);

// ---- things that are made late
let made = 0;
const table = lazy.proxyLazy(() => { made++; return { a: 1, f() { return this.a; }, b: { c: 2 } }; });
const { b } = table;
check("taken apart at once: nothing is made", made, 0);
await later();
check("made when it is used, once", [table.a, table.f(), "a" in table, Object.keys(table).sort(), b.c, made], [1, 1, true, ["a", "b", "f"], 2, 1]);
const never = lazy.makeLazy(() => { made++; }, 2);
never(); never(); never();
check("it gives up", made, 3);
const Late = lazyReact.LazyComponent(() => { made++; return ({ children }) => h("div", null, "late ", children); });
check("a component is only made when it is drawn", [made, react.LazyComponent === lazyReact.LazyComponent], [3, true]);

// ---- drawn
let shown = null;
ui.addSlotRenderer("test", () => shown?.());
const nodes = n => n ? [n, ...(n.c ?? []).flatMap(nodes)] : [];
const tree = () => nodes(JSON.parse(slots.get("test") || "null"));
const words = () => tree().filter(n => n.t === "text" && n.s?.trim() && !n.icon).map(n => n.s);
const draw = async render => { shown = render; C.uiSchedule(true); await later(300); return words(); };
check("the late component", await draw(() => h("div", null, h(Late, null, "now"))), ["late now"]);

const { Notice, ExpandableSection, UnorderedList, OrderedList, CheckedTextInput, InfoIcon } = components;
check("a notice", (await draw(() => h("div", null, h(Notice, { variant: "warning", action: h("div", null, "Fix") }, "Careful")))).filter(w => /\w/.test(w)), ["Careful", "Fix"]);
const colour = () => tree().find(n => n.st?.bg)?.st.bg;
const backgrounds = [];
for (const N of [Notice, Notice.Info, Notice.Warning, Notice.Danger, Notice.Positive]) { await draw(() => h("div", null, h(N, {}, "x"))); backgrounds.push(colour()); }
ok("each kind has its colour", new Set(backgrounds).size === 4 && backgrounds[0] === backgrounds[1] && backgrounds.every(Boolean), backgrounds);
await draw(() => h("div", null, h(Notice, { hidden: true, icon: InfoIcon }, "x"), "after"));
check("a hidden notice", words(), ["after"]);

check("lists", [await draw(() => h("div", null, h(UnorderedList, null, h("li", null, "one"), null, [h("li", null, "two")]))), await draw(() => h("div", null, h(OrderedList, null, h("li", null, "one"), h("li", null, "two"))))],
    [["•", "one", "•", "two"], ["1.", "one", "2.", "two"]]);

const click = n => C.uiClick(n.click, 0);
check("a card that is closed", await draw(() => h("div", null, h(ExpandableSection, { renderContent: () => h("p", null, "inside") }, "Title"))).then(w => w.filter(x => /\w/.test(x))), ["Title"]);
click(tree().find(n => n.click));
await later(300);
check("... and open", words().filter(x => /\w/.test(x)), ["Title", "inside"]);

const good = [];
await draw(() => h("div", null, h(CheckedTextInput, { initialValue: "1", onChange: v => good.push(v), validate: v => /^\d*$/.test(v) || "Only digits" })));
const field = () => tree().find(n => n.t === "input");
check("a field", field().v, "1");
C.uiInput(field().id, "12"); await later(300);
C.uiInput(field().id, "12x"); await later(300);
check("only what is allowed gets through, and it says why", [good, field().v, words()], [["12"], "12x", ["Only digits"]]);

// ---- hooks
const times = [];
let left = 0, events = [];
const Clock = ({ interval }) => {
    times.push(react.useTimer({ interval }));
    react.useCleanupEffect(() => { left++; }, []);
    react.useFluxSubscription("TEST_EVENT", e => events.push(e.n));
    return h("div", null, `${react.useFixedTimer({ interval, initialTime: 0 }) > 0}`);
};
await draw(() => h("div", null, h(Clock, { interval: 200 })));
times.length = 0;
await later(1000);
ok("a timer counts in milliseconds", times.at(-1) >= 800 && times.at(-1) <= 1400 && times.at(-1) % 50 === 0, times);
common.FluxDispatcher.dispatch({ type: "TEST_EVENT", n: 1 });
await draw(() => h("div", null, "gone"));
common.FluxDispatcher.dispatch({ type: "TEST_EVENT", n: 2 });
check("an event only while it is there, and the end is told", [events, left], [[1], 1]);
let asks = 0;   // how often a timer asks for a new picture, with time in steps of 10 ms
const Fast = () => { const [, again] = [react.useTimer({ interval: 0 }), react.useFixedTimer({ interval: 0, initialTime: 0 })]; asks++; return h("div", null, `${again}`); };
await draw(() => h("div", null, h(Fast)));
asks = 0;
for (let i = 0; i < 100; i++) await later(10);
ok("0 is no reason to draw all the time", asks > 0 && asks <= 21, asks);
// (a plugin that forgets to take away in stop() what it draws)
C.definePlugin({ name: "Watch", description: "", authors: [], start() { ui.addSlotRenderer("watch", () => h("div", null, h(Fast))); } });
await draw(null);
asks = 0; C.sync(); await later(1000);
ok("the timer of a plugin's own picture runs", asks > 5, asks);
running = false; C.sync(); running = true;
await later(500);
asks = 0; await later(1000);
ok("... until the plugin is switched off", asks <= 1, asks);   // (Cinder looks at everything once a second)
await draw(null);
check("compared", [react.areArraysTheSame([1, NaN], [1, NaN]), react.areArraysTheSame([1], [1, 2]), react.isPrimitiveReactNode("a"), react.isPrimitiveReactNode(null), react.NoopComponent()], [true, false, true, false, null]);

// ---- files
dialog = { name: "list.json", text: "[1]" };
const file = await web.chooseFile("application/json");
check("a file that somebody chose", [file instanceof File, file.name, file.type, await file.text()], [true, "list.json", "application/json", "[1]"]);
dialog = {};
check("none", await web.chooseFile("*/*"), null);
dialog = { name: "list.json", text: "[2]", before: ready };
const during = [await web.chooseFile("*/*"), await upload.openFile()];
check("Discord logs in again while the window is open: the plugin still gets its file, an upload doesn't", [await during[0]?.text(), during[1]], ["[2]", null]);
check("saving gives nothing back", web.saveFile(new File(["hello"], "a.txt", { type: "text/plain" })), undefined);
await later();
check("saved", [saves, toasts], [[["a.txt", "hello"]], []]);
dialog = { error: "no dialog here" };
web.saveFile(new File(["hello"], "a.txt"));
check("a dialog that fails is no error for the plugin", await web.chooseFile("*/*"), null);
await later();
check("... but the person is told", toasts.sort(), ["The file couldn't be opened.", "The file couldn't be saved."]);

// ---- a button
let pressed = 0;
await draw(() => h("div", null, h(bar.HeaderBarButton, { icon: InfoIcon, tooltip: null, "aria-label": "Logs", onClick: () => pressed++ })));
const button = tree().find(n => n.click);
click(button);
check("Equicord's button", [button.al, pressed], ["Logs", 1]);

const sizes = [], Seen = props => { sizes.push(props.width, props.height); return null; };
await draw(() => h("div", null, h(bar.ChannelToolbarButton, { icon: Seen, tooltip: "a" }), h(bar.HeaderBarButton, { icon: Seen, tooltip: "b" }), h(bar.HeaderBarButton, { icon: Seen, tooltip: "c", iconSize: 12 })));
check("the size of the icon", sizes.slice(0, 6), [20, 20, 18, 18, 12, 12]);

// ---- settings
const { PlainSettings, SettingsStore, Settings } = settings;
const heard = [];
const store = C.definePluginSettings({ color: { type: 0, description: "", default: "red" }, list: { type: 7, default: [] } });
C.definePlugin({ name: "Alices", description: "", authors: [], settings: store });
store.store.color = "green";
check("nobody listens: nobody is told", C.settingSaved, undefined);
const on = name => (...args) => heard.push([name, ...args.map(a => a === PlainSettings ? "plain" : a)]);
const color = on("color"), prefix = on("prefix"), all = on("all"), other = on("other");
C.runAs("Bobs", () => {
    SettingsStore.addChangeListener("plugins.Alices.color", color);
    SettingsStore.addPrefixChangeListener("plugins.Alices", prefix);
    SettingsStore.addGlobalChangeListener(all);
    SettingsStore.addChangeListener("plugins.Alices.colo", other);
    SettingsStore.addPrefixChangeListener("plugins.Al", other);
});
store.store.color = "blue";
check("a change", heard.splice(0), [["all", "plain", "plugins.Alices.color"], ["color", "blue"], ["prefix", "blue", "plugins.Alices.color"]]);
store.store.color = "blue";
check("the same again is none", heard.splice(0), []);
store.store.list.push(1);
check("a change in a list", heard.splice(0), [["all", "plain", "plugins.Alices.list"], ["prefix", [1], "plugins.Alices.list"]]);
Settings.plugins.Alices.color = "pink";
saved.Alices.color = "grey"; C.settingChanged("Alices", "color");
check("from another plugin, and from the settings page", heard.splice(0).filter(e => e[0] === "color"), [["color", "pink"], ["color", "grey"]]);
let who;
const bad = () => { who = C.currentOwner(); throw new Error("no"); };
C.runAs("Bobs", () => SettingsStore.addChangeListener("plugins.Alices.color", bad));
store.store.color = "one";
check("one that fails stops nobody, and runs as its plugin", [who, heard.splice(0).length, store.store.color], ["Bobs", 3, "one"]);
SettingsStore.removeChangeListener("plugins.Alices.color", color);
SettingsStore.removePrefixChangeListener("plugins.Alices", prefix);
SettingsStore.removePrefixChangeListener("plugins.nobody", prefix);
store.store.color = "two";
check("taken away", heard.splice(0).map(e => e[0]), ["all"]);
SettingsStore.markAsChanged();
check("markAsChanged", heard.splice(0), [["all", "plain", ""]]);
for (const fn of C.removed) fn("Bobs", false);
store.store.color = "three";
check("nothing of a plugin that is gone", heard, []);

saved.Old = { enabled: true, size: 3, deep: { a: [1] } };
check("only what is saved", [PlainSettings.plugins.Old, PlainSettings.plugins.Nobody, "Old" in PlainSettings.plugins, "Nobody" in PlainSettings.plugins, SettingsStore.plain === PlainSettings, SettingsStore.store === Settings],
    [{ enabled: true, size: 3, deep: { a: [1] } }, undefined, true, false, true, true]);
PlainSettings.plugins.Old.deep.a.push(2);
delete PlainSettings.plugins.Old.size;
check("changed in place", saved.Old, { enabled: true, size: null, deep: { a: [1, 2] } });
PlainSettings.plugins.New = { ...PlainSettings.plugins.Old, more: 1 };
delete PlainSettings.plugins.Old;
check("moved to a new name", [saved.New, PlainSettings.plugins.Old, PlainSettings.plugins.New.deep], [{ deep: { a: [1, 2] }, more: 1 }, undefined, { a: [1, 2] }]);
PlainSettings.plugins.Alices = { enabled: true };
PlainSettings.plugins.New.enabled = true;
check("no plugin is switched on with it, and the rest goes", [saved.Alices, saved.New.enabled], [{ color: null, list: null }, undefined]);
done();

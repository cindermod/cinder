// Node test: the modules and exports that a Vencord plugin brought over imports (js/@utils, @api, @components and
// what @webpack/common takes from cinder/webpackUtils and cinder/webpackComponents). What is real gives what
// Vencord's gives; what Phoenix has nothing for says so once and never as if it had worked.
// Run: node runtime/test/vencordmodules_test.mjs (needs tools/npm install).
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

process.env.TZ = "Pacific/Auckland";   // (its summer time starts and ends more than 12 hours from UTC: see the days below)
let now = 1000;
const logs = [], drafts = [];
const C = bootCinder({
    now: () => now,
    log: (level, text) => logs.push(`${level} ${text}`),
    appendDraftText: t => { drafts.push(t); return true; },
}, { allowErrors: /^queue/ });
const said = text => logs.filter(l => l.includes(text)).length;
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const [text, lazy, { Queue }, { debounce }, css, styles, hash, patches, once, { mergeDefaults }, { ChangeList }, { TTLMap }, misc, guards, icons, webpack, W, pm, updater, react] = await bundle([
    "@utils/text", "@utils/lazy", "@utils/Queue", "@shared/debounce", "@utils/css", "@api/Styles", "@utils/intlHash", "@utils/patches", "@utils/onlyOnce", "@utils/mergeDefaults",
    "@utils/ChangeList", "@utils/TTLMap", "@utils/misc", "@utils/guards", "@components/Icons", "@webpack", "@webpack/common", "@api/PluginManager", "@utils/updater", "@utils/react"]);

// ---- @utils/text
check("case styles", [text.wordsToTitle(text.wordsFromKebab("send-a-text")), text.wordsToCamel(text.wordsFromSnake("SEND_A_TEXT")), text.wordsToKebab(text.wordsFromCamel("sendAText")), text.wordsToSnake(text.wordsFromPascal("SendText"))],
    ["Send A Text", "sendAText", "send-a-text", "SEND_TEXT"]);
check("durations", [text.formatDuration(3723000), text.formatDuration(3723000, true), text.formatDuration(5000), text.formatDuration(90061000, true), text.formatDurationVerbose(3723, "seconds"), text.formatDurationVerbose(1, "hours"), text.formatDurationVerbose(0, "minutes")],
    ["01:02:03", "1h 2m 3s", "00:05", "1d 1h 1m 1s", "1 hour, 2 minutes and 3 seconds", "1 hour", "0 minutes"]);
check("lists and code", [text.humanFriendlyJoin(["a", "b", "c"]), text.humanFriendlyJoin([]), text.makeCodeblock("x", "js"), text.stripIndent`
    a
      b
`, text.escapeRegExp("a.b(c)")], ["a, b and c", "", "```js\nx\n```", "a\n  b", "a\\.b\\(c\\)"]);

// ---- @utils/lazy, Queue, debounce and the small ones
let made = 0;
const get = lazy.makeLazy(() => ({ n: ++made })), box = lazy.proxyLazy(() => ({ n: ++made, f() { return this.n; } }));
check("makeLazy: made at the first use, once", [made, get().n, get().n], [0, 1, 1]);
await flush();
check("proxyLazy: made at the first use, its methods keep this", [made, box.n, box.f(), "n" in box, made], [1, 2, 2, true, 2]);
const order = [], q = new Queue();
let open;
q.push(() => new Promise(r => { open = () => { order.push(1); r(); }; }));
q.push(() => { order.push(2); });
q.push(() => { throw new Error("made up"); });
q.push(() => { order.push(3); });
await flush();
check("Queue: the next one waits", [order.slice(), q.size], [[], 3]);
open();
await flush();
check("... and one that fails doesn't stop the rest", [order, said("queue") > 0], [[1, 2, 3], true]);
const calls = [], late = debounce(x => calls.push(x), 100);
late(1); now += 50; C.tick(); late(2); now += 60; C.tick();
const before = calls.slice();
now += 50; C.tick();
check("debounce: the last call, once it is quiet", [before, calls], [[], [2]]);
let ran = 0;
const single = once.onlyOnce(() => ++ran);
check("onlyOnce", [single(), single(), ran], [1, 1, 1]);
check("mergeDefaults", mergeDefaults({ a: 1, b: { c: 0 } }, { a: 2, b: { c: 1, d: 2 }, e: [3] }), { a: 1, b: { c: 0, d: 2 }, e: [3] });
const list = new ChangeList();
list.handleChange("a"); list.handleChange("b"); list.handleChange("a");
check("ChangeList: twice is no change", [[...list], list.hasChanges], [["b"], true]);
const gone = [], ttl = new TTLMap(100, (k, v) => gone.push([k, v]));
ttl.set("k", 1); now += 101; C.tick();
check("TTLMap", [ttl.has("k"), gone], [false, [["k", 1]]]);
const cut = [1, 2, 3];
misc.removeFromArray(cut, x => x === 2);
check("@utils/misc", [cut, misc.isObjectEmpty({}), misc.parseUrl("not one"), misc.interpolateIfDefined`a${1}b`, misc.interpolateIfDefined`a${undefined}b`, misc.tryOrElse(() => { throw 1; }, 5)], [[1, 3], true, null, "a1b", "", 5]);
check("@utils/guards and react", [guards.isNonNullish(0), guards.isTruthy(""), react.areArraysTheSame([1, 2], [1, 2]), react.areArraysTheSame([1], [2])], [true, false, true, false]);

// ---- what the web client's code looks like
const h64 = s => hash.xxh64(new TextEncoder().encode(s)).toString(16);
check("XXH64, as its own library", ["", "abc", "12345678901234567890123456789012", "a much longer name of a text, past thirty-two bytes, é"].map(h64), ["ef46db3751d8e999", "44bc2cf5ad770999", "40fd1aa52d98274c", "88e9d272231459ab"]);
check("a text's key", hash.runtimeHashMessageKey("MESSAGE_EDITED"), "C8sXIM");
check("canonicalizeMatch", [patches.canonicalizeMatch(/\i\.x/g).test("ab$.x"), String(patches.canonicalizeMatch(/#{intl::MESSAGE_EDITED}/)), patches.canonicalizeMatch("#{intl::MESSAGE_EDITED}")], [true, "/(?:\\.C8sXIM)/", ".C8sXIM"]);
check("no chunk's code is found", "webpackChunk e(\"1\")".match(webpack.DefaultExtractAndLoadChunksRegex), null);

// ---- CSS: names as Vencord's, no styles, said once
check("class names", [css.classNameFactory("vc-")("a", { b: true, c: false }, ["d", null].filter(Boolean)), css.classNameToSelector("a b", "x-")], ["vc-a vc-b vc-d", ".x-a.x-b"]);
check("a style sheet is never on", [styles.enableStyle("x"), styles.isStyleEnabled("x"), styles.toggleStyle("x")], [false, false, false]);
css.createAndAppendStyle("x");
check("... said once", said("CSS: not available on Phoenix"), 1);

// ---- icons
const icon = icons.CopyIcon({ width: 16, className: "mine" });
check("an icon is an <svg> with its paths", [icon.type, icon.props.viewBox, icon.props.width, icon.props.height, icon.props.className], ["svg", "0 0 24 24", 16, 24, "mine vc-copy-icon"]);
ok("... every one of them", Object.values(icons).every(I => JSON.stringify(I({})).includes("\"d\":") || JSON.stringify(I({})).includes("points")), Object.keys(icons).length);

// ---- @webpack/common: IconUtils, DateUtils, Constants
const user = { id: "100000000000000001", avatar: "a_00ff", discriminator: "0" };
check("IconUtils", [W.IconUtils.getUserAvatarURL(user), W.IconUtils.getUserAvatarURL(user, true, 70), W.IconUtils.getUserAvatarURL({ ...user, avatar: null }), W.IconUtils.getGuildIconURL({ id: "2", icon: null }) ?? null, W.IconUtils.getEmojiURL({ id: "3", animated: true, size: 48 })], [
    "https://cdn.discordapp.com/avatars/100000000000000001/a_00ff.webp?size=128", "https://cdn.discordapp.com/avatars/100000000000000001/a_00ff.webp?size=80&animated=true",
    `https://cdn.discordapp.com/embed/avatars/${Number((100000000000000001n >> 22n) % 6n)}.png`, null, "https://cdn.discordapp.com/emojis/3.webp?size=48&animated=true"]);
const day = new Date(2026, 1, 3, 15, 4, 5);
check("DateUtils", [W.DateUtils.dateFormat(day, "LLLL"), W.DateUtils.dateFormat(day, "YYYY-MM-DD [at] HH:mm:ss"), W.DateUtils.calendarFormat(new Date(new Date().setHours(9, 5, 0, 0))), W.DateUtils.isSameDay(day, new Date(2026, 1, 3, 1)), W.DateUtils.diffAsUnits(0, 90061000)],
    ["Tuesday, February 3, 2026 3:04 PM", "2026-02-03 at 15:04:05", "Today at 9:05 AM", true, { days: 1, hours: 1, minutes: 1, seconds: 1 }]);
const noon = (m, d) => new Date(2026, m, d, 12);
check("... the day after the clocks change is another day", [[8, 26], [8, 27], [3, 4], [3, 5]].map(([m, d]) => W.DateUtils.isSameDay(noon(m, d), noon(m, d + 1))), [false, false, false, false]);
check("Constants", [W.Constants.Endpoints.MESSAGE("1", "2"), W.Constants.Endpoints.REACTIONS("1", "2", "👍"), W.Constants.UserFlags.STAFF], ["/channels/1/messages/2", "/channels/1/messages/2/reactions/%F0%9F%91%8D", 1]);
check("match", [W.match(2).with(1, () => "a").with(2, 3, () => "b").otherwise(() => "c"), W.match({ t: "x" }).with({ t: "x" }, v => v.t).otherwise(() => 0), W.match(9).with(W.P.when(n => n > 5), () => "big").exhaustive()], ["b", "x", "big"]);
const useBear = W.zustandCreate(set => ({ n: 0, more: () => set(s => ({ n: s.n + 1 })) }));
let heard = 0;
useBear.subscribe(() => heard++);
useBear.getState().more();
check("zustandCreate", [useBear.getState().n, heard], [1, 1]);

// ---- what a plugin can only ask for
W.ComponentDispatch.dispatch("INSERT_TEXT", { rawText: "hi", plainText: "hi" });
check("INSERT_TEXT goes into the message box", drafts, ["hi"]);
check("a store that isn't there answers undefined", [W.MediaEngineStore.isSelfMute() ?? null, W.MediaEngineStore.getName(), said("MediaEngineStore.isSelfMute: not available")], [null, "MediaEngineStore", 1]);
W.MediaEngineStore.isSelfMute();
check("... said once", said("MediaEngineStore.isSelfMute"), 1);
let refused = 0;
await W.UploadHandler.promptToUpload().catch(() => refused++);
await updater.update().catch(() => refused++);
check("an action that can't happen fails", refused, 2);
check("findByProps takes no empty store for an answer", [webpack.findByProps("isSelfMute", "nobodyHasThis") === W.MediaEngineStore, webpack.findByProps("getUserAvatarURL", "getGuildIconURL") === W.IconUtils], [false, true]);
const settings = { def: { a: { hidden: true }, b: { hidden: () => true } } };
check("@api/PluginManager", [pm.hasAnyVisibleSettings({ settings }), pm.hasAnyVisibleSettings({ settings: { def: { c: {} } } }), pm.isSettingDisabled(settings, { disabled: () => true })], [false, true, true]);

// ---- components
const nodes = t => [t, ...[t?.props?.children].flat(9).filter(x => x && typeof x === "object").flatMap(nodes)].filter(Boolean);
let clicks = 0;
const press = C.h(W.Clickable, { onClick: () => clicks++ }, "press");
press.props.onClick();
check("Clickable", [press.type, clicks], ["div", 1]);
const colors = [];
const field = nodes(C.h(W.ColorPicker, { color: 0x112233, onChange: c => colors.push(c) })).find(n => n.type === "input");
for (const value of ["#a0b0c0", "#a0b", ""]) field.props.onChange({ currentTarget: { value } });
check("ColorPicker: the colour, only whole ones, none for nothing", [field.props.value, colors], ["#112233", [0xa0b0c0, null]]);
const values = [];
const slide = props => nodes(C.h(W.Slider, { onValueChange: v => values.push(v), ...props })).filter(n => n.type === "button");
slide({ initialValue: 50 })[1].props.onClick(); slide({ initialValue: 100 })[1].props.onClick(); slide({ initialValue: 5, markers: [1, 5, 9], stickToMarkers: true })[0].props.onClick();
check("Slider: a step, not past its end, and to the next marker", values, [55, 1]);
const people = nodes(C.h(W.UserSummaryItem, { users: [user, user, user], max: 2 }));
check("UserSummaryItem: the first ones, then how many more", [people.filter(n => n.type === "img").length, JSON.stringify(people).includes("+1")], [2, true]);

done();

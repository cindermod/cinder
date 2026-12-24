// Node test: ToneIndicators, what it finds in a message and shows under it.
// Run: node runtime/test/toneindicators_test.mjs (needs tools/npm install).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; } });
const { default: P, findIndicators } = await bundle("plugins/toneIndicators", { imports: BOOT_IMPORTS });
C.sync();

const text = el => el == null ? "" : Array.isArray(el) ? el.map(text).join("") : typeof el === "object" ? text(el.props?.children ?? el.children) : String(el);
const under = content => text(P.renderMessageAccessory({ message: { id: "1", content } }));
check("one", under("sure /srs"), "/srs: Serious");
check("several, each once, in their order", under("/j no wait /srs, /J"), "/j: Joking · /srs: Serious");
check("an alias", findIndicators("ok /sarc"), [["sarc", "Sarcastic"]]);
check("the longest one: /srs isn't /s", findIndicators("/srs"), [["srs", "Serious"]]);
check("nothing", ["hello", "", "and/or", "/srsly", "/s/find/replace", "https://a.b/j /unknown"].map(under), ["", "", "", "", "", ""]);
check("not in code", [under("`/j`"), under("```\nrm /s\n```"), under("`x` /j")], ["", "", "/j: Joking"]);
P.settings.store.customIndicators = "jk=Joking; brb = Be right = back;bad;=x; S=Changed";
check("your own, and one that replaces ours", under("/jk /brb /s /bad"), "/jk: Joking · /brb: Be right = back · /s: Changed");
P.settings.store.prefix = "*";
check("a prefix that is markdown, with and without a backslash", [under("ok *j"), under("ok \\*j"), under("ok /j")], ["*j: Joking", "*j: Joking", ""]);
P.settings.store.prefix = "";
check("an empty prefix is the usual one", under("/j"), "/j: Joking");
done();

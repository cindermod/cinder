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

check("double backticks", under("``example /j please`` /srs"), "/srs: Serious");
check("single backticks within double", under("``say `one` /s then `two` /j`` /srs"), "/srs: Serious");
check("multiline code", under("`look\n/j\nhere` /srs"), "/srs: Serious");
check("an escaped backtick is text", under("\\` /srs `code /j`"), "/srs: Serious");
check("a hidden spoiler", under("ok ||wait /j and /s|| /srs"), "/srs: Serious");
check("a spoiler around code and escapes", under("||a `||` /j \\|| /s|| /srs"), "/srs: Serious");
check("multiple spoilers", under("||a /j|| /srs ||b /s||"), "/srs: Serious");
check("an unclosed spoiler is text", under("ok || /srs `` /j ``"), "/srs: Serious");
check("no meaning for a case fold that isn't a name", under("ok /\u017frs"), "");
P.settings.store.customIndicators = "j=First; _j=Backup; _s=Alias; _=Empty";
check("direct name before alias", under("/j /s /"), "/j: First · /s: Alias");
P.settings.store.customIndicators = "_j=Backup; j=First; j=Last; _s=One; _s=Two";
check("direct name after alias, last value of each", under("/j /s"), "/j: Last · /s: Two");
P.settings.store.prefix = "|";
P.settings.store.customIndicators = "spoiler=Hidden";
check("no label for the placeholder", under("||hidden |s|| \\|j"), "|j: Joking");
P.settings.store.prefix = "/";
P.settings.store.customIndicators = "";
check("back to default", under("/j /s"), "/j: Joking · /s: Sarcastic");
done();

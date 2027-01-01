// Node test: Cinder's Parser (Vencord's Parser.parse from @webpack/common). Blocks are drawn (code
// blocks, quotes, headings, subtext, lists); a line takes bold only when all of it is bold, else
// its markers go and the words stay; spoilers stay hidden; mentions, channels, roles, emoji,
// timestamps and links read as Discord shows them.
// Run: node runtime/test/markdown_test.mjs (needs npm install in runtime/tools).
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./quickjs_env.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-markdown-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { Parser } from "@webpack/common";\nexport { formatTimestamp, cacheStats } from "cinder/markdown";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error" });

const stored = new Map();
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Parser, formatTimestamp, cacheStats } = await import(pathToFileURL(bundle).href);
C.sync();
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: {
    user: { id: "1", username: "me" },
    users: [{ id: "7", username: "alice", global_name: "Alice" }],
    guilds: [{ id: "77", name: "Forge", roles: [{ id: "5", name: "Mods" }], channels: [{ id: "300", name: "general", type: 0 }] }],
} }));

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const kids = el => [].concat(el?.props?.children ?? []).filter(x => x != null && x !== false);
const textOf = el => typeof el === "string" ? el : kids(el).map(textOf).join("");
// The parse as [text, style] per block.
const blocks = (src, state) => kids(Parser.parse(src, false, state)[0]).map(b => [textOf(b), b.props.style ?? {}]);
const words = (src, state) => Parser.inlineText(src, state);

check("plain lines, one block each", blocks("hello\nworld").map(b => b[0]), ["hello", "world"]);
check("a line all in bold is bold", blocks("**big news**"), [["big news", { fontWeight: 700 }]]);
check("mixed styles: markers dropped, words kept, no style", blocks("a **b** *c* __d__ ~~e~~ _f_"), [["a b c d e f", {}]]);
check("bold italic", words("***both***"), "both");
check("markers inside inline code stay", words("run `**not bold**` now"), "run **not bold** now");
check("escaped markers stay", words("\\*literal\\*"), "*literal*");
check("snake_case words aren't italics", words("my_var_name"), "my_var_name");
check("spoilers stay hidden", words("the end is ||a twist|| ok"), "the end is [spoiler] ok");
check("user mention by display name; unknown as Discord shows it", words("<@7> and <@!8>"), "@Alice and @unknown-user");
check("role mention needs the server", [words("<@&5>", { guildId: "77" }), words("<@&5>")], ["@Mods", "@unknown-role"]);
check("channel mention", [words("<#300>"), words("<#301>")], ["#general", "#unknown-channel"]);
check("custom emoji by name", words("<:pog:123> <a:dance:456>"), ":pog: :dance:");
check("slash command mention", words("</ban user:789>"), "/ban user");
check("masked link: its label", words("see [the docs](https://example.com/x)"), "see the docs");
check("<url>: the url", words("<https://example.com>"), "https://example.com");
check("@everyone kept", words("@everyone hi"), "@everyone hi");
const d = new Date(1700000000 * 1000);
const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
check("timestamp styles t, T, d", [words("<t:1700000000:t>"), words("<t:1700000000:T>"), words("<t:1700000000:d>")],
    [hm, `${hm}:${String(d.getSeconds()).padStart(2, "0")}`, d.toLocaleDateString()]);
check("timestamp styles s, S", [words("<t:1700000000:s>"), words("<t:1700000000:S>")],
    [`${d.toLocaleDateString()} ${hm}`, `${d.toLocaleDateString()} ${hm}:${String(d.getSeconds()).padStart(2, "0")}`]);
check("timestamp default (f)", words("<t:1700000000>"), `${d.toDateString().slice(4)} ${hm}`);
check("relative timestamps", [formatTimestamp(100, "R", 160000), formatTimestamp(1000, "R", 400000), formatTimestamp(1, "R", 1000)],
    ["1 minute ago", "in 10 minutes", "now"]);

check("code block: its lines, no fences, a box", blocks("before\n```js\nconst a = 1;\nlet b;\n```\nafter").map(b => [b[0], !!b[1].background]),
    [["before", false], ["const a = 1;\nlet b;", true], ["after", false]]);
check("code block: markdown inside is left alone", blocks("```\n**x** <@7>\n```")[0][0], "**x** <@7>");
check("one-line code block", blocks("```inline code```")[0][0], "inline code");
check("L11: an unclosed code block is typed text, as Discord shows it", blocks("```\na\nb").map(b => [b[0], !!b[1].background]), [["```", false], ["a", false], ["b", false]]);
check("L11: a lone ```js is text, not an empty box", blocks("```js").map(b => [b[0], !!b[1].background]), [["```js", false]]);
check("L11: a fence that does close later still makes a block", blocks("x\n```\na\n```").map(b => [b[0], !!b[1].background]), [["x", false], ["a", true]]);
check("L11: after a closed block, a second unclosed fence is text", blocks("```\na\n```\n```\nb").map(b => [b[0], !!b[1].background]), [["a", true], ["```", false], ["b", false]]);
const q = kids(Parser.parse("> quoted **line**\n> two\nafter")[0]);
check("quote: a bar and the quoted lines; then the rest", [kids(q[0]).length, textOf(kids(q[0])[1]), textOf(q[1])], [2, "quoted linetwo", "after"]);
check(">>> quotes everything after", textOf(kids(kids(Parser.parse("a\n>>> b\nc")[0])[1])[1]), "bc");
check("headings", blocks("# One\n## Two\n### Three").map(b => [b[0], b[1].fontSize, b[1].fontWeight]), [["One", 24, 700], ["Two", 20, 700], ["Three", 16, 700]]);
check("#hashtag isn't a heading", blocks("#general")[0][0], "#general");
check("subtext", blocks("-# small print")[0], ["small print", { fontSize: 12, color: "var(--text-muted)" }]);
check("lists", blocks("- one\n* two\n  - nested\n1. first").map(b => [b[0], b[1].paddingLeft]), [["• one", 8], ["• two", 8], ["• nested", 16], ["1. first", 8]]);
check("blank lines dropped", blocks("a\n\n\nb").length, 2);
check("inline mode: one run, newlines as spaces", textOf(Parser.parse("a\n**b**", true)[0]), "a b");
check("empty and null", [blocks("").length, blocks(null).length], [0, 0]);

// ---- the review's cases (#115)
check("M1: ```code on the fence line: all of it is code, no word taken for a language",
    blocks("```const x = 1;\ny```")[0][0], "const x = 1;\ny");
check("M1: a language only when the line ends after it", blocks("```js\nlet a\n```")[0][0], "let a");
check("L2: text after a closing fence on the same line goes on as text",
    blocks("```\ncode\n``` after it").map(b => b[0]), ["code", " after it"]);
check("M2: a spoiler over several lines stays hidden", blocks("a ||secret\nmore secret|| b").map(b => b[0]).join("|").includes("secret"), false);
check("M2: and inside a code block the bars are code", blocks("```\n||x\ny||\n```")[0][0], "||x\ny||");
const quoteKids = src => kids(kids(kids(Parser.parse(src)[0])[0])[1]);
check("M3: quotes don't nest: > inside a quote is text", quoteKids("> > deeper").map(textOf), ["> deeper"]);
const deep = Parser.parse(Array.from({ length: 5000 }, () => ">").join(" ") + " x");
check("M3: 5000 levels of > : one quote, no stack overflow", textOf(kids(kids(deep[0])[0])[1]).endsWith("x"), true);
check("L1: >:( is text, not a quote", blocks(">:( no")[0][0], ">:( no");
check("L3: parse returns an array (Vencord's ReactNode[])", Array.isArray(Parser.parse("x")), true);
const surface = ["parse", "parseTopic", "parseEmbedTitle", "parseEmbedTitleWithoutLinks", "parseInlineReply", "parseGuildVerificationFormRule",
    "parseGuildEventDescription", "parseAutoModerationSystemMessage", "parseForumPostGuidelines", "parseForumPostMostRecentMessage",
    "parseVoiceChannelStatus", "parseToAST", "parseTopicToAST", "parseEmbedTitleToAST", "parseEmbedTitleWithoutLinksToAST",
    "parseInlineReplyToAST", "parseAutoModerationSystemMessageToAST", "reactParserFor"];
check("L3: Vencord's whole Parser surface, each giving an array", surface.filter(k => typeof Parser[k] !== "function"
    || !Array.isArray(k === "reactParserFor" ? Parser[k]({})("x") : Parser[k]("x"))), []);
check("L3: parseGuildEventDescription draws blocks", textOf(kids(Parser.parseGuildEventDescription("# Party\n**bring** food")[0])[1]), "bring food");
check("L3: the rule tables read and call without throwing",
    [typeof Parser.defaultRules.link.react, Parser.defaultRules.text.react({ content: "hi" }), Parser.guildEventRules.em.match("x"), Parser.defaultRules.text.html({ content: "<b>" })],
    ["function", "hi", null, "&#60;b&#62;"]);
check("L3: *ToAST: text nodes with the words", Parser.parseToAST("**a** <@7>"), [{ type: "text", content: "a @Alice" }]);
check("L4: roles by state.channelId's guild", words("<@&5>", { channelId: "300" }), "@Mods");
check("L5: the placeholder can't be faked by the text", words("x \uE0000\uE000 <@7>"), "x \uFFFD0\uFFFD @Alice");
check("L5: and the old NUL one is plain text now", words("a \u00000\u0000 b"), "a \u00000\u0000 b");
check("L6: _ only at word edges", [words("a_b_ c"), words("_x_ y"), words("snake_case_name")], ["a_b_ c", "x y", "snake_case_name"]);
check("nit: an ordered list is numbered on from its first number", blocks("1. a\n1. b\n1. c").map(b => b[0]), ["1. a", "2. b", "3. c"]);
check("L7: the same message parses once (the cached nodes come back)", Parser.parse("cache me **now**")[0] === Parser.parse("cache me **now**")[0], true);
check("L7: a timestamp isn't cached (relative ones change)", Parser.parse("<t:100:R>")[0] === Parser.parse("<t:100:R>")[0], false);
const before = textOf(Parser.parse("hi <@9>")[0]);
C.flux("GUILD_MEMBER_ADD", JSON.stringify({ op: 0, t: "GUILD_MEMBER_ADD", d: { guild_id: "77", user: { id: "9", username: "bob" }, roles: [] } }));
check("L7: a mention not known yet isn't cached: it reads right once the user is known", [before, textOf(Parser.parse("hi <@9>")[0])], ["hi @unknown-user", "hi @bob"]);
check("nit: and starts again after other text", blocks("3. a\n3. b\ntext\n1. c").map(b => b[0]), ["3. a", "4. b", "text", "1. c"]);
// ---- round 2 (#115)
// Blocker: a line's parse time grows linearly. Adversarial lines (markers that never close, links that
// never end) at 4000 characters (Discord's longest message) and at 16000: four times the text takes about
// four times as long. When it was quadratic it took 16 times as long (25 ms and 400 ms here, ~850 ms at
// 4000 in QuickJS). Only the two are compared: how long either takes depends on the machine.
const adversarial = {
    "*": k => "*a ".repeat(k / 3), "**": k => "**a ".repeat(k / 4), "_": k => " _a".repeat(k / 3), "~~": k => "~~a ".repeat(k / 4),
    "[label": k => "[a".repeat(k / 2), "[a](url": k => "[a](https://x".repeat(k / 13), "<url": k => "<https://a".repeat(k / 10),
    "||": k => "||a".repeat(k / 3), "`": k => "`a".repeat(k / 2), "mixed": k => "*_~[<|`".repeat(k / 7), "||\n": k => "||a\n".repeat(k / 4),
};
let salt = 0;
// The processor time of this process: on a busy computer others get their turn in the middle of a long line, and hardly
// ever in a short one. Windows counts it in steps of 16 ms, which is too coarse.
const spent = () => { if (process.platform === "win32") return performance.now(); const { user, system } = process.cpuUsage(); return (user + system) / 1000; };
const timeParse = text => { const t = spent(); Parser.parse(`${text} <t:${salt++}>`); return spent() - t; };
// The best of a few runs of each, taken in turn. Other programs can only make a run slower, so a line that
// looks slow is measured on; one that is quadratic stays so.
function growth(make) {
    const short = make(4000), long = make(16000);
    let at4k = Infinity, at16k = Infinity;
    for (let r = 0; r < 60; r++) {
        at4k = Math.min(at4k, timeParse(short));
        at16k = Math.min(at16k, timeParse(long));
        if (r >= 4 && at16k <= 8 * Math.max(at4k, 0.1)) return "";
    }
    return `${at4k.toFixed(2)} ms at 4000, ${at16k.toFixed(2)} ms at 16000`;
}
const slow = Object.entries(adversarial).map(([name, make]) => [name, growth(make)]).filter(([, why]) => why).map(e => e.join(": "));
check("blocker: adversarial lines parse in linear time (four times the text, well under 16 times as long)", slow, []);
// (that the measuring does see a quadratic one)
const steps = n => { let x = 0; for (let i = 0; i < n; i++) x += i % 7; return x; };
{
    const parse = Parser.parse;
    Parser.parse = text => steps(text.length ** 2 / 8);
    const seen = growth(k => "a".repeat(k));
    Parser.parse = parse;
    check("(and a quadratic one would be seen)", seen !== "", true);
}
check("blocker: nested styles still come off", [words("**a *b* c**"), words("*a **b** c*"), words("~~**x**~~"), words("**a** **b**")], ["a b c", "a b c", "x", "a b"]);
check("blocker: a masked link's label keeps its own markdown", words("[**bold** <@7>](https://x.y)"), "bold @Alice");

check("M4: a spoiler with a | before its newline stays hidden", blocks("||a|b\nsecret||").map(b => b[0]).join("|").includes("secret"), false);
check("M4: a spoiler around a code block stays hidden", blocks("||```\ncode\n```||").map(b => b[0]).join("|").includes("code"), false);
check("M4: one line: a spoiler around inline fences too", words("||```x```||"), "[spoiler]");
check("M4: bars inside a code block are code, a spoiler after it still hides",
    blocks("```\n||a\n```\n||b\nc||").map(b => b[0]), ["||a", "[spoiler]"]);
check("M4: an unclosed || is text", words("a || b"), "a || b");

const ren = src => textOf(Parser.parse(src, true, { guildId: "77" })[0]);
const cachedUser = ren("hey <@7>");
C.flux("USER_UPDATE", JSON.stringify({ op: 0, t: "USER_UPDATE", d: { id: "7", username: "alice", global_name: "Alicia" } }));
check("L9: a renamed user: the cached card reads the new name", [cachedUser, ren("hey <@7>")], ["hey @Alice", "hey @Alicia"]);
const cachedRole = ren("ping <@&5>");
C.flux("GUILD_ROLE_UPDATE", JSON.stringify({ op: 0, t: "GUILD_ROLE_UPDATE", d: { guild_id: "77", role: { id: "5", name: "Moderators" } } }));
check("L9: a renamed role", [cachedRole, ren("ping <@&5>")], ["ping @Mods", "ping @Moderators"]);
C.flux("GUILD_ROLE_DELETE", JSON.stringify({ op: 0, t: "GUILD_ROLE_DELETE", d: { guild_id: "77", role_id: "5" } }));
check("L9: a deleted role", ren("ping <@&5>"), "ping @unknown-role");
const cachedChannel = ren("in <#300>");
C.flux("CHANNEL_UPDATE", JSON.stringify({ op: 0, t: "CHANNEL_UPDATE", d: { id: "300", guild_id: "77", name: "lobby", type: 0 } }));
check("L9: a renamed channel", [cachedChannel, ren("in <#300>")], ["in #general", "in #lobby"]);
const stable = Parser.parse("still **cached**")[0];
C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "1", channel_id: "300", guild_id: "77", content: "x", author: { id: "7", username: "alice", global_name: "Alicia" } } }));
check("L9: an author seen again with the same name doesn't drop the cache", Parser.parse("still **cached**")[0] === stable, true);

check("L10: createReactRules, defaultReactRuleOptions and combineAndInjectMentionRule",
    [typeof Parser.createReactRules(Parser.defaultReactRuleOptions).text.react, typeof Parser.defaultReactRuleOptions,
        Object.keys(Parser.combineAndInjectMentionRule({ a: 1 }, { match: () => null })), Object.keys(Parser.combineAndInjectMentionRule({ a: 1 }, { b: 2 }))],
    ["function", "object", ["a", "mention"], ["a", "b"]]);

check("L12: a <link> is shown as typed, escapes and backticks too", [words("<https://a\\_b>"), words("<https://a`b`c>")], ["https://a\\_b", "https://a`b`c"]);
check("L12: no private-use marker ever reaches the text", [words("<https://a\\_b> `<@7>` \\*"), words("[`x`](https://a.b) <https://q\\*>")].join("").includes("\uE000"), false);
check("L12: a mention in inline code stays code", words("`<@7>` <@7>"), "<@7> @Alicia");
// ---- round 3: spoilers around code and escapes, and the 10 nits
const hidden = src => !blocks(src).map(b => b[0]).join("|").includes("secret");
check("spoiler after inline code holding ||: the multi-line spoiler stays hidden", [hidden("`||` then ||a\nsecret||"), hidden("``||`` then ||a\nsecret||")], [true, true]);
check("spoiler after an escaped bar: stays hidden", [hidden("\\|| then ||a\nsecret||"), hidden("\\|\\| then ||a\nsecret||")], [true, true]);
check("... and the code's bars show as typed", blocks("`||` then ||a\nsecret||")[0][0].startsWith("|| then"), true);
check("bars inside inline code don't close a spoiler", hidden("||a\n`||` secret||"), true);
const oneLine = ["||a `||` secret||", "||a \\|| secret||", "||a ``||`` secret||"];
check("one line: a || in inline code or after an escape inside a spoiler doesn't end it",
    [oneLine.map(x => blocks(x)[0][0]), oneLine.map(x => textOf(Parser.parse(x, true)[0])), oneLine.map(x => Parser.parseToAST(x)[0].content), oneLine.map(x => words(x))],
    [Array(3).fill("[spoiler]"), Array(3).fill("[spoiler]"), Array(3).fill("[spoiler]"), Array(3).fill("[spoiler]")]);
check("inlineText called directly hides multi-line spoilers too", words("a ||x\nsecret|| b"), "a [spoiler] b");
const shape = src => blocks(src).map(b => [b[0], !!b[1].background]);
check("nit: text after a closing ``` is text, not a quote or list", [shape("```x``` > hi"), shape("```x``` - item")],
    [[["x", true], [" > hi", false]], [["x", true], [" - item", false]]]);
check("nit: a code block opened mid-line", shape("text ```code``` more"), [["text ", false], ["code", true], [" more", false]]);
check("nit: two on one line, and one running to a later line", [shape("a ```b``` c ```d``` e"), shape("say ```\nx\n``` ok")],
    [[["a ", false], ["b", true], [" c ", false], ["d", true], [" e", false]], [["say ", false], ["x", true], [" ok", false]]]);
check("nit: an unclosed ``` mid-line is text", shape("a ```b"), [["a ```b", false]]);
check("nit: a language with trailing spaces is code", blocks("```js  \ncode```")[0][0], "js  \ncode");
check("nit: __ underlines anywhere; _a__ stays as typed", [words("a__b__c"), words("_a__"), words("__x__")], ["abc", "_a__", "x"]);
check("nit: * and ** mid-word, as Discord", [words("a*b*c"), words("**a**b"), words("x***y***z")], ["abc", "ab", "xyz"]);
check("... but a ** body can't end on a lone * (stays nested)", words("*a **b** c*"), "a b c");
check("nit: an indented > is a quote", kids(Parser.parse(" > x\n  > y")[0]).length === 1 && textOf(kids(kids(Parser.parse(" > x\n  > y")[0])[0])[1]), "xy");
const kept = Parser.parse("keep me around")[0];
for (let k = 0; k < 400; k++) { Parser.parse(`filler ${k}`); if (k % 50 === 0) Parser.parse("keep me around"); }
Parser.parse("keep me around");
for (let k = 400; k < 600; k++) Parser.parse(`filler ${k}`);
check("nit: the cache drops the least recently used (a card shown again stays)", Parser.parse("keep me around")[0] === kept, true);
const got = Parser.parse("mutate me");
got.push("junk");
check("nit: each call gets its own array (a caller's push doesn't reach the next)", Parser.parse("mutate me").length, 1);
const big = "word ".repeat(4000);
check("nit: a text over 16K characters isn't cached", Parser.parse(big)[0] === Parser.parse(big)[0], false);
for (let k = 0; k < 60; k++) Parser.parse(`${k} ${"y".repeat(15000)}`);
check("nit: the cache holds at most 512K characters", cacheStats().chars <= 512 * 1024 && cacheStats().items < 60, true);
Parser.defaultRules.text.react = node => `!${node.content}`;
check("nit: rule tables can be changed by a port", Parser.defaultRules.text.react({ content: "a" }), "!a");
check("... and each table is its own", Parser.guildEventRules.text.react({ content: "a" }), "a");
process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

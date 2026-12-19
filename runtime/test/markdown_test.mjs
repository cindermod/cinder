// Node test: Cinder's Parser (Vencord's Parser.parse from @webpack/common). Blocks are drawn (code
// blocks, quotes, headings, subtext, lists); a line takes bold only when all of it is bold, else
// its markers go and the words stay; spoilers stay hidden; mentions, channels, roles, emoji,
// timestamps and links read as Discord shows them.
// Run: node runtime/test/markdown_test.mjs (needs npm install in runtime/tools).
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
fs.writeFileSync(entry, `export { Parser } from "@webpack/common";\nexport { formatTimestamp } from "cinder/markdown";\n`);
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
const { Parser, formatTimestamp } = await import(pathToFileURL(bundle).href);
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
const blocks = (src, state) => kids(Parser.parse(src, false, state)).map(b => [textOf(b), b.props.style ?? {}]);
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
check("timestamp default (f)", words("<t:1700000000>"), `${d.toDateString().slice(4)} ${hm}`);
check("relative timestamps", [formatTimestamp(100, "R", 160000), formatTimestamp(1000, "R", 400000), formatTimestamp(1, "R", 1000)],
    ["1 minute ago", "in 10 minutes", "now"]);

check("code block: its lines, no fences, a box", blocks("before\n```js\nconst a = 1;\nlet b;\n```\nafter").map(b => [b[0], !!b[1].background]),
    [["before", false], ["const a = 1;\nlet b;", true], ["after", false]]);
check("code block: markdown inside is left alone", blocks("```\n**x** <@7>\n```")[0][0], "**x** <@7>");
check("one-line code block", blocks("```inline code```")[0][0], "inline code");
check("unclosed code block runs to the end", blocks("```\na\nb")[0][0], "a\nb");
const q = kids(Parser.parse("> quoted **line**\n> two\nafter"));
check("quote: a bar and the quoted lines; then the rest", [kids(q[0]).length, textOf(kids(q[0])[1]), textOf(q[1])], [2, "quoted linetwo", "after"]);
check(">>> quotes everything after", textOf(kids(kids(Parser.parse("a\n>>> b\nc"))[1])[1]), "bc");
check("headings", blocks("# One\n## Two\n### Three").map(b => [b[0], b[1].fontSize, b[1].fontWeight]), [["One", 24, 700], ["Two", 20, 700], ["Three", 16, 700]]);
check("#hashtag isn't a heading", blocks("#general")[0][0], "#general");
check("subtext", blocks("-# small print")[0], ["small print", { fontSize: 12, color: "var(--text-muted)" }]);
check("lists", blocks("- one\n* two\n  - nested\n1. first").map(b => [b[0], b[1].paddingLeft]), [["• one", 8], ["• two", 8], ["• nested", 16], ["1. first", 8]]);
check("blank lines dropped", blocks("a\n\n\nb").length, 2);
check("inline mode: one run, newlines as spaces", textOf(Parser.parse("a\n**b**", true)), "a b");
check("empty and null", [blocks("").length, blocks(null).length], [0, 0]);

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);

// Writes the tables in docs/host-contract.md and docs/mobile-plugins.md from contract.json and plugins.json, and checks
// contract.json against the code: every __native function belongs to exactly one feature. Nothing in them comes from a
// plugin's file, so a plugin never makes them out of date.
//   node runtime/host/table.mjs [--check]     --check: only say whether the pages are up to date
//   node runtime/host/table.mjs --plugins     what each plugin's file says it needs on a phone (needs.mjs)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = p => fileURLToPath(new URL(p, import.meta.url));
const read = p => readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const { features, hooks, choices, itself, closed } = JSON.parse(read("contract.json"));
const decided = JSON.parse(read("plugins.json"));
const problems = [];

const natives = [...read("../core/js.cpp").matchAll(/\{"([a-zA-Z]+)", (?:cinder_)?n_/g)].map(m => m[1]);
const listed = features.flatMap(f => f.functions);
for (const n of natives) if (!itself[n] && listed.filter(x => x === n).length !== 1) problems.push(`__native.${n} must be in exactly one feature`);
for (const n of listed) if (!natives.includes(n)) problems.push(`contract.json names __native.${n}, which js.cpp doesn't have`);

const gateway = JSON.parse(read("gateway.json"));
const { NEVER, makeFilter } = await import("./gateway.mjs");
for (const [name, fields] of [...Object.entries(gateway.shapes), ...Object.entries(gateway.events)]) for (const f of [fields].flat())
    if (NEVER.test(f.split(":")[0])) problems.push(`gateway.json: ${name} must not pass on ${f}`);
try { makeFilter(gateway); } catch (e) { problems.push(e.message); }

for (const [name, c] of Object.entries(choices)) {
    const { min, max, step } = c.range ?? {}, good = c.range ? !c.values && min < max && step > 0 && Number.isInteger((max - min) / step) : c.values?.length;
    if (!hooks[c.hook] || !good || !c.name || !c.what) problems.push(`contract.json: the choice ${name} needs a hook, values or a range, a name and what it is`);
}
const folders = readdirSync(at("../plugins"), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
for (const [list, entries] of Object.entries(decided)) for (const f of Object.keys(entries)) if (!folders.includes(f)) problems.push(`plugins.json: ${list} has ${f}, but there is no such plugin`);
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }

const code = a => a.map(x => `\`${x}\``).join(" ");
const row = cells => `| ${cells.join(" | ")} |`;
const table = (head, rows) => [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");

const reasons = entries => table(["Plugin", "Why"], Object.entries(entries).map(([folder, why]) => [`\`${folder}\``, why]));
const between = (name, text) => [new RegExp(`(<!-- ${name} -->\\n)[^]*?(<!-- /${name} -->)`), (_, a, b) => `${a}\n${text}\n\n${b}`];
const page = read("../../docs/mobile-plugins.md")
    .replace(...between("decided", `**No use on a phone** (\`leftOut\`)

${reasons(decided.leftOut)}

**Not something Cinder does on phones** (\`offLimits\`). Nothing there works around paid features, DRM or Discord’s rollout.

${reasons(decided.offLimits)}

**Said on the plugin’s page** (\`notes\`)

${table(["Plugin", "Note"], Object.entries(decided.notes).map(([folder, text]) => [`\`${folder}\``, text]))}`))
    .replace(...between("places", table(["Host function", "Size", "Where in the React Native client", "Android"],
        features.filter(f => f.phones !== "no" && f.reactNative).map(f => [`\`${f.id}\``, f.size || "-", f.reactNative, f.note ? `${f.android}. ${f.note}` : f.android]))));
const sources = readdirSync(at("../js"), { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".js")).sort();
const text = Object.fromEntries(sources.map(f => [f.replace(/\.js$/, ""), read(`../js/${f}`)]));
const callers = f => Object.keys(text).filter(k => f.functions.some(n => new RegExp(`(?:\\bN|\\bnative|__native)(?: as any\\))?\\??\\.${n}\\b`).test(text[k])));
const list = table(["Feature", "What it does", "`__native`", "`__cinder`", "Called from"],
    features.map(f => [`\`${f.id}\``, f.what, code(f.functions) || "-", code(f.calls) || "-", callers(f).join(", ") || "-"]));
const contract = read("../../docs/host-contract.md")
    .replace(...between("features", list))
    .replace(...between("choices", table(["Choice", "Values", "What it decides"],
        Object.entries(choices).map(([name, c]) => [`\`${name}\``, c.range ? `${c.range.min} to ${c.range.max} in steps of ${c.range.step}` : c.values.map(v => `\`${JSON.stringify(v)}\``).join(" "), c.what]))));

for (const [name, want] of [["mobile-plugins.md", page], ["host-contract.md", contract]]) {
    const out = at(`../../docs/${name}`);
    if (!process.argv.includes("--check")) { writeFileSync(out, want); continue; }
    let now = "";
    try { now = readFileSync(out, "utf8").replace(/\r\n/g, "\n"); } catch { }
    if (now !== want) { console.error(`docs/${name} is out of date: run node runtime/host/table.mjs`); process.exitCode = 1; }
}
console.log(`${folders.length} plugins, ${features.length} features, ${natives.length} native functions`);

if (process.argv.includes("--plugins")) {
    const { runtime } = await import("./build.mjs");
    const { info } = await runtime();
    const list = needs => needs.map(n => [n].flat().join(" or ")).join(", ") || "-";
    for (const p of info.plugins.sort((a, b) => a.name.localeCompare(b.name, "en")))
        process.stdout.write(p.leftOut ? `${p.name}: left out. ${p.leftOut}\n` : `${p.name}\n    needs: ${list(p.needs)}\n    also uses: ${p.also.join(", ") || "-"}\n`);
}

// Writes the tables in docs/host-contract.md and docs/mobile-plugins.md from contract.json and plugins.json, and checks
// contract.json against the code: every __native function belongs to exactly one feature. Nothing in them comes from a
// plugin's file, so a plugin never makes them out of date.
//   node runtime/host/table.mjs [--check]     --check: only say whether the pages are up to date
//   node runtime/host/table.mjs --plugins     what each plugin's file says it needs on a phone (needs.mjs), and how many have
//                                             that in Discord's React Native client on iOS today
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = p => fileURLToPath(new URL(p, import.meta.url));
const read = p => readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const { features, hooks, choices, itself, closed, protects } = JSON.parse(read("contract.json"));
const decided = JSON.parse(read("plugins.json"));
const problems = [];

const natives = [...read("../core/js.cpp").matchAll(/\{"([a-zA-Z]+)", (?:cinder_)?n_/g)].map(m => m[1]);
const listed = features.flatMap(f => f.functions);
for (const n of natives) if (!itself[n] && listed.filter(x => x === n).length !== 1) problems.push(`__native.${n} must be in exactly one feature`);
const coming = features.filter(f => f.coming).flatMap(f => f.functions);   // and once js.cpp has them, "coming" must go
for (const n of coming) if (natives.includes(n)) problems.push(`contract.json: js.cpp has __native.${n}, so it isn't "coming" any more`);
for (const n of listed) if (!natives.includes(n) && !coming.includes(n)) problems.push(`contract.json names __native.${n}, which js.cpp doesn't have`);

const gateway = JSON.parse(read("gateway.json"));
const { NEVER, makeFilter } = await import("./gateway.mjs");
for (const [name, fields] of [...Object.entries(gateway.shapes), ...Object.entries(gateway.events)]) for (const f of [fields].flat())
    if (NEVER.test(f.split(":")[0])) problems.push(`gateway.json: ${name} must not pass on ${f}`);
try { makeFilter(gateway); } catch (e) { problems.push(e.message); }

// What plugins may change: only fields they may see. test/phone_gateway.rewrite_test.mjs checks the plugins there.
for (const events of Object.values(JSON.parse(read("changes.json")))) for (const [type, fields] of Object.entries(events)) for (const field of Object.keys(fields)) {
    const seen = [gateway.events[type] ?? []].flat().flatMap(n => gateway.shapes[n] ?? [n]).map(n => n.split(":")[0]);
    if (field !== "drop" && !seen.includes(field)) problems.push(`changes.json: gateway.json doesn't name ${field} of ${type}`);
}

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
    .replace(...between("protects", table(["Word", "What waits"], Object.entries(protects).map(([word, p]) => [`\`${word}\``, p.notYet ? `${p.holds} Not yet: a plugin that says this isn’t built.` : p.holds]))))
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
    // What there is today, from the files: both halves of a feature, or the system's. Loader.m leaves out what isn't ready.
    const names = folder => readdirSync(at(folder)).map(f => f.replace(/\.\w+$/, ""));
    const halves = new Set(names("features")), client = new Set(names("react-native")), ios = readdirSync(at("../platform/ios/Framework")).filter(f => f.endsWith(".swift")).map(f => read(`../platform/ios/Framework/${f}`)).join("");
    const swift = new Set([...names("../platform/ios/System"), ...[...ios.matchAll(/@objc\(CinderSystem_(\w+)\)\nfinal class/g)].map(m => m[1].replace(/_/g, "."))]);
    const left = /NSArray \*notReady = @\[(.*?)\];/.exec(read("../platform/ios/Loader/Loader.m"));
    // Without this line nobody knows what is off, and the count would be too high.
    if (!left) { console.error("Loader.m: the list of what isn't ready (notReady = @[...]) isn't there. Change table.mjs with it."); process.exit(1); }
    const off = [...left[1].matchAll(/@"([^"]+)"/g)].map(m => m[1]);
    const there = id => {
        if (id === "core" || swift.has(id)) return true;
        if (off.includes(id)) return false;
        const [, as, alone] = halves.has(id) && /as: "([^"]+)"|(alone): true/.exec(read(`features/${id}.js`)) || [];
        return as ? there(as) : !!alone || client.has(id) && (halves.has(id) || id.startsWith("hook."));
    };
    const { info } = await (await import("./build.mjs")).runtime(folders);
    const list = needs => needs.map(n => [n].flat().join(" or ")).join(", ") || "-", say = text => process.stdout.write(`${text}\n`);
    const count = { "have everything they use": 0, "work without a part, which their page names": 0, "wait for something": 0, "left out": 0 }, one = (what, text) => { count[what]++; say(text); };
    for (const p of info.plugins.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
        if (p.leftOut) { one("left out", `${p.name}: left out. ${p.leftOut}`); continue; }
        const lacks = p.needs.filter(n => ![n].flat().some(there)), without = [...p.needs.flat(), ...p.also].filter(f => !there(f));
        one(lacks.length ? "wait for something" : without.length ? "work without a part, which their page names" : "have everything they use",
            `${p.name}${lacks.length ? `: waits for ${list(lacks)}` : without.length ? `: without ${without.join(", ")}` : ""}\n    needs: ${list(p.needs)}\n    also uses: ${p.also.map(f => there(f) ? f : `${f} (not there)`).join(", ") || "-"}${p.protects ? `\n    protects: ${p.protects.join(", ")}` : ""}`);
    }
    say(Object.entries(count).map(([what, n]) => `${n} ${what}`).join(", "));
}

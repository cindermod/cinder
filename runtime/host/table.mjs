// Writes docs/mobile-plugins.md and the list in docs/host-contract.md from contract.json and plugins.json, and checks both against the code:
// every __native function belongs to exactly one feature. A plugin without an entry is only listed, so
// a pull request for a new plugin doesn't have to touch these files.
//   node runtime/host/table.mjs [--check]     --check: only say whether the pages are up to date
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = p => fileURLToPath(new URL(p, import.meta.url));
const read = p => readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const { features, hooks, choices, itself, closed, protects } = JSON.parse(read("contract.json"));
const plugins = JSON.parse(read("plugins.json"));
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

// What plugins may change: only fields they may see, and each for a plugin that says it needs that.
for (const [kind, events] of Object.entries(JSON.parse(read("changes.json")))) for (const [type, fields] of Object.entries(events)) for (const [field, names] of Object.entries(fields)) {
    const seen = [gateway.events[type] ?? []].flat().flatMap(n => gateway.shapes[n] ?? [n]).map(n => n.split(":")[0]);
    if (field !== "drop" && !seen.includes(field)) problems.push(`changes.json: gateway.json doesn't name ${field} of ${type}`);
    for (const n of names) if (![...plugins[n]?.needs ?? [], ...plugins[n]?.also ?? []].includes(`gateway.${kind}`)) problems.push(`changes.json: ${n} doesn't need gateway.${kind} (${type} ${field})`);
}

const ids = new Set([...features, ...closed].map(f => f.id));
for (const [name, c] of Object.entries(choices)) {
    const { min, max, step } = c.range ?? {}, good = c.range ? !c.values && min < max && step > 0 && Number.isInteger((max - min) / step) : c.values?.length;
    if (!hooks[c.hook] || !good || !c.name || !c.what) problems.push(`contract.json: the choice ${name} needs a hook, values or a range, a name and what it is`);
}
const folders = readdirSync(at("../plugins"), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
const unknown = folders.filter(f => !plugins[f]);
if (unknown.length) console.warn(`not looked at for phones yet (plugins.json): ${unknown.join(", ")}`);
const named = {};
for (const [folder, p] of Object.entries(plugins)) {
    for (const id of [...p.needs ?? [], ...p.oneOf ?? [], ...p.also ?? []]) if (!ids.has(id)) problems.push(`${folder}: unknown feature ${id}`);
    if (p.verdict === "hook" && !hooks[p.hook]) problems.push(`${folder}: unknown hook ${p.hook}`);
    if (!folders.includes(folder)) { named[folder] = folder[0].toUpperCase() + folder.slice(1); continue; }   // on another branch
    const files = readdirSync(at(`../plugins/${folder}`));
    if (files.some(f => f.endsWith(".cpp")) !== !!p.cpp) problems.push(`${folder}: the C++ entry doesn't match its files`);
    const index = files.find(f => /^index\.(tsx?|jsx?)$/.test(f));
    named[folder] = index && /\bname:\s*["']([^"']+)["']/.exec(read(`../plugins/${folder}/${index}`).split("definePlugin(").at(-1))?.[1] || folder;
}
for (const [folder, p] of Object.entries(plugins)) for (const w of p.protects ? p.protects.words ?? [] : []) if (!protects[w]) problems.push(`${folder}: contract.json has no word "${w}" in protects`);
if (problems.length) { console.error(problems.join("\n")); process.exit(1); }

const all = Object.entries(plugins).map(([folder, p]) => ({ folder, name: named[folder], needs: [], oneOf: [], ...p, also: [...p.oneOf ?? [], ...p.also ?? []] }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
// A plugin that can't work without something phones don't have for now.
const never = new Set([...features.filter(f => f.phones === "no"), ...closed].map(f => f.id));
for (const p of all) if (p.verdict === "as-is" && p.needs.some(id => never.has(id))) p.verdict = "later";
const by = v => all.filter(p => p.verdict === v);
const wanted = [...by("as-is"), ...by("hook")];
const code = a => a.map(x => `\`${x}\``).join(" ");
const row = cells => `| ${cells.join(" | ")} |`;
const table = (head, rows) => [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");

// The parts of the work: each can be built on its own once the foundation is there.
const PARTS = [
    ["Foundation (phase 2)", "core settings.open settings.pages settings.component message.send fetch clipboard links"],
    ["1. Reading events, requests to Discord", "gateway.events rest http.request http.block http.url"],
    ["2. Menus, windows, messages to the user", "toast notice notify navigate modal menu.message menu.user menu.channel menu.guild menu.role menu.expression menu.element"],
    ["3. Message box and commands", "commands composer.text composer.refuse slot.chatbar"],
    ["4. Message rows", "text.messageHeader text.authorName text.replyName slot.message image.inline redraw message.click"],
    ["5. Lists and other places", "text.memberRow text.dmRow text.channelRow text.typing color.user slot.serverList slot.account slot.settingsFooter"],
    ["6. System", "files.pick image.decode speech links.hook"],
    ["7. Changing what Discord receives and shows of you", "activity.hide activity.own gateway.rewrite gateway.inject http.response"],
    ["8. One hook per plugin", "choices voice.elapsed native.lists theme"],
].map(([name, list]) => ({ name, ids: list.split(" ") }));
const inParts = PARTS.flatMap(p => p.ids);
const used = new Set(wanted.flatMap(p => [...p.needs, ...p.also]));
for (const id of used) if (!inParts.includes(id) && !never.has(id)) { console.error(`${id} is in no part`); process.exit(1); }

const have = new Set(), done = new Set();
const parts = PARTS.map(part => {
    part.ids.forEach(id => have.add(id));
    const fresh = wanted.filter(p => !done.has(p) && p.needs.every(id => have.has(id)) && (p.verdict !== "hook" || part.name.startsWith("8")));
    fresh.forEach(p => done.add(p));
    return [part.name, code(part.ids), String(fresh.length), String(done.size), fresh.map(p => p.name).join(", ") || "-"];
});
if (done.size !== wanted.length) { console.error("not every plugin is finished by a part"); process.exit(1); }

const usedBy = features.map(f => ({
    ...f, needs: wanted.filter(p => p.needs.includes(f.id)), also: wanted.filter(p => p.also.includes(f.id)),
})).filter(f => f.needs.length + f.also.length).sort((a, b) => b.needs.length - a.needs.length || b.also.length - a.also.length || a.id.localeCompare(b.id));

// What there is today in Discord's React Native client on iOS, from the files: both halves of a feature, or the
// system's. Loader.m leaves out what isn't ready.
const names = folder => readdirSync(at(folder)).map(f => f.replace(/\.\w+$/, ""));
const halves = new Set(names("features")), client = new Set(names("react-native")), ios = readdirSync(at("../platform/ios/Framework")).filter(f => f.endsWith(".swift")).map(f => read(`../platform/ios/Framework/${f}`)).join("");
const swift = new Set([...names("../platform/ios/System"), ...[...ios.matchAll(/@objc\(CinderSystem_(\w+)\)\nfinal class/g)].map(m => m[1].replace(/_/g, "."))]);
const left = /NSArray \*notReady = @\[(.*?)\];/.exec(read("../platform/ios/Loader/Loader.m"));
// Without this line nobody knows what is off, and the count would be too high.
if (!left) { console.error("Loader.m: the list of what isn't ready (notReady = @[...]) isn't there. Change table.mjs with it."); process.exit(1); }
const off = [...left[1].matchAll(/@"([^"]+)"/g)].map(m => m[1]);
function there(id) {
    if (id === "core" || swift.has(id)) return true;
    if (off.includes(id)) return false;
    const [, as, alone] = halves.has(id) && /as: "([^"]+)"|(alone): true/.exec(read(`features/${id}.js`)) || [];
    return as ? there(as) : !!alone || client.has(id) && (halves.has(id) || id.startsWith("hook."));
}
// The ones that a feature does here instead: helpers: { VcNarrator: { speak: ... } }.
const helpers = (name, id) => (new RegExp(`\\b${name}: \\{\\n([^]*?)\\n {8,12}\\},`).exec(/helpers: \{[^]*/.exec(read(`features/${id}.js`))?.[0] ?? "")?.[1].match(/^\s*\w+(?=:)/gm) ?? []).map(s => s.trim());
// A plugin that calls its own C++ doesn't work without it, whatever else is there. Native?.x() and Native.x!() ask first.
function ownNative(folder, plugin) {
    const text = readdirSync(at(`../plugins/${folder}`), { recursive: true }).filter(f => /\.[jt]sx?$/.test(f)).map(f => read(`../plugins/${folder}/${f}`)).join("\n");
    const name = /(\w+) = VencordNative\.pluginHelpers/.exec(text)?.[1];
    const here = new Set([...halves].filter(id => id !== "lib" && there(id)).flatMap(id => helpers(plugin, id)));
    return name ? [...new Set([...text.matchAll(new RegExp(`\\b${name}\\.(\\w+)\\(`, "g"))].map(m => m[1]))].filter(f => !here.has(f)) : [];
}
const lacks = p => [...[...p.needs, ...(p.hook ? [`hook.${p.hook}`] : [])].filter(id => !there(id)).map(id => `\`${id}\``), ...(p.oneOf.length && !p.oneOf.some(there) ? [`one of ${code(p.oneOf)}`] : []), ...(folders.includes(p.folder) && ownNative(p.folder, p.name).length ? [`its own C++ (${ownNative(p.folder, p.name).join(", ")})`] : [])];
const waiting = all.filter(p => ["as-is", "hook", "later"].includes(p.verdict)).map(p => ({ ...p, lacks: lacks(p) })).filter(p => p.lacks.length);
const works = v => by(v).filter(p => !waiting.some(w => w.folder === p.folder)).length;

const page = `# Plugins on phones

Made by \`node runtime/host/table.mjs\` from \`runtime/host/contract.json\` and \`runtime/host/plugins.json\`. Change those, not this page. What the names mean is in [host-contract.md](host-contract.md).

This is a plan from reading the code. Nothing in it has been tested on a phone yet, except TextReplace and SendTimestamps.

| | Plugins |
| --- | --- |
| Work from their normal file once the host functions exist | ${by("as-is").length} |
| Also need a hook of their own in the phone client | ${by("hook").length} |
| Need something phones don’t have for now | ${by("later").length} |
| Left out of the port | ${by("ask").length} |
| Make no sense on a phone | ${by("no").length} |
| **All** | **${all.length}** |

## What plugins protect

While such a plugin is on and can’t do its work, exactly this waits for the user, or isn’t sent ([host-contract.md](host-contract.md)).

${table(["Word", "What waits", "Plugins"], Object.entries(protects).map(([word, p]) => [word, p.holds, all.filter(x => x.protects?.words.includes(word)).map(x => x.name).join(", ") || "-"]))}

## Today

What Discord’s React Native client on iOS has now, counted from the files in this repository. "Works" means that every part a plugin needs is there. It doesn’t mean that somebody has tried it on a phone.

| | Plugins |
| --- | --- |
| Works from the same file as on desktop | ${works("as-is")} |
| Works, with a part of its own for phones | ${works("hook")} |
| Waits for something | ${waiting.length} |
| Left out on purpose | ${by("ask").length} |
| Makes no sense on a phone, or can’t be there | ${by("no").length} |

${table(["Waits", "For"], waiting.map(p => [p.name, p.lacks.join(" ")]))}

## Order of the work

"New" is how many plugins have everything they need once that part is there too, if the parts are built in this order.

${table(["Part", "Host functions", "New", "Total", "Plugins"], parts)}

## Host functions by number of plugins

"Needed by" are plugins that don't work without it. "Better with" are plugins that lose a part. Size is a guess for the React Native client: S small, M medium, L large.

${table(["Host function", "Needed by", "Better with", "Size", "Where in the React Native client"],
    usedBy.map(f => [`\`${f.id}\``, String(f.needs.length), String(f.also.length), f.size || "-", f.reactNative]))}

## Plugins that work from their normal file

"Android" says whether the same contract is enough there: *different* means the Android host needs its own code for something that iOS solves in another way.

${table(["Plugin", "Needs", "Better with", "On a phone", "Android"],
    by("as-is").map(p => [p.name, code(p.needs), code(p.also) || "-", p.phone ?? "Same as on desktop.", p.android]))}

## Plugins that need a hook of their own

Their work is done in C++ on desktop, inside one Discord view. The phone client needs its own version of that hook, kept in the host.

${table(["Plugin", "Hook", "Needs", "On a phone", "Android"],
    by("hook").map(p => [p.name, hooks[p.hook], code(p.needs) || "-", p.phone ?? "Same as on desktop.", p.android]))}

## Plugins that have to wait

Changing what this device tells Discord about itself (\`gateway.send\`) isn’t available on phones for now. Neither are addresses that sign in, list logins or give a token (\`signin\`), and there are no exceptions for one plugin.

${table(["Plugin", "Waits for", "On a phone"], by("later").map(p => [p.name, code(p.needs.filter(id => never.has(id))), p.phone ?? "Same as on desktop."]))}

## Plugins left out of the port

Nothing on phones works around paid features, DRM or Discord’s rollout. These come close to that or cross it.

${table(["Plugin", "Why"], by("ask").map(p => [p.name, p.why]))}

## Plugins that make no sense on a phone

${table(["Plugin", "Why"], by("no").map(p => [p.name, p.why]))}

## Plugins with C++

"One file" says whether the C++ could move into the shared core, so that the plugin is a single file on every platform.

${table(["Plugin", "What the C++ does", "One file?"], all.filter(p => p.cpp).map(p => [p.name, p.cpp.does, p.cpp.shared]))}
`;
const sources = readdirSync(at("../js"), { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => f.endsWith(".js")).sort();
const text = Object.fromEntries(sources.map(f => [f.replace(/\.js$/, ""), read(`../js/${f}`)]));
for (const folder of folders) text[`plugin ${named[folder]}`] = readdirSync(at(`../plugins/${folder}`), { recursive: true })
    .filter(f => /\.[tj]sx?$/.test(f)).map(f => read(`../plugins/${folder}/${f}`)).join("\n");
const callers = f => Object.keys(text).filter(k => f.functions.some(n => new RegExp(`(?:\\bN|\\bnative|__native)(?: as any\\))?\\??\\.${n}\\b`).test(text[k])));
const list = table(["Feature", "What it does", "`__native`", "`__cinder`", "Called from"],
    features.map(f => [`\`${f.id}\``, f.what, code(f.functions) || "-", code(f.calls) || "-", callers(f).join(", ") || "-"]));
const contract = read("../../docs/host-contract.md")
    .replace(/(<!-- features -->\n)[^]*?(<!-- \/features -->)/, (_, a, b) => `${a}\n${list}\n\n${b}`)
    .replace(/(<!-- choices -->\n)[^]*?(<!-- \/choices -->)/, (_, a, b) => `${a}\n${table(["Choice", "Values", "What it decides"],
        Object.entries(choices).map(([name, c]) => [`\`${name}\``, c.range ? `${c.range.min} to ${c.range.max} in steps of ${c.range.step}` : c.values.map(v => `\`${JSON.stringify(v)}\``).join(" "), c.what]))}\n\n${b}`);

for (const [name, want] of [["mobile-plugins.md", page], ["host-contract.md", contract]]) {
    const out = at(`../../docs/${name}`);
    if (!process.argv.includes("--check")) { writeFileSync(out, want); continue; }
    let now = "";
    try { now = readFileSync(out, "utf8").replace(/\r\n/g, "\n"); } catch { }
    if (now !== want) { console.error(`docs/${name} is out of date: run node runtime/host/table.mjs`); process.exitCode = 1; }
}
console.log(`${all.length} plugins, ${features.length} features, ${natives.length} native functions`);

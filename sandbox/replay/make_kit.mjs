// Puts the folder for a replay run together, on the PC:
//   node make_kit.mjs --out <new folder> [--app <patched build>] [--plugins <folder with test plugins>] [--only 4,13,27]
// Without --app the machine must have Discord and Cinder installed; steps about the launcher need that.
// It only copies into a new folder. It starts nothing and changes nothing else.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));

export function makeKit({ app, out, plugins, only, node = process.execPath }) {
    if (!out) throw new Error("--out is needed");
    if (app) for (const f of ["Discord.exe", "cindercore.dll", "vp-symbols.json"]) if (!fs.existsSync(path.join(app, f)) && !(f === "cindercore.dll" && fs.existsSync(path.join(app, "vpcore.dll")))) throw new Error(`${app} is no build patched with Cinder: ${f} is missing`);
    out = path.resolve(out);
    if (/[<>&"]/.test(out)) throw new Error("a folder name with < > & or \" can't go into the .wsb file");
    if (fs.existsSync(out)) throw new Error(`${out} exists already; take a new folder`);
    const kit = path.join(out, "kit"), user = path.join(kit, "userplugins"), results = path.join(out, "results");
    fs.mkdirSync(user, { recursive: true });
    fs.mkdirSync(results);
    if (app) fs.cpSync(app, path.join(kit, "app"), { recursive: true });
    fs.cpSync(here, path.join(kit, "replay"), { recursive: true });
    for (const [from, to] of [["probe.js", "ReplayProbe.js"], ["slow.js", "ReplaySlow.js"]]) fs.copyFileSync(path.join(here, from), path.join(user, to));
    if (plugins) for (const f of fs.readdirSync(plugins)) if (f.endsWith(".js")) fs.copyFileSync(path.join(plugins, f), path.join(user, f));
    fs.writeFileSync(path.join(kit, "run.json"), JSON.stringify({ only: only ? only.split(",").map(s => s.trim()) : null }));
    fs.copyFileSync(node, path.join(kit, "node.exe"));
    fs.copyFileSync(path.join(here, "start.cmd"), path.join(kit, "start.cmd"));
    if (app) fs.writeFileSync(path.join(out, "replay.wsb"), fs.readFileSync(path.join(here, "replay.wsb"), "utf8").replace("@KIT@", () => kit).replace("@OUT@", () => results));
    return kit;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { app: { type: "string" }, out: { type: "string" }, plugins: { type: "string" }, only: { type: "string" } } });
    console.log(`the kit: ${makeKit(values)}\nTest VM: copy this folder in and start start.cmd in it.${values.app ? " Windows Sandbox: open replay.wsb beside it." : ""}`);
}

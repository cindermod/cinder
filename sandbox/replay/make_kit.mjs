// Puts a kit for one replay run together, on the PC:  node make_kit.mjs --app <patched build> --out <new folder> [--plugins <folder with test plugins>]
// It only copies into a new folder. It starts nothing and changes nothing else.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));

export function makeKit({ app, out, plugins, node = process.execPath }) {
    if (!app || !out) throw new Error("--app and --out are needed");
    for (const f of ["Discord.exe", "vpcore.dll", "vp-symbols.json"]) if (!fs.existsSync(path.join(app, f))) throw new Error(`${app} is no build patched with Cinder: ${f} is missing`);
    out = path.resolve(out);
    if (/[<>&"]/.test(out)) throw new Error("a folder name with < > & or \" can't go into the .wsb file");
    if (fs.existsSync(out)) throw new Error(`${out} exists already; take a new folder`);
    const kit = path.join(out, "kit"), results = path.join(out, "out");
    fs.mkdirSync(path.join(kit, "cinder", "userplugins"), { recursive: true });
    fs.mkdirSync(results);
    fs.cpSync(app, path.join(kit, "app"), { recursive: true });
    fs.cpSync(here, path.join(kit, "replay"), { recursive: true });
    if (plugins) for (const f of fs.readdirSync(plugins)) if (f.endsWith(".js")) fs.copyFileSync(path.join(plugins, f), path.join(kit, "cinder", "userplugins", f));
    fs.copyFileSync(node, path.join(kit, "node.exe"));
    const wsb = path.join(out, "replay.wsb");
    fs.writeFileSync(wsb, fs.readFileSync(path.join(here, "replay.wsb"), "utf8").replace("@KIT@", () => kit).replace("@OUT@", () => results));
    return wsb;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { app: { type: "string" }, out: { type: "string" }, plugins: { type: "string" } } });
    console.log(`open this in Windows Sandbox: ${makeKit(values)}`);
}

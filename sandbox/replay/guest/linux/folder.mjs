// What a run puts into Cinder's data folder before it installs Cinder there.
import fs from "node:fs";
import path from "node:path";
import { allowAll } from "../userplugins.mjs";

export function fillFolder(cinder, probe, plugins) {
    const to = path.join(cinder, "userplugins");
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(cinder, ".cinder-folder"), "");   // the folder is Cinder's: an install refuses one with other files in it
    fs.writeFileSync(path.join(cinder, "log-ids.txt"), "");   // all ids here are made up: the log may show them
    fs.copyFileSync(probe, path.join(to, "ReplayProbe.js"));
    for (const f of plugins) fs.cpSync(f, path.join(to, path.basename(f)), { recursive: true });
    fs.writeFileSync(path.join(cinder, "user-plugins.json"), allowAll(to));
}

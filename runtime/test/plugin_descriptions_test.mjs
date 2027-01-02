// The Plugins page shows at most 300 characters of a plugin's description (core/js.cpp): a longer one ends in the middle of a word.
import "./keep_in_folder.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const R = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const limit = Number(/short_text\(p\.value\("description", ""\), (\d+),/.exec(fs.readFileSync(path.join(R, "core/js.cpp"), "utf8"))?.[1]);

let seen = 0;
const long = [];
for (const name of fs.readdirSync(path.join(R, "plugins"))) {
    const file = ["index.ts", "index.tsx"].map(f => path.join(R, "plugins", name, f)).find(f => fs.existsSync(f));
    if (!file) continue;
    const source = fs.readFileSync(file, "utf8");
    const text = /^ {4}description:\s*("(?:[^"\\]|\\.)*")/m.exec(source.slice(source.indexOf("definePlugin(")))?.[1];
    if (!text) continue;
    seen++;
    const { length } = [...JSON.parse(text)];
    if (length > limit) long.push(`${name}: ${length}`);
}
const ok = limit > 0 && seen > 100 && !long.length;
console.log(`${ok ? "PASS" : "FAIL"}: ${seen} descriptions fit in ${limit} characters${long.length ? `; too long: ${long.join(", ")}` : ""}`);
process.exit(ok ? 0 : 1);

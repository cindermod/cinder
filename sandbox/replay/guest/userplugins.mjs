// Says yes to the user plugins of a run. Cinder asks before it runs a new file, and keeps the answers in
// user-plugins.json with a hash over the file and what it imports. This is that hash (runtime/core/user_plugins.h).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function hash(folder, key) {
    const files = new Map(), todo = [key];
    while (todo.length) {
        const name = todo.pop();
        if (files.has(name)) continue;
        let source;
        try { source = fs.readFileSync(path.join(folder, name)); } catch { continue; }
        files.set(name, source);
        for (const [, , to] of source.toString("latin1").matchAll(/(["'`])(\.\.?\/[^\n]*?)\1/g)) todo.push(path.posix.join(path.posix.dirname(name), Buffer.from(to.endsWith(".js") ? to : `${to}.js`, "latin1").toString()));
    }
    const all = crypto.createHash("sha256");
    for (const [name, source] of [...files].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) all.update(`${Buffer.byteLength(name)}:${name}${source.length}:`).update(source);
    return all.digest("hex");
}

// Every plugin of `folder` may run, and is on: { "format": 1, "plugins": { ... } }, the text of user-plugins.json.
export function allowAll(folder) {
    const keys = fs.readdirSync(folder).map(f => f.endsWith(".js") ? f : `${f}/index.js`).filter(k => fs.existsSync(path.join(folder, k)));
    return JSON.stringify({ format: 1, plugins: Object.fromEntries(keys.map(k => [k, { sha256: hash(folder, k), allowed: true, fresh: true }])) }, null, 1) + "\n";
}

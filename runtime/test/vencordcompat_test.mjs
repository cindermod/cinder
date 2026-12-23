// Node test: how many of Vencord's plugins find here what they import, checked against js/ from a list of names
// (vencord_imports.json, made by tools/vencord_imports.mjs). Two numbers: how many load as they are, and how many
// of those have a way in that Cinder calls (start, flux, a menu, ...). The rest only patch Discord's web code, so
// they load and do nothing. Loading says nothing about whether a plugin does its work on Phoenix.
// Run: node runtime/test/vencordcompat_test.mjs (needs tools/npm install).
import fs from "node:fs";
import path from "node:path";
import { bootCinder, bundle, check, done, ok, R } from "./harness.mjs";

const { plugins } = JSON.parse(fs.readFileSync(path.join(R, "test/vencord_imports.json"), "utf8"));
const names = Object.keys(plugins);
// They import nothing that is missing and still stop while loading in Cinder's engine: measured with
// test/qjs_smoke.cpp, when the list was made.
const STOPS = {
    memberCount: "new Intl.NumberFormat()", reviewDB: "new Intl.DateTimeFormat()", sortFriendRequests: "new Intl.DateTimeFormat()", vcNarrator: "new Intl.DisplayNames()",
    textReplace: "crypto.randomUUID()", "webScreenShare.browser": "navigator",
    "_core/supportHelper": "a second plugin with the name Settings", "_core/vesktopPatches.vesktop": "a second plugin with the name Settings",
};
// Fewer than these is a step back. Raise them with what is added.
const LOAD = 173, WAY_IN = 70;

const C = bootCinder({}, { allowErrors: true });
const wanted = [...new Set(names.flatMap(n => Object.keys(plugins[n].imports)))].sort();
const there = wanted.filter(m => fs.existsSync(path.join(R, "js", `${m}.js`)));
const modules = new Map((await bundle(there)).map((m, i) => [there[i], m]));

// What a plugin imports and Cinder doesn't have.
const missing = ({ imports, npm = "" }) => [...npm.split(" "), ...Object.entries(imports).flatMap(([m, used]) =>
    !modules.has(m) ? [m] : used.split(" ").filter(n => n && !(n in modules.get(m))).map(n => `${m} ${n}`))].filter(Boolean);
const loads = names.filter(n => !missing(plugins[n]).length && !STOPS[n]);
// The plugin as Cinder's switch looks at it: whether anything could start it.
const wayIn = n => {
    const p = { name: n };
    for (const f of plugins[n].fields.split(" ")) p[f] ??= f === "start" ? function () { return n; } : f === "flux" ? { MESSAGE_CREATE() { } } : f === "commands" ? [{}] : () => { };
    p.contextMenus = Object.fromEntries((plugins[n].menus ?? "").split(" ").filter(Boolean).map(id => [id, () => { }]));
    delete p.requires;
    return C.host.starts(p);
};
const starts = loads.filter(wayIn);
process.stdout.write(`${loads.length} of ${names.length} load, ${starts.length} of them have a way in that Cinder calls\n`);

ok("as many load as before", loads.length >= LOAD, `${loads.length}, not ${LOAD}. Missing: ${names.map(n => `${n} (${missing(plugins[n]).join(", ")})`).filter(t => !t.endsWith("()")).join("; ")}`);
ok("... and as many have a way in", starts.length >= WAY_IN, `${starts.length}, not ${WAY_IN}`);
check("those that stop are in the list", Object.keys(STOPS).filter(n => !plugins[n] || missing(plugins[n]).length), []);
check("a name that isn't there is found missing", missing({ imports: { "@utils/misc": "sleep nothingLikeIt", "@utils/nothing": "a" } }), ["@utils/misc nothingLikeIt", "@utils/nothing"]);
check("patches alone are no way in", names.filter(n => plugins[n].fields === "name description authors patches").map(wayIn).includes(true), false);

done();

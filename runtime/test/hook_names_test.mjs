// Node test: every hook that goes into a batch has a name, so that the log's "hooks: batch" line and the health list say
// which feature is off. cinder_enable_hook takes the symbol map's name for its target; a hook on anything else, or on a
// function that a helper was handed, needs a name from its caller. And each start says first which Cinder it is.
// Run: node runtime/test/hook_names_test.mjs      (the names themselves: test/hook_names_test.cpp)
import fs from "node:fs";
import path from "node:path";
import { check, done, ok, R } from "./harness.mjs";

const files = [];
const walk = dir => {
    for (const e of fs.readdirSync(path.join(R, dir), { withFileTypes: true })) {
        if (e.isDirectory()) walk(`${dir}/${e.name}`);
        else if (/\.(cpp|mm|h)$/.test(e.name)) files.push(`${dir}/${e.name}`);
    }
};
["core", "ui", "plugins", "platform"].forEach(walk);

// The calls in a text that give no name and whose target isn't, in the same file, what cinder_symbol gave.
function nameless(text) {
    const out = [];
    for (const m of text.matchAll(/(?<!MH_STATUS )\bcinder_enable_hook\(([^;]*?)\);/g)) {
        const [target, name] = m[1].split(/,\s*/);
        if (name && name !== '""' && name !== "nullptr") continue;
        const variable = target.replace(/\[.*/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const from = new RegExp(String.raw`(?<![\w.])${variable}(\[[^\]]*\])* ?(=|\{) ?[^=;][^;]*\bcinder_symbol(_opt)?\(`);
        if (name || !from.test(text.slice(0, m.index))) out.push(m[1]);
    }
    return out;
}

check("a map symbol names itself", nameless('uint8_t* p = cinder_symbol_opt("a"); st = cinder_enable_hook(p);'), []);
check("a name is a name", nameless('st = cinder_enable_hook(target, "SetOverlayIcon");'), []);
check("an unknown target without a name is found", nameless("bool hook(uint8_t* target) { return cinder_enable_hook(target); }"), ["target"]);
check("so is an empty name", nameless('uint8_t* p = cinder_symbol("a"); st = cinder_enable_hook(p, "");'), ['p, ""']);

let calls = 0;
for (const f of files) {
    const text = fs.readFileSync(path.join(R, f), "utf8");
    calls += [...text.matchAll(/(?<!MH_STATUS )\bcinder_enable_hook\(/g)].length;
    const bad = nameless(text);
    if (bad.length) check(`${f}: hooks without a name`, bad, []);
}
ok(`${calls} calls read`, calls > 50);

const core = fs.readFileSync(path.join(R, "core/vpcore.cpp"), "utf8");
ok("a start's first line has Cinder's version and the date", core.includes('vp_log("start: Cinder %s%s%s%s, %s"'));
const open = core.slice(core.indexOf("static void open_log("));
const until = open.slice(0, open.indexOf("    log_start();"));
ok("it is written as soon as the log is open", /g_log = cinder_log_open\([^;]*;\s*g_log_refused = !g_log;/.test(until) && !/vp_log\(|\n\}/.test(until));
done();

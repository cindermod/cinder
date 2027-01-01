// Node test: who writes a file and waits for the disk (plat::write_file_atomic: an fsync, 50 ms on a busy disk). Discord's
// threads and the JS lock must not: they hand the text to core/file_writer.cpp, or set a setting (core/settings.cpp).
// Run: node runtime/test/disk_waits_test.mjs
import fs from "node:fs";
import path from "node:path";
import { check, done, ok, R } from "./harness.mjs";

const source = f => fs.readFileSync(path.join(R, f), "utf8");
const files = fs.readdirSync(R, { recursive: true }).map(f => f.replace(/\\/g, "/"))
    .filter(f => /\.(cpp|h|mm)$/.test(f) && !/(^|\/)(node_modules|third_party|test|out)\//.test(f));
const found = {};
for (const f of files) {
    const n = [...source(f).matchAll(/\bplat::write_file_atomic\(/g)].length;
    if (n) found[f] = n;
}
check("only these write a file themselves", found, {
    "core/file_writer.cpp": 1,       // on its own thread
    "core/health.cpp": 1,            // on its own thread
    "core/js.cpp": 4,                // the copy before an import, the files for plugin authors and a file of a plugin's own, on a thread, and the answer about a new user plugin: it has to be on the disk before the plugin starts
    "core/native_plugins.cpp": 1,    // state.json, after a click on Build or on a thread: the yes has to be on the disk before anything is built
    "core/settings.cpp": 2,          // on its writer thread, and Export Settings on the thread of the file dialog
    "core/updater_native.cpp": 2,    // after a click in Updates: the launcher (Windows) or linux.py reads both at once
});
const themes = source("ui/themes.cpp"), page = source("ui/native_page.cpp");
const body = (s, start) => { const at = s.indexOf(start); return at < 0 ? "" : s.slice(at, s.indexOf("\n}\n", at)); };
ok("turning a theme on or off doesn't read the folder again", /\bchoose\(\);/.test(body(themes, "void set_in_list(")) && !/load_all|read_files/.test(body(themes, "void set_in_list(")) &&
    /void themes_set_enabled\([^\n]*\) \{ set_in_list\([^\n]*\); \}/.test(themes) && /void themes_set_sounds\([^\n]*\) \{ set_in_list\([^\n]*\); \}/.test(themes));
ok("Reload Themes reads it on a thread", /start_thread\([^]*load_all\(\)/.test(body(themes, "void themes_reload()")));
ok("the log viewer reads the log on a thread", /start_thread\([^]*logv_load\(\)/.test(body(page, "void logv_load_soon()")) && [...page.matchAll(/\blogv_load\(\);/g)].length === 1);
// Whoever ends Discord from here writes what still waits: the settings, the plugins' data and the log's last lines.
const ends = files.flatMap(f => [...source(f).matchAll(/\n([^\n]*)\n([^\n]*)\n([^\n]*)\n *(?:_exit\(0\)|TerminateProcess\(GetCurrentProcess\(\), 0\));/g)].map(m => [f, m.slice(1).map(l => l.trim())]));
ok("Discord is ended in six places", ends.length === 6, JSON.stringify(ends));
check("each of them writes everything first", ends.filter(([, l]) => l.join(" ") !== "cinder_settings_flush(); cinder_files_flush(); cinder_log_flush();"), []);
done();

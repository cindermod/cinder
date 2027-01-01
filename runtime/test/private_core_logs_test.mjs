// Node test: what the C++ core and the plugins' C++ write into the log (cindercore.log, cinder.log on a Mac). People share
// it when they ask for help. Ids, links and the user's name in a path are taken out of every line as it is written
// (core/log_clean.h, tested in log_clean_test.cpp). Names and texts can't be recognised there. So here every text that a
// line puts in must be a fixed one, or be on the list below.
// Run: node runtime/test/private_core_logs_test.mjs
import fs from "node:fs";
import path from "node:path";
import { check, done, ok, R } from "./harness.mjs";

// Values that are fine in every file: fixed texts and what is chosen between them, tables of fixed texts, a hook's
// result, versions, classes, and what core/log_clean.h made of a route or an error.
const TEXT = String.raw`(?:"(?:[^"\\]|\\.)*"\s*)+`;
const FIXED = new RegExp(String.raw`^(?:(?:[^"?]|"[^"]*"(?=[,)]))+\?\s*(?:${TEXT}|\(?[\w! ]+\?\s*${TEXT}:\s*${TEXT}\)?)\s*:\s*)*\(?${TEXT}\)?$`);
const FINE = [/^MH_StatusToString\(\w+\)$/, /^k[A-Z]\w*(\[\w+\](\.name)?)?$/, /^(\w+ \? )?\*?(cinder_build\(\)|build) \? (cinder_build\(\)|build) : "[^"]*"$/, /^\w+ \? MH_StatusToString\(\w+\) : "[^"]*"$/,
    /^class_getName\([^"]*\)$/, /^cinder_(log_route|error_kind)\([\w.>-]+\)\.c_str\(\)$/, /^cinder_gateway_event_name\(.*\)\.c_str\(\)$/];
// The others, by file: names of Cinder's own parts, plugins, options and functions, versions, what the system says about
// a failure, and paths of Cinder's own files. Put nothing here that is the name of a person, a server, a channel, a file or
// a theme, or that somebody typed or received: log how many or how long instead.
const KNOWN = {
    "core/plugin_api.cpp": [`line ? line : ""`],   // what the C++ of the user's own plugin logs: only in development mode, for its author
    "core/asset_overrides.cpp": ["why"],
    "core/context_menu.cpp": ["c.id.c_str()", "p.plugin.c_str()", "id", "expected", "item.id.c_str()", "icon.c_str()"],
    // place(): a module and an offset, a number below 0x10000, or one of two words (test/crashlog_test.cpp)
    "core/crashlog.cpp": ["g.name", "place((uint64_t)e->ExceptionRecord->ExceptionAddress, at, sizeof at)",
        "place(e->ExceptionRecord->ExceptionInformation[1], at, sizeof at)", "place(g.v, at, sizeof at)", "place(v, at, sizeof at)"],
    "core/experiments.cpp": ["n.data()", "expov::kOverrides[i].name"],
    // what: maybe_recover() is only called with the literals "missed" and "partial"
    // ask_text(ask): returns one of its fixed string literals (or ""), nothing from the frame
    "core/file_writer.cpp": ["name.c_str()"],   // of one of Cinder's own files
    "core/gateway_events.cpp": ["name.c_str()", "v[i].first.c_str()", "after", "what", "ask_text(ask)"],
    "core/http.cpp": ["why"],
    // problem: one of two words, "big" or "unreadable"
    "core/import_vencord.cpp": ['*problem ? problem : "Cinder\'s plugins are off"'],
    "core/js.cpp": ["where", "level.c_str()", "text.c_str()", "name.c_str()", "ec.message().c_str()", "why", "line.c_str()",
        "error.c_str()", 'p.loaded ? p.name.c_str() : "(a user plugin)"', "folder.c_str()", "JS_GetVersion()", "qjs_commit_short().c_str()", "list.c_str()", "type.c_str()",
        // names of apps, from the code (core/other_client.h)
        "f.app.c_str()",
        // names of features ("text.dmRow", "hook.PinDMs"), from the code
        'no.empty() ? "none" : no.c_str()', "missing.c_str()",
        // what core/log_clean.h made of a request's route
        "route.c_str()",
        // storeSizes() of cinder/stores.js: how many users, members, messages there are
        "counts.c_str()"],
    "core/links.cpp": ["name"],
    "core/no_throw.h": ["what"],   // its callers' fixed names for a piece of Cinder's work (checked below)
    // why: give_up() is only called with fixed string literals
    "core/notice.cpp": ["why"],
    "core/plugins.cpp": ["waiting.c_str()", "why", 'names.empty() ? "none" : names.c_str()', 'helpers.empty() ? "none" : helpers.c_str()'],
    "core/probe.cpp": ["tag", "buf"],
    // detail: a fixed text and a number, Discord's error code or the kind of error (never the message)
    "core/rest.cpp": ["error.c_str()", "detail.c_str()"],
    "core/settings.cpp": ["using_now"],
    "core/settings_entry.cpp": ["s"],
    // a hook batch's fixed name, and the names (or addresses) of Cinder's hooks that didn't go in with it
    // partners.c_str(): built like alone and failed, from hook_label(): a hook's fixed name in Cinder's code and its offset in Discord's exe
    "core/symbols.cpp": ["name", "what", "r.batch.c_str()", "alone.c_str()", "failed.c_str()", "partners.c_str()"],
    "core/updater_native.cpp": ["action.c_str()", 'req.contains("build") ? build.c_str() : ""', "mode.c_str()", "state.c_str()",
        'str_of(st, "latest", "?").c_str()'],
    "core/vpcore.cpp": ["name.c_str()", 'version.empty() ? "(unknown version)" : version.c_str()', "hash.c_str()", "date", "cinder_release()",   // (cinder_release: Discord's version number)
        // why: utf8_install()'s off() is only called with fixed string literals
        // what: the literals that start_step() is called with, in session_hooks() as step() ("settings", "message log", ...)
        // kept: a line that another vp_log() call made (each is looked at here) before the log was open
        "why", "what", "kept"],
    "ui/click_actions.cpp": ["from", "cmd.c_str()"],
    "ui/display_name.cpp": ["line", "how", "names[k]"],
    "ui/node_slots.cpp": ["slot.what", "what", "f.sym", "why"],
    "ui/modal.cpp": ["key.c_str()", "kind[i]"],
    "ui/native_page.cpp": ["p->name", 'p->file_name ? "a user plugin" : p->name', "s.c_str()", "o->key", "p.name", "o.key", 'ps[dev_pending].file_name ? "a user plugin" : ps[dev_pending].name', "d.name", "key.c_str()",
        // why: os_open_path()'s, one of a few fixed texts and an exit status
        "why.c_str()",
        "missing"],   // a part of a dropdown by its fixed name in the code (no_dropdowns)
    "ui/nav_menus.cpp": ["plugin.c_str()", "id.c_str()", "type.c_str()", "what", "c.nav", "nav.c_str()", "target.id.c_str()", "target.plugin.c_str()",
        "c.id.c_str()", "c.plugin.c_str()", 'f == RC_ALLOC ? "menu_chain_alloc" : kDef[f]',
        '!lacks.empty() ? ("not found: " + lacks).c_str() : records ? "a hook failed" : "the size of its items is not known"'],
    "ui/role_colors.cpp": ["sym"],
    // names of colours in the theme file inside Discord's exe ("mention-foreground"), never one of a theme file of the user
    "ui/themes.cpp": ["plugin.c_str()", "g_tokens[g_mention].c_str()", "like.c_str()"],
    "ui/login_first.cpp": ["why"],   // one of the fixed texts there
    "ui/theme_pages.cpp": ["on.c_str()"],   // the pages' fixed names, each on or off
    "ui/theme_home.cpp": ['all.empty() ? "nothing that Cinder saw" : all.c_str()'],   // names of Discord's own icons ("icons/...")
    "ui/theme_sounds.cpp": ["symbol"],   // the two functions' names in the map
    "ui/tooltip.cpp": ["why"],
    "ui/ui_inject.cpp": ["name", "s.name", "k.name", "f.sym", "what"],
    // argv[0]: wl-copy, xclip or xsel. why: fixed texts
    "platform/linux/clipboard.cpp": ["argv[0]", "why.c_str()"],
    // the kind of an error: one of dbus.cpp's fixed texts or a D-Bus error's name, never what a service says
    "platform/linux/filedialog.cpp": ["p.kind.c_str()"],
    "platform/linux/notify.cpp": ["bus.error_kind().c_str()"],
    "platform/linux/open.cpp": ["why.c_str()"],
    "platform/linux/os.cpp": ["strerror(rc)", "strerror(errno)", "n", "launcher.c_str()"],
    // a class's name in the code, and the file name of the program or library that a stopped exception came through
    "platform/linux/win32.cpp": ['type ? type->name() : ""', 'file ? file + 1 : "?"'],
    "platform/mac/backup_mac.mm": ["s.c_str()", "p.c_str()"],
    "platform/mac/decor_mac.cpp": ["name"],
    "platform/mac/gateway_mac.cpp": ["which", "name", "names[i]"],
    "platform/mac/guard_mac.cpp": ["s.name"],
    "platform/mac/http_mac.cpp": ["what"],
    "platform/mac/main_mac.cpp": ["name.c_str()"],
    "platform/mac/message_top_mac.cpp": ["why"],
    "platform/mac/native_page_mac.cpp": ["f.name"],
    "platform/mac/notify_mac.mm": ["what", 'err.localizedDescription.UTF8String ?: "?"', 'err ? (err.localizedDescription.UTF8String ?: "?") : ""'],
    // at: an offset in Discord's program, or one fixed text
    "platform/mac/rest_mac.cpp": ["what", "at", "error.c_str()", "detail.c_str()"],
    "platform/mac/settings_entry_mac.cpp": ["s"],
    "platform/mac/ui_inject_mac.cpp": ["name"],
    // Windows ARM64: name, names[i], s: symbol names fixed in Cinder's code; detail: note()'s fixed formats with numbers
    // and a letter; which, what: fixed names of Cinder's own counters and steps; why: read_req's fixed reasons;
    // list_error_text(): one of its fixed texts; error.c_str(): rest_arm64.cpp's fixed errors and an HTTP status
    "platform/win_arm64/abi_arm64.cpp": ["name"],
    "platform/win_arm64/gateway_arm64.cpp": ["detail", "which", "what", "names[i]"],
    "platform/win_arm64/http_arm64.cpp": ["what", "why"],
    "platform/win_arm64/minhook_detours.cpp": ["list_error_text(ListError::spent)",
        'why != ListError::none ? list_error_text(why) : inside ? "a thread stayed inside the bytes to patch" : "failed"'],
    "platform/win_arm64/rest_arm64.cpp": ["error.c_str()", "detail.c_str()"],
    "platform/win_arm64/settings_entry_arm64.cpp": ["what", "s"],
    "plugins/alwaysTrust/native.cpp": ["fmt"],
    "plugins/imageLink/native.cpp": ["what"],
    "plugins/messageLogger/logger.cpp": ["method.c_str()", "ignore_setting"],   // key: the name of one of its settings
    // tokens: themes_header_color(), the same names of colours or one of its fixed texts
    "plugins/messageLogger/render.cpp": ["name", "tokens.c_str()"],
    "plugins/noSystemBadge/native.cpp": ["base"],
    "plugins/noUnblockToJump/native.cpp": ["text"],
    "plugins/showAllMessageButtons/native.cpp": ["r.c_str()"],
    "plugins/vcNarrator/native.cpp": ["narrow(id.c_str()).c_str()"],
    "plugins/xsOverlay/native.cpp": ["what"],
};
// Only runs with CINDER_DEBUG_CMD, and says in the log then that it isn't to be shared.
const DEBUG = "platform/mac/debug_mac.mm";

const source = f => fs.readFileSync(path.join(R, f), "utf8").replace(/\r\n/g, "\n");
// Every call in a file: [line, arguments].
function calls(text) {
    const found = [];
    for (const m of text.matchAll(/\b(?:vp_log|TIP_STEP)\(/g)) {
        const args = [];
        let i = m.index + m[0].length, from = i;
        for (let depth = 0; i < text.length; i++) {
            const c = text[i];
            if (c === '"') { for (i++; text[i] !== '"'; i++) if (text[i] === "\\") i++; }
            else if (c === "'") i += text[i + 1] === "\\" ? 3 : 2;
            else if ("([{".includes(c)) depth++;
            else if (")]}".includes(c)) { if (!depth--) break; }
            else if (c === "," && !depth) { args.push(text.slice(from, i)); from = i + 1; }
        }
        args.push(text.slice(from, i));
        found.push([text.slice(0, m.index).split("\n").length, args.map(a => a.replace(/\s+/g, " ").trim())]);
    }
    return found;
}
// The values of a call that are written as text.
function texts([format, ...values]) {
    if (!format.includes('"')) return [format];
    const out = [];
    let n = 0;
    for (const [, width, precision, type] of [...format.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]).join("").matchAll(/%[-+ #0]*(\*|\d+)?(?:\.(\*|\d+))?(?:hh|h|ll|l|z|j|t)?([a-zA-Z%])/g)) {
        if (type === "%") continue;
        n += (width === "*") + (precision === "*");
        const v = values[n++];
        if (/[sS@]/.test(type)) out.push(v ?? "(nothing)");
    }
    return out;
}
const wrong = (file, text) => calls(text).flatMap(([line, args]) => args[0] === "const char* fmt" || args[0] === "..." ? []
    : texts(args).filter(v => !FIXED.test(v) && !FINE.some(r => r.test(v)) && !KNOWN[file]?.includes(v)).map(v => `${file}:${line} ${v}`));

const files = fs.readdirSync(R, { recursive: true }).map(f => f.replace(/\\/g, "/"))
    .filter(f => /\.(cpp|h|mm|m)$/.test(f) && !/(^|\/)(node_modules|third_party|test|out)\//.test(f));
let lines = 0;
const found = files.filter(f => f !== DEBUG).flatMap(f => { const s = source(f); lines += calls(s).length; return wrong(f, s); });
if (process.argv.includes("--list")) { process.stdout.write(found.join("\n") + "\n"); process.exit(); }
ok("the log lines were found", lines > 600, String(lines));
check("no log line of the core puts a text in that isn't known to be harmless", found, []);
const used = new Set(files.flatMap(f => calls(source(f)).flatMap(([, args]) => texts(args)).map(v => `${f} ${v}`)));
check("and nothing on the list is out of date", Object.entries(KNOWN).flatMap(([f, vs]) => vs.map(v => `${f} ${v}`)).filter(v => !used.has(v)), []);

check("cinder_no_throw's name for the work is a fixed text", files.flatMap(f => [...source(f).matchAll(/\bcinder_no_throw\((?!const char\*)(?!"[^"]*",)[^\n]*/g)].map(m => `${f} ${m[0]}`)), []);

// Nothing goes into the log past core/log_clean.h.
for (const f of ["core/vpcore.cpp", "platform/mac/main_mac.cpp"]) {
    const s = source(f), body = s.slice(s.indexOf("void vp_log(const char* fmt, ...) {"));
    ok(`${f}: every line is cleaned`, /cinder_log_clean\(line/.test(body.slice(0, body.indexOf("\n}\n"))) && !/vfprintf/.test(s));
    check(`${f}: only the time and the cleaned line are written`, [[...s.matchAll(/log_q\(\)\.add\((.*)\);/g)].map(m => m[1]), [...s.matchAll(/cinder_log_put\((.*)\);/g)].map(m => m[1]), /f(?:printf|write|puts?|putc)\((?!stdout|stderr)[^;]*g_log/.test(s)],
        [["at, strlen(at), line, len"], ["g_log_fd, text, n"], false]);
}
ok("on Linux the user's own home folder goes first", /#ifdef __linux__\n +for \(const char\* home : g_log_home\) len = cinder_log_clean_home\(line, len, home\);\n#endif\n +len = cinder_log_clean\(line, len, /.test(source("core/vpcore.cpp")));
// A second Discord doesn't touch the log: it would say what is in it for the first one, which goes on writing.
for (const [f, only, open] of [["core/vpcore.cpp", "CreateMutexW(", "open_log(g_dir"], ["core/vpcore.cpp", "cinder_take_lock(", "open_log(cinder_wide(dir.native())"], ["platform/mac/main_mac.cpp", "cinder_take_lock(", "open_log(cinder_dir())"]]) {
    const s = source(f);
    ok(`${f}: the log is opened after ${only}`, s.includes(only) && s.indexOf(open) > s.indexOf(only));
}
const USER_ERROR = /\nstd::string user_error\(\) \{[^]*?\n\}\n/;
check("only one place writes an error of JavaScript, and not what it says", [/JSValue e = JS_GetException\(g_ctx\);[^}]*g_error_log\.line\(g_ctx, e, loading\);[^}]*vp_log\("js: %s: %s", where, line\.c_str\(\)\);/.test(source("core/js.cpp")),
    /cinder_js_error\(field\(ctx, e, "name"\), field\(ctx, e, "stack"\), ours_\)/.test(source("core/error_log.h")), /"message"/.test(source("core/js.cpp").replace(USER_ERROR, "") + source("core/error_log.h"))], [true, true, false]);
// The error's own words are read in one place only, for the page of the user's own plugin. They never get into the log.
check("the words of a user plugin's error go to its page, not into the log", [(source("core/js.cpp").match(USER_ERROR) ?? [""])[0].includes('field("message")'), /vp_log/.test((source("core/js.cpp").match(USER_ERROR) ?? [""])[0]),
    [...(source("core/js.cpp") + source("core/user_plugins.h")).matchAll(/\bvp_log\([^;]*\b(?:problem|r\.error|user_error)\b[^;]*;/g)].map(m => m[0])], [true, false, []]);
// Every log is opened in one place, which looks at what is there (core/log_file.h).
check("nobody opens a log another way", files.filter(f => f !== "core/log_file.h" && /(\b_?w?fs?open|\bofstream \w*)\s*\([^;\n]*\.log\b/i.test(source(f))), []);
ok("the debug commands say that the log isn't to be shared", /DON'T SHARE THIS LOG/.test(source(DEBUG)) && /DON'T SHARE THIS LOG/.test(source("core/probe.cpp")));

// What this test must catch.
for (const [what, line] of Object.entries({
    "a toast's text": 'vp_log("toast: \\"%.40s\\"", text.c_str());',
    "a channel's name": 'vp_log("channel %s", channel.name.c_str());',
    "a text among fixed ones": 'vp_log("%s%s", ok ? "yes" : "no", title.c_str());',
    "a text or a fixed one": 'vp_log("search %s", q.empty() ? "none" : q.c_str());',
    "a format that isn't fixed": "vp_log(message.c_str());",
    "a wide text": 'vp_log("cmd=%ls", GetCommandLineW());',
    "an error's own words": 'vp_log("left out: %s", e.what());',
    "what an error of JavaScript says": 'vp_log("js: %s", msg);',
    "a text with its length": 'vp_log("%.*s", (int)n, p);',
    "over two lines": 'vp_log("header: "\n       "%zu %s", n,\n       full.c_str());',
})) ok(`it catches ${what}`, wrong("core/new.cpp", line).length === 1, wrong("core/new.cpp", line).join());
done();

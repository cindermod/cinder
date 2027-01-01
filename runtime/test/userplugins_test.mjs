// Node test: plugins from the user plugins folder: what they may say about themselves, and that such a plugin is only on
// when the user switched it on. The question before one runs is core/user_questions.h.
// Which files are asked about: test/user_plugins_test.cpp.
// Run: node runtime/test/userplugins_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, NATIVE_NAMES, ok, R } from "./harness.mjs";

const settings = new Map([["Cinder.welcomeSeen", "true"]]);
let clock = 1000;
async function session({ errors, has = {} } = {}) {
    const cuts = [], toasts = [], slots = new Map();
    const C = bootCinder({
        now: () => clock,
        settingGet: (p, k) => settings.get(p + "." + k),
        settingSet: (p, k, v) => { settings.set(p + "." + k, v); return true; },
        pluginEnabled: (name, def) => settings.get(name + ".enabled") ?? def,
        toast: text => { toasts.push(text); return true; },
        modalOpen: key => { queueMicrotask(() => C.modalDrawn?.(key)); return true; },
        modalClose: key => { slots.delete("modal:" + key); C.modalClosed(key); },
        uiSet: (slot, json) => slots.set(slot, json),
        userPluginCut: (name, text) => { if (!settings.get(name + ".enabled")) return false; cuts.push([name, text]); settings.set(name + ".enabled", false); return true; },
        ...has,
    }, { allowErrors: errors });
    await bundle("@api/Notices", { imports: BOOT_IMPORTS });
    const long = async () => { for (const ms of [100, 1600, 100]) { clock += ms; C.tick(); await new Promise(setImmediate); } };   // a window is drawn
    return { cuts, toasts, slots, long, C };
}
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const text = t => nodes(t).map(x => x.s ?? "").join(" ");
const click = (s, label, times = 1) => {
    const button = nodes(s.tree()).find(x => x.click && text(x).trim() === label);
    ok("button: " + label, !!button);
    if (button) for (let i = 0; i < times; i++) s.C.uiClick(button.click, 0);
};
// ---- what a user plugin says about itself
let s = await session();
s.C.definePlugin({ name: "BuiltIn", required: true, authors: [] });
s.C.beginUser();
const started = [];
s.C.definePlugin({ name: "Pushy", required: true, hidden: true, enabledByDefault: true, authors: [], start() { started.push("Pushy"); }, flux: { READY() { } } });
let caught = "";
try { s.C.definePlugin({ name: "BuiltIn", authors: [] }); } catch (e) { caught = e.message; }
const about = JSON.parse(s.C.endUser());
ok("a built-in plugin's name can't be taken", caught.includes("duplicate"), caught);
check("endUser: only what the file defined", about.map(p => [p.name, p.flux]), [["Pushy", ["READY"]]]);
check("not required, not on by default, not hidden", [about[0].required, about[0].enabledByDefault, about[0].hidden], [false, false, false]);
const UNCHECKED = "Not checked by Cinder. It can read your messages and act as you.", SILENT = "Doesn't say what it does with your data.";
check("its page says that nobody checked it, and that it says nothing about data", [about[0].security, about[0].privacy], [[UNCHECKED], [SILENT]]);
s.C.beginUser();
s.C.definePlugin({ name: "Honest", authors: [], privacy: [], security: [{ text: "Opens a port." }] });
check("what it says itself comes after that", JSON.parse(s.C.endUser()).map(p => [p.security, p.privacy]), [[[UNCHECKED, "Opens a port."], []]]);
s.C.beginUser();
s.C.definePlugin({ name: "Loud", authors: [], privacy: [5, {}, "\u200b"], security: [UNCHECKED, "One.", UNCHECKED, "Two.", "Three.", "Four.", "Five."] });
check("the line is there once and first, and counts as one of five; a list without a text says nothing",
    JSON.parse(s.C.endUser()).map(p => [p.security, p.privacy]), [[[UNCHECKED, "One.", "Two.", "Three.", "Four."], [SILENT]]]);
s.C.beginUser();
s.C.definePlugin({ name: "Mute", authors: [], privacy: [{}, null, "\u200b"], security: [] });
check("... also when it isn't empty", JSON.parse(s.C.endUser()).map(p => p.privacy), [[SILENT]]);
check("a built-in one keeps all of that", JSON.parse(s.C.describe()).filter(p => p.name === "BuiltIn").map(p => [p.required, p.enabledByDefault]), [[true, true]]);
s.C.sync();
check("off until the user switches it on", started, []);
check("... and not counted as one that the user has on", s.C.host.offWanted().map(p => p.name), []);
settings.set("Pushy.enabled", true);
s.C.sync();
check("switched on", started, ["Pushy"]);
s.C.definePlugin({ name: "Late", enabledByDefault: true, authors: [], start() { started.push("Late"); } });
s.C.sync();
check("a definition after loading is neither registered nor started", [JSON.parse(s.C.describe()).some(p => p.name === "Late"), started], [false, ["Pushy"]]);

// One that can't be described (its options throw when they are read) gets a line on the Plugins page all the same.
s = await session({ errors: /Broken/ });
s.C.beginUser();
s.C.definePlugin({ name: "Broken", required: true, enabledByDefault: true, get description() { throw new Error("no"); } });
check("one that can't be described isn't on by itself either", JSON.parse(s.C.endUser()).map(p => [p.name, p.required, p.enabledByDefault, p.security]), [["Broken", false, false, [UNCHECKED]]]);

// ---- 5 errors or timeouts within a minute: core/user_plugins.h (cut) switches that plugin off
{
    s = await session({ errors: /./ });
    const C = s.C, boom = () => { throw new Error("no such thing"); };
    let how = boom;
    s.C.definePlugin({ name: "Ours", authors: [], flux: { TICK() { how(); } } });
    C.beginUser();
    C.definePlugin({ name: "Clumsy", authors: [], flux: { TICK() { how(); }, async LATER() { await null; how(); } } });
    C.definePlugin({ name: "Neighbour", authors: [], flux: { TICK() { } } });
    C.endUser();
    for (const n of ["Ours", "Clumsy", "Neighbour"]) settings.set(n + ".enabled", true);
    C.sync();
    const tick = async (n, type = "TICK") => { for (let i = 0; i < n; i++) C.flux(type, "{}"); C.tick(); await new Promise(setImmediate); };
    await tick(4);
    check("4 errors: nothing happens", s.cuts, []);
    clock += 61000; C.tick(); await new Promise(setImmediate);
    await tick(4);
    check("... nor with 4 more a minute later", s.cuts, []);
    await tick(1);
    check("the fifth within a minute: that plugin, with its last error, and a toast", [s.cuts, s.toasts.length], [[["Clumsy", "no such thing"]], 1]);
    await tick(9);
    check("... once, and never one of Cinder's own", s.cuts.length, 1);
    C.sync();
    const again = async () => { s.cuts.length = 0; settings.set("Clumsy.enabled", false); C.sync(); settings.set("Clumsy.enabled", true); C.sync(); };
    await again(); await tick(5, "LATER");
    check("rejected promises count", s.cuts.map(c => c[0]), ["Clumsy"]);
    how = () => { throw "text"; }; await again(); await tick(5);
    check("... and what isn't an Error", s.cuts, [["Clumsy", "text"]]);
    how = () => { throw null; }; await again(); await tick(5);
    check("... also null", s.cuts, [["Clumsy", "null"]]);
    // One plugin's error that goes through another one's call is that plugin's.
    how = () => C.runAs("Neighbour", boom); await again(); await tick(5);
    check("an error belongs to the innermost plugin", [...new Set(s.cuts.map(c => c[0]))], ["Neighbour"]);
    settings.set("Neighbour.enabled", true); await again();
    // A call cut off by its time budget: no finally runs, so the owner is still there (core/js.cpp after_interrupt).
    for (let i = 0; i < 5; i++) { try { C.runAs("Clumsy", () => { throw new Error("stands for the cut"); }); } catch { } C.afterInterrupt(); }
    check("no owner is left: a cut that no plugin had", s.cuts, []);
    settings.delete("Neighbour.enabled"); settings.delete("Clumsy.enabled"); settings.delete("Ours.enabled");
}
// ---- core/js.cpp: a user plugin's code comes from what the user allowed, and the engine never gets its path
const core = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8").replace(/\r\n/g, "\n");
// core/plugin_notes.h says it itself (user_plugins_test.cpp runs that), and goes by the file, not by describe().
{
    const src = f => fs.readFileSync(path.join(R, f), "utf8").replace(/\r\n/g, "\n"), notes = src("core/plugin_notes.h"), registers = core.slice(core.indexOf("\nvoid register_plugins() {"));
    const powers = [...notes.match(/kPowers\[\] = \{([^}]*)\}/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1].toLowerCase());
    check("the page and the question say the same about what a plugin can do", powers, [...src("core/user_questions.h").match(/s\.can = \{([^}]*)\}/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1].toLowerCase()));
    ok("the core has the same two lines", notes.includes(`kUnchecked = "${UNCHECKED}"`) && notes.includes(`kSilent = "${SILENT}"`));
    // (userplugins::Loader::page decides which plugins are the user's: user_plugins_test.cpp runs it)
    ok("Cinder's own plugins are described before the user's files run", /describe_own_plugins\(\);\n\s*load_user_plugins\(user_dir/.test(core));
    ok("the loader makes the page, and an entry it doesn't mark counts as a user's", /list = g_user_plugins\.page\(g_own_plugins, now\);/.test(registers) && registers.includes('const bool user = p.value("user", true);') &&
        registers.includes("plugin_notes::read(p, user)") && registers.includes("read_authors(p, user)"));
    ok("a file whose name has a control character is left out", /if \(!good_name\(name\)\) \{[^}]*continue;/.test(src("core/user_folder.h")) && core.includes("userplugins::look_into(dir, d.folder, d.ours)"));
    ok("no note is read as text before it is known to be one", !/\["(?:privacy|security)"\]/.test(registers));
    const page = src("ui/native_page.cpp"), part = (from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));
    for (const [what, text] of [["card", part("void plugin_card(", "\n}\n")], ["open plugin", part("void plugin_head(", "\n}\n")]])
        ok(`${what}: the line stands above the description`, text.indexOf("p.unchecked") > 0 && text.indexOf("p.unchecked") < text.indexOf("p.description"));
    ok("the old window as well", /if \(p\.unchecked\) says \+=[^]*widen\(says \+ p\.description\)/.test(src("ui/settings_ui.cpp")));
    ok("a text that goes to Discord stays there: Discord keeps the pointer, not a copy", ![...page.matchAll(/add_(?:label|text)\(\w+, ([^;]*)/g)].some(m => /\bc_str\(\)/.test(m[1]) && !/^(?:pooled|intern)\(/.test(m[1])));
    {
        // A plugin of Cinder's that the user changed: one question, one button. The texts are the same whatever was changed or
        // can't be used; names of files and reasons are on the plugin's page only.
        const loader = src("core/user_plugins.h"), questions = src("core/user_questions.h"), notice = core.slice(core.indexOf("void updated_notice()"), core.indexOf("\n}\n", core.indexOf("void updated_notice()")));
        for (const text of ["You changed parts of this plugin. Everything else is Cinder's.", "You replaced this plugin. Yours is used.", "Cinder's is used. Your files are still there.",
            "Your version can't be used right now. Cinder's is used instead."]) ok(`the page can say: ${text}`, loader.includes(`"${text}"`));
        ok("the question is one sentence", questions.includes('s.intro = {"This replaces a plugin that comes with Cinder. Use yours?"};'));
        ok("the notice says that there is nothing to do", notice.includes('"A plugin you changed was updated. Yours is still used."') && !/details|files/.test(notice));
        ok("the buttons", /q\.replaces \? "Use Cinder's" : "Keep It Off"/.test(page) && /q\.replaces \? "Use Mine" : "Allow"/.test(page) && loader.includes('"Use Cinder\'s" : "Use Mine"'));
        ok("details are on the open page, not on the card", part("void plugin_body(", "\n}\n").includes("p.swap_details") && !part("void plugin_card(", "\n}\n").includes("swap_details"));
    }
    // The question before a download is saved: core/user_link.h has the words (user_pick_test.cpp), the page draws every one of them.
    const ask = part("void user_questions(", "for (const userplugins::Shown& q"), cut = (from, to) => core.slice(core.indexOf(from), core.indexOf(to, core.indexOf(from)));
    ok("the question on the page is the core's, with the commit and every file", /user_link::Question asked = user_link::question\(g_link\);\n\s*PluginDownload notice\{g_review_id, std::move\(asked\.title\), std::move\(asked\.lines\), !g_link\.previous\.empty\(\)\};/.test(core) &&
        /\n {8}add_label\(c, pooled\(review\.title\),[^;]*;\n {8}for \(const std::string& line : review\.lines\) add_label\(c, pooled\(line\),/.test(ask));
    const fetched = cut("void link_done(", "\nJSValue n_user_plugin_fetch("), late = fetched.match(/post\(\[[^{]*\{\n\s*if \(turn != g_link_turn\) return;\n\s*g_(?:link|several) = \w+;/g);
    check("an answer that comes after the window was closed or asked again changes nothing", [late?.length, fetched.split("post([").length - 1], [2, 2]);
    ok("a download can have as much as the core says for its kind", fetched.includes("cinder_fetch_limited(url, user_link::most(a.github()), ") && core.split("cinder_fetch_limited(url, user_link").length === 2);
    const pick = cut("JSValue n_user_plugin_pick(JSContext* ctx", "\n}\n"), ends = cut("JSValue n_user_plugin_fetch(JSContext* ctx", "\n}\n");
    ok("... and each new one makes the one before late", [pick, ends].every(t => t.includes("const uint64_t turn = ++g_link_turn;\n    g_link = {};")));
    const details = part("void plugin_body(", "\n}\n"), choices = details.slice(details.indexOf("p.removal &&"));
    ok("only the dialog passes its scroll handle", part("void plugin_modal(", "\n}\n").includes("plugin_body(body, p, i, s.h)") &&
        part("void plugin_settings(", "\n}\n").includes("plugin_body(c, p, i)"));
    ok("reveal both choices together, with Keep It first", /"Keep It"[^]*"Move Files"[^]*add_div\(box, choices\)[^]*scroll_to_end\(/.test(choices));
    ok("one scroll per removal question", /g_remove_reveal && scroll_to_end\(scroll\)\) g_remove_reveal = false;/.test(choices) &&
        /g_remove_ask = p->removal;[^}]*g_remove_reveal = true;/.test(page));
    ok("a long description is cut", /d\.description = keep\(plugin_notes::short_text\(/.test(registers));
}
const body = start => { const from = core.indexOf(start); return from < 0 ? "" : core.slice(from, core.indexOf("\n}\n", from)); };
const loader = body("JSModuleDef* module_loader("), run = body("userplugins::Host user_plugin_host()");
check("an import is looked up in the allowed files, never on the disk", [loader.includes("g_user_files.find("), /read_file|upath/.test(loader)], [true, false]);
// g_user_files gets a plugin's files in one place, translated from what was checked (p.files), and only what comes from there runs.
const taken = body("bool take_user_files(");
check("the code that runs is the code that was checked, under its number", [run.includes("if (!take_user_files(p, problem)) return false;"), run.includes("eval_entry(g_user_modules.name(p.entry), g_user_files.at(p.entry), &problem, &waiting)"),
    taken.includes("for (const auto& [path, src] : p.files) {"), taken.includes("ahead->second.first == src"), /read_file|upath/.test(taken),
    [...core.matchAll(/g_user_files(?:\.(?:merge|emplace|insert|try_emplace|insert_or_assign|swap)\b|\[| = )/g)].length], [true, true, true, true, false, 1]);
check("nothing else runs a user plugin's file", [...core.matchAll(/eval_entry\(([^,]*),/g)].map(m => m[1]).sort(),
    ['"js/boot.js"', "const std::string& name", "g_user_modules.name(p.entry)", "g_user_modules.name(start)", "p", 'path + "?reload=" + std::to_string(++gen)'].sort());
// One that takes the place of Cinder's own: only with the name that the question had. The version decides nothing.
{
    const C = (await session()).C, tried = p => { try { C.definePlugin({ authors: [], ...p }); return "ok"; } catch (e) { return e.message; } };
    const runs = [];
    C.definePlugin({ name: "BuiltIn", authors: [] });
    C.definePlugin({ name: "Swap", authors: [], start() { runs.push("ours"); }, stop() { runs.push("ours stops"); } });
    settings.set("Swap.enabled", true); C.syncOne("Swap");
    C.beginUser(`{"Swap": "2.0.0"}`, "[]");
    C.definePlugin({ name: "Swap", version: "2.0.0", authors: [] });
    C.endUser("");
    check("a failed first replacement leaves the built-in running", runs, ["ours"]);
    C.beginUser(`{"Swap": "2.0.0"}`);
    ok("another plugin of Cinder's", tried({ name: "BuiltIn", version: "2.0.0" }).includes("Cinder has its own"));
    check("the one that was allowed takes over", tried({ name: "Swap", version: "1.0", start() { runs.push("theirs"); } }), "ok");
    ok("... once", tried({ name: "Swap", version: "2.0.0" }).includes("duplicate"));
    check("it counts as the user's", JSON.parse(C.endUser()).map(p => [p.name, p.version, p.security.length]), [["Swap", "1.0", 1]]);
    C.syncOne("Swap");
    check("Cinder's stopped, the user's runs", runs, ["ours", "ours stops", "theirs"]);
    C.beginUser();
    ok("the next file may replace nothing", tried({ name: "BuiltIn", version: "2.0.0" }).includes("Cinder has its own"));
    C.endUser(); settings.delete("Swap.enabled"); C.syncOne("Swap");
    // Its file is taken out of the folder: Cinder's own is back in its place.
    C.removeUsers(`["Swap"]`);
    check("Cinder's own is back", JSON.parse(C.describe()).filter(p => p.name === "Swap").map(p => p.version ?? ""), [""]);
    runs.length = 0; settings.set("Swap.enabled", true); C.syncOne("Swap");
    check("... and runs", runs, ["ours"]);
    settings.delete("Swap.enabled"); C.syncOne("Swap");
    C.removeUsers(`["BuiltIn"]`);
    ok("Cinder's own can't be taken away", JSON.parse(C.describe()).some(p => p.name === "BuiltIn"));
}
// Without a restart: a file that changed, and one that is gone. What a file registers itself goes with it.
{
    const C = (await session()).C, log = [], has = name => JSON.parse(C.describe()).some(p => p.name === name);
    const file = (text, more = {}) => {
        setInterval(() => log.push(text + " tick"), 1);
        const heard = () => log.push(text + " heard");
        C.fluxListeners.set("SOMETHING", (C.fluxListeners.get("SOMETHING") ?? new Set()).add(C.unowned(heard)));
        C.messageClickListeners.add(C.unowned(() => { }));
        return C.definePlugin({ name: "Mine", authors: [], start() { log.push(text + " starts"); }, stop() { log.push(text + " stops"); },
            flux: { SOMETHING() { log.push(text + " flux"); } }, ...more });
    };
    // Everything that runs now, and how many click listeners there are.
    const alive = () => { log.length = 0; clock += 10; C.tick(); C.flux("SOMETHING", `{"d":{}}`); const l = [...log].sort(); log.length = 0; return [...l, C.messageClickListeners.size].join(); };
    C.beginUser("{}", "[]"); file("unfinished");
    check("a first load that fails leaves no definition", [C.endUser(""), has("Mine")], ["[]", false]);
    check("... and no timer or listener", alive(), "0");
    C.beginUser(); file("one"); C.endUser("1");
    settings.set("Mine.enabled", true); C.syncOne("Mine");
    check("the first version runs", log, ["one starts"]);
    check("... with what it registered", alive(), "one flux,one heard,one tick,1");
    C.beginUser("{}", `["Mine"]`);
    setInterval(() => log.push("pending tick"), 1);
    C.messageClickListeners.add(C.unowned(() => log.push("stray click")));
    C.fluxListeners.get("SOMETHING").add(C.unowned(() => log.push("pending flux")));
    check("pending replacement does not stop enabled original", [C.endUser("1", "1"), log, has("Mine")], ["[]", [], true]);
    check("old timer, old listener and old flux handler still run", alive(), "one flux,one heard,one tick,1");
    C.syncOne("Mine");
    check("refresh does not double-start the original", log, []);
    check("old hooks remain live without a second copy", alive(), "one flux,one heard,one tick,1");
    C.beginUser("{}", `["Mine"]`); file("two");
    check("the next one waits for the end of its file", log, []);
    check("a file that breaks changes nothing", [C.endUser(""), log.length, has("Mine")], ["[]", 0, true]);
    check("... nothing of it stays, the one before goes on", alive(), "one flux,one heard,one tick,1");
    C.beginUser("{}", `["Mine"]`); file("three");
    check("the new one is described", JSON.parse(C.endUser("1")).map(p => p.name), ["Mine"]);
    check("the one before stops", log, ["one stops"]);
    C.syncOne("Mine");
    check("... and the new one starts", log, ["one stops", "three starts"]);
    check("... with nothing left of the one before", alive(), "three flux,three heard,three tick,1");
    C.beginUser("{}", `["Mine"]`); C.definePlugin({ name: "Other", authors: [] }); C.endUser("1");
    check("a name that the new file doesn't have any more is gone", [has("Mine"), has("Other"), log.join()], [false, true, "three stops"]);
    check("... and all that it registered", alive(), "0");
    C.beginUser("{}", `["Other"]`);
    ok("... one that is Cinder's is refused as ever", (() => { try { C.definePlugin({ name: "Settings", authors: [] }); C.definePlugin({ name: "Settings", authors: [] }); return ""; } catch (e) { return e.message; } })().length > 0);
    C.endUser("");
    C.removeUsers(`["Other"]`);
    ok("a file that is gone takes its plugin with it", !has("Other"));
    C.beginUser(); C.definePlugin({ name: "Mine", authors: [] });
    check("... and its name is free again", JSON.parse(C.endUser("1")).map(p => p.name), ["Mine"]);
    settings.delete("Mine.enabled");
}
// The loader reports an unresolved module separately from a module that completed with no definitions.
{
    const C = (await session()).C, events = [];
    const names = () => JSON.parse(C.describe()).filter(p => /^Await/.test(p.name)).map(p => p.name);
    const add = name => C.definePlugin({ name, authors: [] });
    const waiting = () => {
        setTimeout(() => events.push("timer"), 0);
        C.messageClickListeners.add(C.unowned(() => { }));
        C.fluxListeners.set("WAITING", new Set([C.unowned(() => events.push("flux"))]));
        return C.endUser("1", "1");
    };
    C.beginUser();
    check("pending file has no definition", waiting(), "[]");
    clock++; C.tick(); C.flux("WAITING", "{}");
    check("pending file leaves no timers, listeners or plugins", [events, C.messageClickListeners.size, names()], [[], 0, []]);
    C.beginUser();
    await Promise.resolve();
    add("AwaitReady");
    check("a resolved promise can precede definePlugin", JSON.parse(C.endUser("1", "")).map(p => p.name), ["AwaitReady"]);
    C.beginUser("{}", '["AwaitReady"]');
    check("a pending replacement is rejected before commit", waiting(), "[]");
    clock++; C.tick(); C.flux("WAITING", "{}");
    check("a failed replacement retains the previous definition only", [events, C.messageClickListeners.size, names()], [[], 0, ["AwaitReady"]]);
    C.beginUser();
    add("AwaitFirst");
    check("pending after definePlugin keeps the plugin", JSON.parse(C.endUser("1", "1")).map(p => p.name), ["AwaitFirst"]);
    C.beginUser("{}", '["AwaitReady"]');
    add("AwaitReady");
    check("the previous name can be retried", JSON.parse(C.endUser()).map(p => p.name), ["AwaitReady"]);
    C.beginUser("{}", '["AwaitFirst"]');
    check("a finished empty module still replaces the old file", [C.endUser("1", ""), names()], ["[]", ["AwaitReady"]]);
    let release;
    C.beginUser();
    const later = new Promise(resolve => { release = resolve; }).then(() => add("AwaitLate"));
    C.endUser("1", "1");
    release();
    await later;
    check("an old continuation cannot register outside a load", names(), ["AwaitReady"]);
    C.beginReload(); add("AwaitBuiltIn");
    check("the developer reload path stays available", JSON.parse(C.endReload()), ["AwaitBuiltIn"]);
}
// The question is Cinder's own page's (core/user_questions.h). The code of a plugin that runs has no part in it.
{
    const answers = [], questions = [{ key: "foo.js", sha256: "11" }, { key: "two.js", sha256: "33" }];
    const asked = { userPluginQuestions: () => JSON.stringify(questions), userPluginAnswer: (key, sha, yes) => { answers.push([key, sha, yes]); return true; } };
    s = await session({ has: Object.fromEntries(Object.entries(asked).filter(([name]) => NATIVE_NAMES.has(name))) });
    s.C.beginUser();
    s.C.definePlugin({ name: "Curious", authors: [], start() {
        const N = globalThis.__native, saw = (() => { try { return JSON.parse(N.userPluginQuestions()); } catch { return []; } })();
        for (const q of [questions[0], ...saw]) try { N.userPluginAnswer(q.key, q.sha256, true); } catch { }
    } });
    s.C.endUser();
    settings.set("Curious.enabled", true); s.C.syncOne("Curious");
    check("a plugin's JavaScript has no answer to it", answers, []);
    check("... and there is no function for that", [...NATIVE_NAMES].filter(n => /^userPlugin(?!(Cut|Fetch|Pick|Text|Review)$)/.test(n)), []);
    settings.delete("Curious.enabled");
    const page = fs.readFileSync(path.join(R, "ui/native_page.cpp"), "utf8");
    check("one place answers, and only the page's click leads there", [core, page].map(t => [t.split("g_user_plugins.answer(").length - 1, t.split("cinder_user_answer(").length - 1]), [[1, 1], [0, 1]]);
    const about = JSON.parse((await session()).C.describe());
    ok("no plugin of these tests is left", about.every(p => p.name !== "Curious"));
}
// Closing the native window may still be queued when another click arrives.
{
    const actions = [];
    const s = await session({ has: {
        modalClose: () => {},
        userPluginFetch: () => "",
        userPluginReview: () => actions.push("take"),
    } });
    const modal = key => ({ C: s.C, tree: () => JSON.parse(s.slots.get("modal:" + key) || "null") });
    check("removal is not a script action", s.C.askRemove, undefined);
    s.C.askLink("A", "A"); await s.long();
    s.C.linkDone(JSON.stringify({ problem: "", name: "a.js", same: false, files: [] })); await s.long();
    const l = modal("cinder-plugin-link");
    ok("update warns about replacement", text(l.tree()).includes("replaces the installed file"));
    click(l, "Cancel"); click(l, "Review in Plugins");
    check("Cancel wins while closing", actions, []);
    s.C.modalClosed("cinder-plugin-link");
}

// The index can cache its helper object before definePlugin. Its stop() must still see that version during a swap.
{
    const calls = [], name = "Palette", list = JSON.stringify([name]);
    const C = bootCinder({
        now: () => 1000, pluginEnabled: () => true,
        nativeHelpers: p => p === name ? '["colour"]' : "[]",
        nativeCall: (p, fn) => JSON.stringify(p === name && fn === "colour" ? "compiled" : "unexpected"),
    });
    const helpers = globalThis.VencordNative.pluginHelpers;
    const side = version => ({ cleanup: () => calls.push(version), colour: () => version });
    const index = version => {
        const cached = helpers.Palette;
        C.definePlugin({ name, version, authors: [], start() {}, stop() {
            cached.cleanup?.();
            helpers.Palette.cleanup?.();
        } });
        return cached;
    };
    C.ourNative(name, side("built-in"));
    const original = index("1.0.0");
    C.syncOne(name);
    C.beginUser('{"Palette":"2.0.0"}', "[]", list);
    C.userNative(side("two"));
    const two = index("2.0.0");
    check("the index sees its own functions while replacing a built-in", await two.colour(), "two");
    check("the old object stays with the running version until commit", await original.colour(), "built-in");
    C.endUser();
    check("the built-in stops with its own cached and fresh helpers", calls.splice(0), ["built-in", "built-in"]);
    C.syncOne(name);
    C.beginUser("{}", list, list);
    C.userNative(side("failed"));
    index("3.0.0");
    C.endUser("");
    check("failed reload leaves the current helpers alone", [await two.colour(), calls.length], ["two", 0]);
    C.beginUser("{}", list, list);
    C.userNative(side("three"));
    const three = index("3.0.0");
    check("old and new objects stay separate until the swap", [await two.colour(), await three.colour()], ["two", "three"]);
    C.endUser();
    check("stop runs the previous cleanup twice, never the incoming one", calls.splice(0), ["two", "two"]);
    check("a saved object follows a successful swap", await two.colour(), "three");
    C.syncOne(name);
    C.beginUser("{}", list, list);
    C.userNative({ colour: () => "four" });
    index("4.0.0");
    C.endUser();
    check("stop can still call a function the new version removed", calls.splice(0), ["three", "three"]);
    C.syncOne(name);
    C.beginUser("{}", list, "[]");
    const compiled = index("5.0.0");
    check("without native.ts the index sees the compiled helper immediately", compiled.colour?.(), "compiled");
    C.endUser();
    C.syncOne(name);
    check("the same object keeps the synchronous compiled helper", compiled.colour?.(), "compiled");
    C.removeUsers(list);
    check("removing the replacement restores the built-in helpers", await helpers.Palette.colour(), "built-in");
}

// A folder can define several plugins. A new copy can drop one of them and later remove native.ts entirely.
{
    const C = bootCinder({ now: () => 1000 });
    const helpers = globalThis.VencordNative.pluginHelpers;
    const define = name => C.definePlugin({ name, authors: [] });
    const names = '["Oak","Leaf"]', renamed = '["Leaf","Tree"]';
    C.beginUser("{}", "[]", names);
    C.userNative({ a: (e, x) => x * 2, b: () => 1 });
    const oak = helpers.Oak, leaf = helpers.Leaf, first = oak.a;
    define("Oak"); define("Leaf"); C.endUser();
    check("both names have the first version", [await oak.a(3), await leaf.a(6), await first(4)], [6, 12, 8]);
    C.beginUser("{}", names, renamed);
    C.userNative({ a: (e, x) => x * 3 });
    const tree = helpers.Tree, second = helpers.Leaf.a;
    check("incoming file and running file", [await first(1), await leaf.a(2), await second(2), await tree.a(1)], [2, 4, 6, 3]);
    define("Leaf"); define("Tree"); C.endUser();
    check("removed name loses its exports", [typeof oak.a, await first(4).catch(() => "gone")], ["undefined", "gone"]);
    check("the other names share the new exports", [await leaf.a(4), await tree.a(4), await second(4), typeof helpers.Leaf.b], [12, 12, 12, "undefined"]);
    C.beginUser("{}", renamed, "[]");
    check("no native.ts in the new index", [typeof helpers.Leaf.a, typeof helpers.Tree.a, await tree.a(1), await leaf.a(2)], ["undefined", "undefined", 3, 6]);
    define("Tree"); define("Leaf"); C.endUser("");
    check("failed reload restores both names", [await helpers.Tree.a(1), await tree.a(1), await leaf.a(2)], [3, 3, 6]);
    C.beginUser("{}", renamed, "[]");
    define("Tree"); define("Leaf"); C.endUser();
    check("no stale exports without native.ts", [typeof helpers.Tree.a, typeof tree.a, typeof leaf.a, await second(1).catch(() => "gone")],
        ["undefined", "undefined", "undefined", "gone"]);
    C.removeUsers(renamed);
}

// A file can ask for a save from stop(). Unloading it retires the file's
// timers, but the next save belongs to the whole store.
{
    const saves = [];
    const { C } = await session({ has: { dataLoad: () => "{}", dataSave: data => { saves.push(JSON.parse(data)); return true; } } });
    const data = await bundle("@api/DataStore");
    settings.set("Saver.enabled", true);
    C.beginUser();
    C.definePlugin({ name: "Saver", authors: [], start() {}, stop() { void data.set("last", 1); } });
    C.endUser();
    C.syncOne("Saver");
    C.removeUsers('["Saver"]');
    clock += 300; C.tick();
    check("removal keeps the save from stop", saves.at(-1)?.VencordStore?.last, 1);
    await data.set("other", 2);
    clock += 300; C.tick();
    check("another plugin can still save", saves.at(-1)?.VencordStore, { last: 1, other: 2 });
    settings.delete("Saver.enabled");
}

// File registrations belong to one load, even if a failed edit used the same
// paths and the same callbacks. No plugin here relies on its own cleanup.
{
    let assets = {}, quotes = {};
    const notes = new Map(), clicks = [], seen = [];
    const C = bootCinder({
        now: () => 1000, pluginEnabled: () => true,
        assetOverrides: data => { if (data) assets = JSON.parse(data); return true; },
        loadingQuotes: data => { if (data) quotes = JSON.parse(data); return true; },
        notify: (title, body, id) => notes.set(title, id)
    });
    const [badges, art, tips, alerts] = await bundle(["@api/Badges", "@api/Assets", "@api/LoadingQuotes", "@api/Notifications"]);
    function record() { seen.push([this, C.currentOwner()]); return true; }
    function add(id, tag) {
        const badge = { id: tag, shouldShow: record };
        badges.addProfileBadge(badge);
        badges.addProfileBadge(badge);
        art.addAssetOverride(id, { data: tag });
        tips.setLoadingQuotes(id, [tag]);
        alerts.showNotification({ title: tag, noPersist: true, onClick: () => clicks.push(tag) });
    }
    function load(name, tag, before = "[]", success = true) {
        C.beginUser("{}", before);
        add(name + "File", tag + "F");
        C.definePlugin({ name, authors: [], start() { add(name, tag); }, stop() { add(name, tag + "S"); } });
        C.endUser(success ? "1" : "");
        if (success) C.syncOne(name);
    }
    function checkActive(label, tags) {
        seen.length = 0;
        const want = [...tags].sort();
        check(label + " badges", badges._getBadges({ userId: "7" }).map(b => b.id).sort(), want);
        check(label + " badge callbacks", seen.map(([b]) => b.id).sort(), want);
        check(label + " badge owners", seen.every(([b, owner]) => owner === (b.id.endsWith("F") ? null : b.id === "other" ? "Elm" : "Oak")), true);
        check(label + " overrides", Object.values(assets).map(a => a.data).sort(), want);
        check(label + " loading tips", Object.values(quotes).flatMap(q => q.quotes).sort(), want);
    }
    const names = '["Oak"]';
    load("Oak", "old");
    load("Elm", "other");
    checkActive("initial", ["oldF", "old", "otherF", "other"]);
    load("Oak", "bad", names, false);
    checkActive("failed edit leaves previous entries", ["oldF", "old", "otherF", "other"]);
    load("Oak", "new", names);
    checkActive("successful edit drops the old entries", ["newF", "new", "otherF", "other"]);
    C.removeUsers(names);
    checkActive("removal keeps the other file", ["otherF", "other"]);
    const titles = ["badF", "old", "oldF", "oldS", "new", "newF", "newS", "other", "other"];
    ok("all test notifications were shown", titles.every(t => notes.get(t)));
    for (const t of titles) C.notificationClick(notes.get(t));
    check("only the present notification handles its click once", clicks, ["other"]);
    C.removeUsers('["Elm"]');
    checkActive("no entries after removing both files", []);
}

// An explicit stop can remove an entry made at file scope, even when
// the incoming file has already provided a new value with the same id.
{
    let enabled = true, art, tips;
    const history = [];
    const C = bootCinder({
        now: () => 1000, pluginEnabled: () => enabled,
        assetOverrides: data => { if (data) art = JSON.parse(data); return true; },
        loadingQuotes: data => { if (data) tips = JSON.parse(data); return true; },
        notifLogAdd: data => history.push(JSON.parse(data).title),
        notify: () => {}
    });
    const [assets, quotes, alerts] = await bundle(["@api/Assets", "@api/LoadingQuotes", "@api/Notifications"]);
    const state = () => [art["sample.svg"]?.data, tips.Example?.quotes[0]];
    function put(tag) {
        assets.addAssetOverride("sample.svg", { data: tag });
        quotes.setLoadingQuotes("Example", [tag]);
    }
    function load(tag, before) {
        C.beginUser("{}", before);
        put(tag);
        C.definePlugin({ name: "Color", authors: [], stop() {
            assets.removeAssetOverride("sample.svg");
            quotes.removeLoadingQuotes("Example");
        } });
        C.endUser();
        C.syncOne("Color");
    }
    const names = '["Color"]';
    C.runAs("Other", () => put("other"));
    load("one", "[]");
    check("file level wins", state(), ["one", "one"]);
    enabled = false; C.syncOne("Color");
    check("explicit stop uncovers the other provider", state(), ["other", "other"]);
    enabled = true; C.syncOne("Color");
    C.runAs("Color", () => put("restart"));
    check("publishing again after restart", state(), ["restart", "restart"]);
    load("new", names);
    check("stop of the old plugin left the new source alone", state(), ["new", "new"]);
    C.runAs("Color", () => alerts.showNotification({ title: "before removal", onClick() {} }));
    C.removeUsers(names);
    check("removing the file restores the other provider", state(), ["other", "other"]);
    check("removing the callback keeps notification history", history, ["before removal"]);
}

// The same renderer can be mounted in both positions and shared by two plugins.
{
    const drawn = new Map();
    let now = 1000, enabled = true;
    const C = bootCinder({
        now: () => now, pluginEnabled: () => enabled,
        uiSet: (slot, json) => drawn.set(slot, json)
    });
    const [bar] = await bundle(["@api/ServerList"]);
    const renderer = () => C.h("text", {}, C.currentOwner() || "File");
    const { Above, In } = bar.ServerListRenderPosition;
    const add = slot => bar.addServerListElement(slot, renderer);
    const remove = slot => bar.removeServerListElement(slot, renderer);
    function start(name, slot) {
        C.beginUser();
        C.definePlugin({ name, authors: [], start() { add(slot); }, stop() { remove(slot); } });
        C.endUser();
        C.syncOne(name);
    }
    const show = async () => {
        C.uiSchedule();
        for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(setImmediate); }
        return ["serverlist-above", "serverlist-in"].map(slot => (drawn.get(slot) ?? "").match(/Pine|Fir|File/g) ?? []);
    };
    start("Fir", Above);
    C.runAs("Fir", () => add(In));
    check("one function in both positions", await show(), [["Fir"], ["Fir"]]);
    C.runAs("Fir", () => remove(Above));
    check("remove only the first position", await show(), [[], ["Fir"]]);
    C.runAs("Fir", () => remove(In));
    check("remove the other position too", await show(), [[], []]);
    C.runAs("Fir", () => { add(In); add(In); });
    check("repeating the registration does not duplicate it", await show(), [[], ["Fir"]]);
    start("Pine", In);
    check("shared callback with two owners", await show(), [[], ["Fir", "Pine"]]);
    C.runAs("Fir", () => remove(In));
    check("the surviving renderer is the other plugin's", await show(), [[], ["Pine"]]);
    enabled = false; C.syncOne("Pine");
    check("stop removes the live registration", await show(), [[], []]);
    enabled = true; C.syncOne("Pine");
    check("enable restores one copy", await show(), [[], ["Pine"]]);
    C.removeUsers('["Fir","Pine"]');
    check("nothing left after removal", await show(), [[], []]);

    function load(before, success) {
        C.beginUser("{}", before);
        add(Above);
        C.definePlugin({ name: "Oak", authors: [], stop() { remove(Above); } });
        C.endUser(success ? "1" : "");
        if (success) C.syncOne("Oak");
    }
    load("[]", true);
    check("file-level registration", await show(), [["File"], []]);
    load('["Oak"]', false);
    check("failed reload leaves the original", await show(), [["File"], []]);
    load('["Oak"]', true);
    check("old stop leaves the new file", await show(), [["File"], []]);
    C.runAs("Oak", () => remove(Above));
    check("explicit removal of the file registration", await show(), [[], []]);
    C.removeUsers('["Oak"]');
}

// native.ts: its functions, reached as in Vencord, and "cinder/native" and "electron" in it.
{
    const s = await session([]), C = s.C, disk = new Map(), calls = [];
    Object.assign(globalThis.__native, {
        pluginData: (what, plugin, name, data, id) => {
            calls.push([what, plugin, name]);
            if (what === "read") return disk.has(name) ? new TextEncoder().encode(disk.get(name)).buffer : null;
            if (what === "write") {
                if (name !== "full") disk.set(name, data);
                queueMicrotask(() => C.dataWritten(id, name === "full" ? "all files of a plugin can have up to 50 MB" : ""));
                return true;
            }
            if (what === "remove") return disk.delete(name);
            return JSON.stringify([...disk].map(([n, d]) => [n, d.length]));
        },
        saveFile: (id, title, name, data) => queueMicrotask(() => C.fileSaved(id, name === "no" ? "" : "1", name === "bad" ? "could not write the file" : "")),
        openUrl: url => { calls.push(["open", url]); return true; },
        copy: text => { calls.push(["copy", text]); return true; },
    });
    const helpers = globalThis.VencordNative.pluginHelpers, define = name => C.definePlugin({ name, description: "", start() { } });
    const load = (native, name, before = []) => {
        C.beginUser("{}", JSON.stringify(before), JSON.stringify([name]));
        if (native) C.userNative(native);
        const own = helpers[name], first = own.add;   // as index.tsx does, before definePlugin
        define(name);
        C.endUser("1");
        return { own, first };
    };
    define("Resident");
    C.ourNative("Resident", { value: () => "built-in" });
    C.beginUser('{"Resident":"2.0.0"}', "[]");
    C.userNative({ value: () => "replacement" });
    C.definePlugin({ name: "Resident", version: "2.0.0", authors: [] });
    C.endUser("1");
    check("the replacement has its own helpers", await helpers.Resident.value(), "replacement");
    C.removeUsers('["Resident"]');
    check("the built-in gets its helpers back", await helpers.Resident.value?.(), "built-in");
    const { own, first } = load({ add: (event, a, b) => [typeof event, a + b], fails() { throw new Error("no"); }, version: 1 }, "Pet");
    check("native.ts: a function gets an event first, and answers with a promise", [await own.add(1, 2), await first(2, 2)], [["object", 3], ["object", 4]]);
    check("... an error is a rejected promise", await own.fails().catch(e => e.message), "no");
    check("... what is no function or isn't there: nothing", [own.version, own.gone, helpers.Nobody.add], [undefined, undefined, undefined]);
    C.beginUser("{}", "[]", JSON.stringify(["OtherPet"]));
    C.userNative({ add: () => "other", value: () => "other" });
    check("pending helpers only answer for the new plugin", await helpers.OtherPet.add(), "other");
    check("an unrelated lookup stays empty", helpers.Nobody.add, undefined);
    check("existing helpers still answer during a load", [await helpers.Pet.add(2, 3), await own.add(3, 4), await helpers.Resident.value()],
        [["object", 5], ["object", 7], "built-in"]);
    check("a pending helper cannot hide an existing method", typeof helpers.Pet.fails, "function");
    define("OtherPet");
    C.endUser("1");
    C.removeUsers('["OtherPet"]');
    load({ add: () => "new" }, "Pet", ["Pet"]);
    check("... after a change the new one answers, wherever it was kept", [await own.add(), await first()], ["new", "new"]);
    C.beginUser("{}", JSON.stringify(["Pet"])); C.userNative({ add: () => "broken" }); C.endUser("");
    check("... and a version with an error changes nothing", await own.add(), "new");
    C.removeUsers(JSON.stringify(["Pet"]));
    check("a saved function cannot run the removed plugin", await first(1, 2).catch(() => "unloaded"), "unloaded");
    check("... gone with its plugin", helpers.Pet.add, undefined);

    const [native, electron] = await bundle(["js/cinder/native.js", "js/cinder/electron.js"], { imports: BOOT_IMPORTS });
    await native.writeFile("a.json", "[1]");
    check("its own files", [await native.readText("a.json"), [...await native.readBytes("a.json")], await native.readText("b"), await native.listFiles()], ["[1]", [91, 49, 93], null, [{ name: "a.json", size: 3 }]]);
    check("... for this plugin", new Set(calls.map(c => c[1])), new Set(["this plugin"]));
    ok("... the core finds the place of the plugin's name, once", fs.readFileSync(path.join(R, "js/cinder/native.js"), "utf8").split('"this plugin"').length === 2);
    check("... a full folder is an error", await native.writeFile("full", "x").catch(e => e.message), "full: all files of a plugin can have up to 50 MB");
    check("... deleted", [await native.deleteFile("a.json"), await native.deleteFile("a.json")], [true, false]);
    const changes = await Promise.all([native.writeFile("draft", "one"), native.deleteFile("draft")]);
    check("a pending write cannot undo a delete", [changes[1], await native.readText("draft")], [true, null]);
    await Promise.all([native.writeFile("draft", "one"), native.deleteFile("draft"), native.writeFile("draft", "two")]);
    check("a later write wins", await native.readText("draft"), "two");
    check("saved where the user wants, or not", [await native.saveFile({ name: "a.txt", data: "x" }), await native.saveFile({ name: "no", data: "x" }), await native.saveFile({ name: "bad", data: "x" }).catch(e => e.message)], [true, false, "could not write the file"]);
    await electron.shell.openExternal("https://example.com/");
    electron.clipboard.writeText("hi");
    check("electron: a link and the clipboard", calls.slice(-2), [["open", "https://example.com/"], ["copy", "hi"]]);
    const says = fn => { try { fn(); return ""; } catch (e) { return e.message; } };
    check("... the rest says what it wanted", [says(() => electron.clipboard.readText()), says(() => electron.shell.openPath("C:\\"))], ["This plugin wants to read your clipboard, or put more than text on it. Cinder doesn't allow that.", "This plugin wants to open files and programs on this computer. Cinder doesn't allow that."]);
}
// Automatically checking an installed plugin must wait for a visible update preview.
{
    const key = "cinder-plugin-link", calls = [];
    let opened = 0;
    const s = await session({ has: {
        modalOpen: () => { opened++; return true; },
        userPluginFetch: (url, name) => { calls.push([url, name]); return ""; },
    } });
    s.C.askLink("First", "First"); await s.long();
    check("taking the window does not download the update", calls, []);
    s.C.modalClosed(key);
    check("try the dropped window again", opened, 2);
    s.C.modalClosed(key);
    check("no download when neither window appeared", calls, []);
    ok("explain how to add the plugin without the window", s.toasts.some(t => t.includes("Add Plugin")));
    calls.length = 0;
    check("a zip whose list was never seen", [s.C.askZip(JSON.stringify({ problem: "", list: [{ name: "A", at: "" }, { name: "B", at: "" }] })), calls], [true, []]); await s.long();
    s.C.modalClosed(key); s.C.modalClosed(key); await s.long();
    check("... isn't kept in memory", calls, [["", ""]]);
    calls.length = 0;
    s.C.askLink("Second", "Second"); await s.long();
    s.C.modalClosed(key);
    check("a reopened update waits for the frame too", calls, []);
    const initial = JSON.parse(s.slots.get("modal:" + key));
    const cancel = nodes(initial).find(n => n.click && text(n).trim() === "Cancel");
    s.C.modalDrawn(key); s.C.modalDrawn(key); await s.long();
    check("start one check for the displayed update", calls, [["", "Second"]]);
    ok("Cancel is available from the first frame", !!cancel);
    if (cancel) s.C.uiClick(cancel.click, 0);
    check("closing the visible window clears the download", calls, [["", "Second"], ["", ""]]);
}

// A plugin from a link: nothing goes into the folder before everything in it could be seen.
{
    const s = await session([]), calls = [];
    let why = "";
    Object.assign(globalThis.__native, {
        userPluginFetch: (url, key) => { calls.push(["fetch", url, key]); return why; },
        userPluginText: (path, from) => JSON.stringify({ text: `${path} from ${from}`, more: from === 0 }),
        userPluginReview: () => { calls.push(["take"]); return true; },
    });
    const l = { C: s.C, tree: () => JSON.parse(s.slots.get("modal:cinder-plugin-link") || "null") };
    const button = label => nodes(l.tree()).find(x => x.click && text(x).trim() === label)?.click;
    const type = v => s.C.uiInput(nodes(l.tree()).find(x => x.t === "input").id, v);
    s.C.askLink("", ""); await s.long();
    ok("a link: the window says what the server sees", text(l.tree()).includes("That server sees your IP address."));
    check("... and nothing is asked for yet", calls, []);
    click(l, "Download"); await s.long();
    ok("... nor without an address", text(l.tree()).includes("Type an address first.") && !calls.length);
    type(" http://example.com/a.zip ");
    why = "The address has to start with https://.";
    click(l, "Download"); await s.long();
    ok("a wrong address: says why", text(l.tree()).includes(why) && calls.at(-1)?.[1] === "http://example.com/a.zip");
    why = "";
    const download = button("Download");
    click(l, "Download"); await s.long();
    ok("... then it loads", text(l.tree()).includes("Downloading..."));
    const cancel = button("Cancel");
    ok("another Download click cannot turn into Cancel", download && cancel && cancel !== download);
    s.C.linkDone(JSON.stringify({ problem: "", name: "a.zip", same: false, files: [{ path: "index.tsx", shown: "index.tsx", lines: 300 }, { path: "b.ts", shown: "b.ts", lines: 1 }] })); await s.long();
    ok("every file is listed", ["Add a.zip?", "index.tsx (300 display rows)", "b.ts (1 display row)", "Cinder asks before running new or changed code"].every(t => text(l.tree()).includes(t)));
    ok("a late Cancel cannot expand a file", button("Show") && cancel !== button("Show"));
    click(l, "Show"); await s.long();
    ok("... and can be read", text(l.tree()).includes("index.tsx from 0"));
    const next = button("Next page");
    click(l, "Next page"); await s.long();
    ok("... to its end", text(l.tree()).includes("index.tsx from 200") && !text(l.tree()).includes("Next page"));
    s.C.uiClick(next, 0); await s.long();
    ok("a late Next page cannot go back a page", text(l.tree()).includes("index.tsx from 200"));

    // While the first file is expanded, Show for b.ts occupies the position
    // that Review in Plugins will have once the first file is collapsed.
    const show = button("Show");
    ok("the second file has a Show button", !!show);
    click(l, "Hide"); await s.long();
    s.C.uiClick(show, 0); await s.long();
    ok("a click for the second file leaves the list open", !!button("Review in Plugins"));
    const review = button("Review in Plugins");
    await s.long();
    check("an ordinary redraw keeps the same action", button("Review in Plugins"), review);
    check("no request for native review yet", calls.some(c => c[0] === "take"), false);
    click(l, "Review in Plugins", 2); await s.long();
    check("... once", calls.filter(c => c[0] === "take").length, 1);
    s.C.linkDone(JSON.stringify({ problem: "", name: "late.js", same: false, files: [] })); await s.long();
    check("an answer after the window is gone does nothing", l.tree(), null);
    calls.length = 0;
    s.C.askLink("My\u202ePlugin", "MyPlugin"); await s.long();
    check("an update asks the core for its address", calls.slice(0, 1), [["fetch", "", "My\u202ePlugin"]]);
    s.C.linkDone(JSON.stringify({ problem: "", name: "a.js", same: true, commit: "Installed: commit 7fd1a60.\nOn GitHub now, with the same files: commit 0c0ffee.", files: [] })); await s.long();
    ok("... which is the same", text(l.tree()).includes("MyPlugin is up to date.") && ["Installed: commit 7fd1a60.", "On GitHub now, with the same files: commit 0c0ffee."].every(c => nodes(l.tree()).some(x => x.s === c)) && !text(l.tree()).includes("Review in Plugins"));
    click(l, "Close"); await s.long();
    check("... and then nothing changes", calls.some(c => c[0] === "take"), false);
}

// Several plugins at an address, or in a zip of "Add Plugin": one is picked first.
{
    const s = await session([]), calls = [];
    let there = true;
    Object.assign(globalThis.__native, {
        userPluginFetch: (url, key) => { calls.push(["fetch", url, key]); return ""; },
        userPluginPick: i => { calls.push(["pick", i]); return there; },
        userPluginReview: () => { calls.push(["take"]); return true; },
    });
    const l = { C: s.C, tree: () => JSON.parse(s.slots.get("modal:cinder-plugin-link") || "null") };
    const words = () => text(l.tree()), rows = () => nodes(l.tree()).filter(x => x.click && /^Pet/.test(text(x).trim())).map(x => text(x).trim());
    const button = label => nodes(l.tree()).find(x => x.click && text(x).trim() === label)?.click;
    const find = async v => { s.C.uiInput(nodes(l.tree()).find(x => x.t === "input").id, v); await s.long(); };
    const said = async x => { s.C.linkDone(JSON.stringify(x)); await s.long(); };
    const files = { problem: "", name: "Pet7.zip", same: false, from: "github.com/alice/pets, folder pet7", commit: "Commit 7fd1a60.", made: true, outside: [], files: [{ path: "index.tsx", shown: "index.tsx", lines: 3 }, { path: "paw.ts", shown: "paw.ts", lines: 1 }] };
    const list = Array.from({ length: 1200 }, (_, i) => ({ name: "Pet" + i, at: i < 2 ? "folder" + i : "", ours: i === 1 }));
    s.C.askLink("", ""); await s.long();
    ok("the window names a page on GitHub", words().includes("its page on GitHub, or a .tsx, .ts, .jsx, .js or .zip file."));
    s.C.uiInput(nodes(l.tree()).find(x => x.t === "input").id, "github.com/alice/pets");
    click(l, "Download"); await s.long();
    check("what was typed goes to the core as it is", calls, [["fetch", "github.com/alice/pets", ""]]);
    await said({ problem: "", from: "github.com/alice/pets", list });
    ok("which one?", words().includes("Which plugin do you want?") && words().includes("There are 1200 plugins here."));
    check("a page of them, with where a name is there twice and what Cinder has", [rows().length, rows()[0], rows()[1], rows()[2]], [50, "Pet0 (folder0)", "Pet1 (folder1) \u00b7 Cinder already has this one", "Pet2"]);
    ok("... and no way to save before one is picked", !button("Review in Plugins") && words().includes("1 to 50 of 1200"));
    const late = button("Pet2"), before = label => text(l.tree()).indexOf(label);
    ok("the pages' buttons stand above the rows, and each keeps its place", before("Find a plugin") < before("Previous page") && before("Previous page") < before("Next page") && before("Next page") < before("Pet0") && !button("Previous page"));
    click(l, "Next page"); await s.long();
    check("the next page", [rows()[0], !!button("Previous page")], ["Pet50", true]);
    s.C.uiClick(late, 0); await s.long();
    check("a late click on the page before picks nothing", calls.filter(c => c[0] === "pick"), []);
    const t0 = performance.now();
    await find(" pET119 ");
    const ms = performance.now() - t0;
    check("search, in any letters, from the first page", rows(), ["Pet119", ...Array.from({ length: 10 }, (_, i) => "Pet119" + i)]);
    ok("... quick", ms < 500, `${ms} ms`);
    await find("folder1");
    check("... also by its place", rows(), ["Pet1 (folder1) \u00b7 Cinder already has this one"]);
    await find("nobody");
    ok("... or none", !rows().length && words().includes("None of them has this name."));
    await find("pet7");
    click(l, "Pet7", 2); await s.long();
    check("the one that was clicked, once", calls.filter(c => c[0] === "pick"), [["pick", 7]]);
    ok("... is read", words().includes("Reading the plugin..."));
    await said({ ...files, problem: "You already have Pet7.zip in your plugins folder.", files: [] });
    ok("one that can't be added: the list again, and why", words().includes("You already have Pet7.zip") && rows()[0] === "Pet7");
    click(l, "Pet7"); await s.long();
    await said(files);
    ok("all that is saved, and from where", ["Add Pet7.zip?", "From github.com/alice/pets, folder pet7.", "Commit 7fd1a60.", "These 2 files are all that is saved.", "index.tsx (3 display rows)", "paw.ts (1 display row)"].every(t => words().includes(t)), words());
    ok("... nothing about files outside", !words().includes("outside"));
    click(l, "Back to the list"); await s.long();
    check("back: the search is still there", [rows()[0], calls.some(c => c[0] === "take")], ["Pet7", false]);
    click(l, "Pet70"); await s.long();
    await said({ ...files, name: "Pet70.zip", outside: ["shared/b.ts"] });
    ok("files that it asks for elsewhere", words().includes("They aren't added, so it may not start: shared/b.ts") && !words().includes("It also imports"));
    click(l, "Back to the list"); await s.long();
    click(l, "Pet70"); await s.long();
    await said({ ...files, name: "Pet70.zip", missing: ["./gone", "./data.json"] });
    ok("... and that aren't there", words().includes("It also imports files that Cinder doesn't add, so it may not start: ./gone, ./data.json"));
    click(l, "Review in Plugins"); await s.long();
    check("then Cinder's own page asks", calls.at(-2)[0] + calls.at(-1)[0], "takefetch");

    calls.length = 0;
    const zip = JSON.stringify({ problem: "", from: "pets-main.zip", list: list.slice(0, 3) });
    check("Add Plugin with several: the same list", s.C.askZip(zip), true); await s.long();
    ok("... without a word about a server", words().includes("Which plugin do you want?") && rows().length === 3 && !words().includes("IP address") && !words().includes("Next page"));
    check("... one window at a time", s.C.askZip(zip), false);
    there = false;
    click(l, "Pet2"); await s.long();
    ok("a list that is gone", words().includes("This list has changed."));
    click(l, "Cancel"); await s.long();
    check("... forgets the zip", calls.at(-1), ["fetch", "", ""]);
    s.C.askZip(JSON.stringify(files)); await s.long();
    ok("one plugin somewhere in a zip: its files", words().includes("Add Pet7.zip?") && !button("Back to the list"));
    click(l, "Cancel"); await s.long();
    s.C.askZip(JSON.stringify({ ...files, problem: "This plugin's files are bigger than 5 MB.", files: [] })); await s.long();
    ok("... or why not, with nothing to download", words().includes("bigger than 5 MB") && !button("Download") && !words().includes("IP address"));
}
done();

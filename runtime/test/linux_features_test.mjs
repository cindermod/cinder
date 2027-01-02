// What Linux can't do yet, as the sources say it (tools/check-plugin/linux.mjs): core/vpcore.cpp must record the same
// features, every plugin that comes with Cinder and can do nothing there must say so, and docs/linux-plugins.md must say
// what the app says. Run: node runtime/test/linux_features_test.mjs (needs npm install in runtime/tools).
// The doc again after a change (a test can't write outside its own folder, so the shell does):
//   node runtime/test/linux_features_test.mjs --doc 2> docs/linux-plugins.md
import fs from "node:fs";
import path from "node:path";
import { FEATURE_SYMBOLS, LINUX_ANSWERS, linuxStates, nativePatches, symbolPlatforms } from "../tools/check-plugin/linux.mjs";
import { BOOT_IMPORTS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const read = f => fs.readFileSync(path.join(R, f), "utf8").replace(/\r\n/g, "\n");
const states = linuxStates(), patches = nativePatches();
ok("the declarations were read", symbolPlatforms().size > 200, symbolPlatforms().size);

const dirs = fs.readdirSync(path.join(R, "plugins")).filter(d => ["index.ts", "index.tsx"].some(f => fs.existsSync(path.join(R, "plugins", d, f))));
const natives = dirs.filter(d => fs.existsSync(path.join(R, "plugins", d, "native.cpp")));
check("every NativePatch was read", natives.filter(d => /\bNativePatch \w+\{/.test(read(`plugins/${d}/native.cpp`)) && !patches.some(p => p.dir === d)), []);

// ---- core/vpcore.cpp says what each of them came to ------------------------------------------
{
    const vpcore = read("core/vpcore.cpp"), recorded = new Set(patches.map(p => p.feature).filter(Boolean));
    for (const m of vpcore.matchAll(/(?:cinder_feature_try|feature_is)\((?:\{([^}]*)\}|("[^"]*")),/g))
        for (const [, f] of (m[1] ?? m[2]).matchAll(/"([\w.]+)"/g)) recorded.add(f);
    for (const [, f] of vpcore.match(/for \(const char\* m : \{([^}]*)\}\)\n\s*cinder_feature_try\(\(std::string\("menu\."\)/)[1].matchAll(/"(\w+)"/g)) recorded.add(`menu.${f}`);
    ok("... and core/js.cpp serverMenus() answers with the hook of a server's menu on Linux",
        /n_server_menus\([^{]*\{[\s\S]*?defined\(__linux__\)\n\s*return JS_NewBool\(ctx, nav_menus_has\("guild"\)\);/.test(read("core/js.cpp")));
    const C = bootCinder({ now: () => 1000 });
    const known = [...Object.keys(FEATURE_SYMBOLS), ...Object.keys(LINUX_ANSWERS)];
    check("core/vpcore.cpp records each feature that this knows", known.filter(f => !recorded.has(f)), []);
    check("... this knows each that it records", [...recorded].filter(f => !known.includes(f) && !f.startsWith("hook.")), []);
    // (color.user and the gateway's have a list for Linux and one for the others)
    const needs = [...vpcore.matchAll(/feature_is\(\{([^}]*)\},[^{]*\{([^}]*)\}/g)].map(m => m.slice(1).map(l => [...l.matchAll(/"([\w.]+)"/g)].map(q => q[1])));
    ok("... and the functions they stand on were read", needs.length > 12, needs.length);
    check("... and it asks for each function that this names for them, to say which one isn't there",
        [...new Set(needs.flatMap(([ids]) => ids))].filter(f => !needs.some(([ids, fns]) => ids.includes(f) && FEATURE_SYMBOLS[f].every(s => fns.includes(s)))), []);
    ok("... with the hook on a formatted text's parts, without which core/inline_icons.cpp says no colours",
        /g_line_colours = ss == MH_OK;/.test(read("core/inline_icons.cpp")) && FEATURE_SYMBOLS["color.user"].includes("rich_text_glyph_runs"));
    check("... and so does js/cinder.js", [...recorded].filter(f => !C.host.features().includes(f) && !f.startsWith("hook.")), []);
}

// ---- every plugin on such a Linux ------------------------------------------------------------
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => false, settingGet: () => "false", fetch: () => true, serverMenus: () => states["menu.guild"] === "yes",
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", states }),
}, { allowErrors: true });
await bundle(dirs.map(d => `plugins/${d}`), { imports: BOOT_IMPORTS });
const lacks = new Map(JSON.parse(C.hostReady()).map(p => [p.name, p]));
const all = JSON.parse(C.describe()).filter(p => !p.hidden);
ok("all the plugins are there", all.length > 120, all.length);
const known = new Set([...C.host.features(), "signin", ...Object.keys(states)]);
const own = f => /^hook\./.test(f) && all.some(p => f === `hook.${p.name}`);
for (const d of dirs) {
    const text = read(fs.existsSync(path.join(R, `plugins/${d}/index.ts`)) ? `plugins/${d}/index.ts` : `plugins/${d}/index.tsx`);
    const named = [...text.matchAll(/^    (?:requires|uses): (\[.*\]),/gm)].flatMap(m => JSON.parse(m[1])).flat();
    const wrong = named.filter(f => !known.has(f) && !own(f));
    if (wrong.length) check(`${d}: requires and uses name features that exist`, wrong, []);
}
check("a plugin whose native.cpp isn't there on Linux says so",
    natives.map(d => patches.find(p => p.dir === d)?.plugin).filter(n => n && states[`hook.${n}`] !== "yes" && !lacks.has(n)), []);
check("one with every feature it uses says nothing", ["NoTrack", "Settings", "ServerListIndicators"].filter(n => lacks.has(n) || !all.some(p => p.name === n)), []);
// By what they need, so that these stay true while Linux gains features.
for (const [name, f] of [["QuickReply", "keys"], ["VoiceChatDoubleClick", "channel.click"], ["OpenInApp", "links.hook"], ["LoadingQuotes", "loading.quotes"], ["TypingIndicator", "text.channelRow"],
    ["SpotifyControls", "slot.account"], ["AccountPanelServerProfile", "profile.open"], ["MessageLatency", "text.messageHeader"], ["ForceOwnerCrown", "text.memberRow"], ["CustomCommands", "commands"]])
    ok(`${name}: can't be switched on without ${f}, and names it`, states[f] === "yes" || lacks.get(name)?.off.includes(C.host.words(f)), lacks.get(name)?.off);
for (const name of ["CharacterCounter", "PinDMs", "GifPaste", "DisableCallIdle", "NoSystemBadge", "SecretRingToneEnabler", "NoServerEmojis", "PictureInPicture", "AlwaysExpandRoles", "BetterUploadButton", "oneko"])
    ok(`${name}: can do nothing without its native.cpp`, states[`hook.${name}`] === "yes" || /^Does nothing on Linux yet[:.] /.test(lacks.get(name)?.off ?? ""), lacks.get(name)?.off);
for (const [name, f] of [["CustomIdle", "hook.CustomIdle"], ["VolumeBooster", "hook.VolumeBooster"], ["ServerInfo", "image.paint"], ["QuickMention", "composer.text"], ["ShowHiddenThings", "text.messageHeader"]])
    ok(`${name}: works in part without ${f}, and keeps its switch`, states[f] === "yes" || lacks.get(name)?.off === "" && lacks.get(name).note && lacks.get(name).part, JSON.stringify(lacks.get(name)));

// ---- the doc ---------------------------------------------------------------------------------
{
    const file = path.join(R, "../docs/linux-plugins.md");
    const sorted = all.map(p => p.name).sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1);
    const off = sorted.filter(n => lacks.get(n)?.off), part = sorted.filter(n => lacks.has(n) && !lacks.get(n).off), full = sorted.filter(n => !lacks.has(n));
    // What the list can't say by itself. One goes as soon as its plugin isn't in that part any more.
    const notes = [
        ["BetterFormatting", part, "**BetterFormatting**'s button opens its menu of formats; the one you pick is copied, to paste into the message box, because Cinder can't read that box here. Text between the wrappers (`^^like this^^`) is changed when you send it."],
        ["JumpToTop", part, "**JumpToTop** works: its button is in the chat bar instead."],
        ["KeepCurrentChannel", full, "JumpToTop and **KeepCurrentChannel** (below) go to a channel through Discord's own link handler, so the regular Discord isn't opened for it."],
    ].filter(([name, list]) => list.includes(name));
    const cell = t => t.replaceAll("|", "\\|");
    const doc = `# Plugins on Linux

What each of Cinder's plugins can do on Linux. The app says the same: a plugin that can do nothing yet has no switch, and
its card says why; one that works in part says what is missing on its page. \`cinder --status\` names them too. A plugin
that you had switched on stays chosen, and starts by itself once its part is there.

This page says what Cinder can do for each plugin, not that somebody tried each one: see [PROGRESS.md](../PROGRESS.md) for
that. What the app says comes from the Discord that runs, so a new version of Discord can take more away.

**${full.length}** have all they need, **${part.length}** work in part, **${off.length}** can't do anything yet.

## Can't do anything yet

| Plugin | What is missing |
|---|---|
${off.map(n => `| ${n} | ${cell(lacks.get(n).off.replace(/^Does nothing on Linux yet(: |\. Missing: )/, "").replace(/^./, c => c.toUpperCase()))} |`).join("\n")}

## Work in part

| Plugin | What is missing |
|---|---|
${part.map(n => `| ${n} | ${cell(lacks.get(n).note.split("\n").map(l => l.replace(/^Not available on Linux yet: /, "")).join("; ").replace(/^./, c => c.toUpperCase()))} |`).join("\n")}
${notes.map(([, , text]) => `\n- ${text}`).join("")}

## Have all they need

${full.join(", ")}.

## For developers

This page is written from the code by \`node runtime/test/linux_features_test.mjs --doc 2> docs/linux-plugins.md\`. The same
test checks that it is up to date.
`;
    if (process.argv.includes("--doc")) { process.stderr.write(doc); process.exit(0); }
    const now = fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
    ok("docs/linux-plugins.md says the same (else run this with --doc, see above)", now === doc);
}
done();

// Node test: PictureInPicture. The work is native: core/experiments.cpp forces Phoenix's
// `2026-11-media-picture-in-picture` experiment while the plugin is on (its logic runs in
// test/experiment_override_test.cpp; the finder in patcher/tests/test_experiment_overrides.py and
// test_build_scans.py). This checks the definition, that the plugin's settings say whether the
// override is in (its native helper), and that the native side, the core list and the patcher's
// list name the same plugin and experiment.
// Run: node runtime/test/pictureinpicture_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

let available = true;
const calls = [];
bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    nativeHelpers: p => p === "PictureInPicture" ? '["status"]' : "[]",
    nativeCall: (p, name, args) => { calls.push([p, name, JSON.parse(args)]); return JSON.stringify({ available }); },
});
const { default: Plugin, statusText } = await bundle("plugins/pictureInPicture/index.tsx");

check("Vencord's name, tags and author; the description says what it is here",
    [Plugin.name, Plugin.tags, Plugin.authors.map(a => a.name), Plugin.description],
    ["PictureInPicture", ["Media", "Utility"], ["Lumap"],
        "Keeps videos and voice messages playing in Discord's own floating player when you switch channels or scroll away (Vencord's adds a pop-out button instead). Windows and Linux."]);
check("no settings but the status (no \"loop\": the player is Phoenix's)", Object.keys(Plugin.settings.def), ["status"]);

// The status line: asked of the native side each time it is drawn.
const text = v => JSON.stringify(v, (k, x) => typeof x === "function" ? undefined : x);
const Status = Plugin.settings.def.status.component;
available = true;
const on = text(Status());
available = false;
const off = text(Status());
check("the status asks the native helper", calls.map(c => c.slice(0, 2)), [["PictureInPicture", "status"], ["PictureInPicture", "status"]]);
check("hook in: says the player is available (not that it plays) and where its toggle is", on.includes(JSON.stringify(statusText(true)).slice(1, -1)) && statusText(true).includes("available") && statusText(true).includes("Settings > Appearance > Messages"), true);
check("hook not in: \"Not available on this build\"", off.includes("Not available on this build"), true);

// The same plugin and experiment everywhere.
const native = fs.readFileSync(path.join(R, "plugins/pictureInPicture/native.cpp"), "utf8");
const list = fs.readFileSync(path.join(R, "core/experiment_override.h"), "utf8");
const patcher = fs.readFileSync(path.join(R, "../patcher/phxpatch.py"), "utf8");
const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8");
check("native side: registered under the plugin's name (portable), puts the hook in, a portable status helper",
    [/static NativePatch reg\{"PictureInPicture", start, true\}/.test(native), /if \(!experiment_overrides_install\(\)\)/.test(native),
        /static NativeHelper status_helper\{"PictureInPicture", "status", status, true\}/.test(native)],
    [true, true, true]);
check("core's list: this experiment, this plugin, forced on",
    /\{"2026-11-media-picture-in-picture", "PictureInPicture", true\}/.test(list), true);
check("the patcher's list is core's", patcher.match(/^EXPERIMENT_OVERRIDES = (\[.*\])$/m)?.[1], '["2026-11-media-picture-in-picture"]');
check("the evaluator is declared for the patcher (optional, Windows and Linux)", decls.includes(`("experiment_eval_bool", "wl", "")`), true);
done();

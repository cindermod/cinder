// Node test: oneko. The cat is native (plugins/oneko/native.cpp, its rules in test/oneko_test.cpp); this checks
// the definition is Vencord's and that the cat comes and goes with the plugin.
// Run: node runtime/test/oneko_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const calls = [], said = [];
bootCinder({ now: () => 1000, pluginEnabled: () => false });
let answer = true;
globalThis.VencordNative = { ...(globalThis.VencordNative ?? {}), pluginHelpers: { oneko: { show: on => { calls.push(on); return answer; } } } };
const { default: Plugin } = await bundle("plugins/oneko");
calls.length = 0;
check("Vencord's definition", [Plugin.name, Plugin.description, Plugin.authors.map(a => a.name), Plugin.tags, !!Plugin.enabledByDefault],
    ["oneko", "cat follow mouse (real)", ["Ven", "adryd"], ["Fun", "Appearance"], false]);
Plugin.start(); Plugin.stop();
check("there while the plugin is on, gone after", calls, [true, false]);
const warn = console.warn;
console.warn = (...a) => said.push(a.join(" "));
answer = false;
Plugin.start(); Plugin.stop();
console.warn = warn;
check("no cat could be made: says so, no error", said, ["[oneko] the cat's window could not be made. Turn oneko off and on to try again"]);

// A system without the native side: the settings page and the log say so.
bootCinder({ now: () => 1000, pluginEnabled: () => false });
globalThis.VencordNative = { ...globalThis.VencordNative, pluginHelpers: { oneko: {} } };
const { default: Elsewhere } = await bundle("plugins/oneko");
said.length = 0;
console.warn = (...a) => said.push(a.join(" "));
Elsewhere.start(); Elsewhere.stop();
console.warn = warn;
check("not on Windows: the description says it", Elsewhere.description, "cat follow mouse (real). Windows only for now: no cat on this system yet.");
check("and so does the log", said, ["[oneko] Windows only for now: no cat on this system yet"]);
done();

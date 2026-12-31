// Node test: CustomIdle where its native helper is listed but can't run (it throws), as Windows
// ARM64 answered before it listed no helpers (core/js.cpp n_native_helpers): the plugin still loads,
// with only the timeouts that work without the native side (0 and Discord's 10). Before, its
// timerFound() at load threw and the plugin failed to load ("plugins/customIdle/index.js:
// InternalError at js/cinder.js:385" on the Surface).
// Run: node runtime/test/customidle_unavailable_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let calls = 0;
bootCinder({
    nativeHelpers: plugin => plugin === "CustomIdle" ? '["timerFound"]' : "[]",
    nativeCall: (plugin, name) => {
        calls++;
        throw new Error(`${plugin}.${name}: native helpers are not available on Windows ARM64 yet`);
    },
});
let Plugin = null, error = null;
try {
    ({ default: Plugin } = await bundle("plugins/customIdle/index.ts"));
} catch (e) {
    error = String(e);
}
check("the plugin loads although its helper throws", error, null);
check("the helper was asked", calls, 1);
const idle = Plugin?.settings?.def?.idleTimeout;
check("only the timeouts that work without it", idle?.markers, [0, 10]);
check("no numeric entry for a missing timer", idle?.stickToMarkers, true);
check("and the text says so", /Other times don't work/.test(idle?.description ?? ""), true);
done();

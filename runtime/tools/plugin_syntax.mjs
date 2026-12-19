// The syntax esbuild lowers in a plugin's own code: esbuild's `supported` option, shared by
// tools/build_plugins.mjs (the plugins Cinder embeds) and test/harness.mjs (the plugin tests).
//
// async/await becomes generators driven by Promise.then. js/cinder.js ("owners") runs a .then
// callback as the plugin that added it, so with the lowering the code after an `await` in a plugin
// keeps running as that plugin: its timers are the plugin's and are cleared when it stops. A native
// await does not call .then, so its continuation would be no plugin's. Cinder's own js/ modules are
// embedded as they are and keep native async.
export const supported = { "async-await": false, "async-generator": false, "for-await": false };

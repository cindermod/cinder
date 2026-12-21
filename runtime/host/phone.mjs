// Runs what build.mjs makes: the steps every phone host takes, in the order they take them.
// The iOS host has the same in Swift (platform/ios/Framework/Engine.swift); tests use this one.
//   const phone = createPhone({ modules, boot, link })
//   phone.load(name)      a module's exports; it runs once
//   phone.C, phone.host   __cinder and __host
export function createPhone({ modules, boot, link }) {
    const nothing = () => undefined;
    globalThis.__link = {
        info: { platform: "test", arch: "none" }, system: [], send: nothing, log: nothing, ...link,
        native: { now: Date.now, log: nothing, wake: nothing, settingsGen: () => 0, pluginEnabled: () => false, settingSet: () => true, ...link.native },
    };
    const run = code => (0, eval)(code);
    const loaded = new Map();
    function load(name) {
        if (loaded.has(name)) return loaded.get(name).exports;
        if (!modules[name]) throw new Error(`Cinder has no module '${name}'`);
        const module = { exports: {} };
        loaded.set(name, module);   // before it runs: modules may import each other
        run(`${modules[name]}\n//# sourceURL=${name}.js`)(load, module.exports, module);
        return module.exports;
    }
    run(modules.host);
    run(modules.cinder);
    for (const name of boot) load(name);
    return { load, host: globalThis.__host, C: globalThis.__cinder };
}

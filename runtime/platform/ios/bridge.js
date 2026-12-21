// Private to one JSContext. The host exposes no file, network, clipboard or account API.
globalThis.__native = (() => {
    const values = new Map(), enabled = new Set();
    let revision = 0;
    return {
        now: Date.now,
        log() {}, wake() {}, optionState() {}, fluxWant() {}, fluxUnwant() {}, gatewayWant() {}, gatewayUnwant() {},
        settingsGen: () => revision,
        pluginEnabled: name => enabled.has(name),
        settingGet: (name, key) => values.get(name + "." + key),
        settingSet(name, key, value) { values.set(name + "." + key, value); ++revision; return true; },
        configure({ textReplace, timestamps, find, replace }) {
            enabled.clear();
            if (textReplace) enabled.add("TextReplace");
            if (timestamps) enabled.add("SendTimestamps");
            // This field is literal text. Never expand JS replacement patterns
            // such as $& or $' into copies of the user's draft.
            replace = replace.split("$").join("$$");
            this.settingSet("TextReplace", "stringRules", JSON.stringify(find ?
                [{ id:"shortcut", name:"Shortcut", find, replace, onlyIfIncludes:"" }] : []));
            this.settingSet("TextReplace", "regexRules", "[]");
            this.settingSet("SendTimestamps", "replaceMessageContents", "true");
            return [...enabled];
        }
    };
})();

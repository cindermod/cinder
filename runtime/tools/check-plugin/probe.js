// Plain script inside the checker VM. The caller creates both arguments in this realm,
// then loads cinder.js, calls attachProbe(), loads the boot modules and the plugin
// and finally calls runProbe().
"use strict";

globalThis.prepareProbe = function prepareProbe(info, nativeNames) {
    let now = 0, loggedError = false;
    const settings = new Map();
    const placeholders = new Set();
    const missing = "[webpack] not available on Phoenix: ";
    const noop = () => undefined;
    // What the plugin's errors say, for its author: the first few, as js/cinder.js gives them to plugin-dev.log.
    const said = [];
    const oneError = text => String(text).slice(0, 4000).replace(/\n\s*\n/g, "\n");
    const saying = () => said.splice(0).join("\n\n");
    globalThis.whatFailed = e => { try { return oneError(`${e.name}: ${e.message}\n${e.stack}`); } catch { return ""; } };
    const native = globalThis.__native = Object.create(null);
    // Desktop derives capabilities from function presence. On the small iOS profiles
    // leave absent functions to Cinder's stand-ins so calls generate real host notes.
    if (!info.features) {
        for (const key of nativeNames) native[key] = noop;
        // The desktop API exists on all three platforms but reports false on macOS.
        if (native.serverMenus) native.serverMenus = () => info.platform !== "macos";
    } else if (info.features.toast === "yes") native.toast = noop;
    Object.assign(native, {
        hostInfo: () => JSON.stringify(info),
        log(level, text) {
            if (level === "error") loggedError = true;
            // @webpack can resolve some finders. Report only the ones it actually stubs.
            if (level === "warn" && typeof text === "string" && text.startsWith(missing) && placeholders.size < 8)
                placeholders.add(text.slice(missing.length, missing.length + 120));
        },
        devLog(level, text) {
            if (level === "error" && said.length < 3) said.push(oneError(text));
            return true;
        },
        now: () => now, wake: noop,
        pluginEnabled: name => globalThis.__cinder.plugins.some(p => p.name === name),
        settingGet: (name, key) => settings.get(name)?.[key],
        settingSet(name, key, value) {
            if (!settings.has(name)) settings.set(name, Object.create(null));
            settings.get(name)[key] = value;
            return true;
        },
        pluginSettings(name) {
            if (!settings.has(name)) return undefined;
            const entries = Object.entries(settings.get(name)).map(([key, raw]) => [key, JSON.parse(raw)]);
            return JSON.stringify(Object.fromEntries(entries));
        },
        settingsGen: noop, optionState: noop, dataLoad: noop, dataSave: noop, dataKeepBad: noop,
        nativeHelpers: () => "[]", nativeCall: noop,
    });

    // Keep Cinder's request validation and the phone stand-in's feature notes.
    // Only a request reaching the offline native stub gets this exemption. Record
    // the actual rejection before handing the promise to plugin code, so a new
    // error (even with the same message) or an unrelated log still fails.
    let refusals = 0;
    const offline = new WeakSet();
    globalThis.attachProbe = function attachProbe() {
        const stub = native.fetch, request = globalThis.fetch, logError = console.error;
        native.fetch = (...args) => {
            stub(...args);
            refusals++;
            return false;
        };
        globalThis.fetch = (...args) => {
            const before = refusals;
            const pending = request(...args);
            if (refusals !== before) pending.catch(error => offline.add(error));
            return pending;
        };
        console.error = (...args) => {
            if (args.some(arg => offline.has(arg)) && !args.some(arg => arg instanceof Error && !offline.has(arg))) return;
            logError(...args);
        };
    };

    function validate(C, p) {
        const problems = C.fieldProblems(p).filter(x => x.code === "unknown-field");
        const known = new Set(C.host.features());
        if (p.requires !== undefined && !Array.isArray(p.requires)) {
            problems.push({ code: "invalid-requires", message: 'Use an array of feature names, e.g. requires: ["message.send"].' });
        } else for (const feature of (p.requires ?? []).flat()) {
            // Plugin-specific native hooks have an open namespace in cinder.js.
            if (typeof feature === "string" && (known.has(feature) || /^hook\.[\w-]+(?:\.[\w-]+)*$/.test(feature))) continue;
            const what = typeof feature === "string" ? JSON.stringify(feature.slice(0, 80)) : "a non-string value";
            problems.push({ code: "invalid-requires", message: "Unknown feature in requires: " + what +
                ". Use a name from docs/portable-plugin/features.md." });
        }
        for (const [key, def] of Object.entries(p.settings?.def ?? {})) {
            if (def?.type !== C.OptionType.SELECT) continue;
            const { options } = def;
            const valid = option => typeof option?.label === "string" && option.label.trim() &&
                (typeof option.value === "string" || typeof option.value === "boolean" || Number.isFinite(option.value)) &&
                (option.default === undefined || typeof option.default === "boolean");
            if (!Array.isArray(options) || !options.length || !Array.from(options).every(valid)) {
                problems.push({ code: "invalid-select", message: 'Select "' + key.slice(0, 80) +
                    '" needs a nonempty options array (not choices). Give each option a label and value, e.g. { label: "Note", value: "note" }.' });
            }
        }
        return problems;
    }

    // Let short timers and promise continuations run without a real event loop.
    // Leave anything still pending to the caller's independent deadline.
    async function settle(C, value) {
        if (!value || typeof value.then !== "function") return;
        let done = false;
        const finish = () => { done = true; };
        const pending = Promise.resolve(value);
        pending.then(finish, finish);
        const until = now + 5000;
        for (let i = 0; i < 64 && !done; i++) {
            await Promise.resolve();
            if (done) break;
            const next = C.tick();
            if (next >= 0 && now + next <= until) now += next;
        }
        await pending;
    }

    globalThis.runProbe = async function runProbe() {
        const C = globalThis.__cinder;
        let name = "";
        const error = (code, message) => ({ name, status: "error", reason: message, diagnostics: [{ code, message, said: saying() }] });
        if (C.plugins.length !== 1)
            return error("plugin-count", "Export exactly one plugin using definePlugin().");
        const p = C.plugins[0];
        if (typeof p.name !== "string" || !p.name.trim())
            return error("plugin-name", "Give the plugin a nonempty name.");
        name = p.name;
        const problems = validate(C, p);
        if (problems.length) return { name, status: "error", reason: problems[0].message, diagnostics: problems };

        // Cinder reports async start failures via its logger. Keep the return value
        // too, so we can wait for initialization before trying a send.
        let started;
        const start = p.start;
        if (typeof start === "function") p.start = function (...args) {
            return started = start.apply(this, args);
        };
        try {
            C.hostReady();   // as the desktop core, before it starts the plugins
            C.sync();
            try { await settle(C, started); }
            catch (e) { if (!offline.has(e)) throw e; }
            if (p.cinderFailed || loggedError || (!p.started && C.host.usable(p))) throw new Error();
        } catch {
            return error("start", "Check start() and the hooks it registers. Startup failed or logged an error.");
        } finally {
            if (typeof start === "function") p.start = start;
        }

        // The plugin's own callback, under its name and with a synthetic draft, as MessageEvents calls it. Without
        // MessageEvents' native wait, and without its private fields: those can move, and a check that then finds
        // nothing to call would pass everything.
        const hook = p.onBeforeMessageSend;
        if (p.started && C.host.has("message.send") && hook !== undefined && hook !== null) {
            if (typeof hook !== "function") return error("send", "onBeforeMessageSend has to be a function.");
            if (typeof C.runAs !== "function") return error("probe", "This checker can't call onBeforeMessageSend() on this version of Cinder, so it says nothing about it. Use the checker of the same checkout.");
            try {
                const message = { content: "Hello", tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
                const options = { location: "chat_input", flags: 0,
                    allowedMentions: { parse: ["users", "roles", "everyone"], repliedUser: true } };
                const props = { content: message.content, channel: { id: "1", type: 0 }, hasStickers: false,
                    hasAttachments: false, openWarningPopout: noop };
                await settle(C, C.runAs(p.name, hook, p, "1", message, options, props));
                if (loggedError) throw new Error();
            } catch {
                return error("send", "Check onBeforeMessageSend(). A simulated text send failed or logged an error.");
            }
        }

        const diagnostics = C.host.notes(p).map(message => ({ code: "feature", message }));
        if (p.started && Array.isArray(p.patches) && p.patches.length) diagnostics.push({ code: "webpack-patch", message:
            "Cinder ignores webpack source patches. Check that a supported hook provides the same behavior." });
        diagnostics.push(...C.fieldProblems({ ...p, patches: undefined }).filter(x => x.code === "vencord-field"));
        for (const finder of placeholders) diagnostics.push({ code: "webpack-placeholder", message:
            finder + " returned a placeholder. Use a supported Cinder store or hook." });
        if (refusals) diagnostics.unshift({ code: "offline-fetch", message:
            "This check has no network access. Verify fetch and the code that uses its response separately." });
        const absent = Array.isArray(p.requires) ? p.requires.filter(f => ![f].flat().some(x => typeof x !== "string" || C.host.has(x))).map(f => [f].flat().join(" or ")) : [];
        if (absent.length) diagnostics.unshift({ code: "required-feature", message:
            "Requires " + absent.join(", ") + ". Choose a profile with support for these features." });
        if (!p.started) return { name, status: "off", reason: diagnostics[0]?.message ?? "No available entry point.", diagnostics };
        if (diagnostics.length) return { name, status: "limited", reason: diagnostics[0].message, diagnostics };
        return { name, status: "starts", reason: "Started with default settings.", diagnostics };
    };
};

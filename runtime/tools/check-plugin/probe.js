// Plain script inside the checker VM. The caller creates both arguments in this realm,
// then loads cinder.js, the boot modules and the plugin before calling runProbe().
"use strict";

globalThis.prepareProbe = function prepareProbe(info, nativeNames) {
    let now = 0, loggedError = false;
    const settings = new Map();
    const noop = () => undefined;
    const native = globalThis.__native = Object.create(null);
    // Desktop derives capabilities from function presence. On the small iOS profiles
    // leave absent functions to Cinder's stand-ins so calls generate real host notes.
    if (!info.features) for (const key of nativeNames) native[key] = noop;
    else if (info.features.toast === "yes") native.toast = noop;
    Object.assign(native, {
        hostInfo: () => JSON.stringify(info),
        log(level) { if (level === "error") loggedError = true; },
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
        const error = (code, message) => ({ name, status: "error", reason: message, diagnostics: [{ code, message }] });
        if (C.plugins.length !== 1)
            return error("plugin-count", "Export exactly one plugin using definePlugin().");
        const p = C.plugins[0];
        if (typeof p.name !== "string" || !p.name.trim())
            return error("plugin-name", "Give the plugin a nonempty name.");
        name = p.name;

        // Cinder reports async start failures via its logger. Keep the return value
        // too, so we can wait for initialization before trying a send.
        let started;
        const start = p.start;
        if (typeof start === "function") p.start = function (...args) {
            return started = start.apply(this, args);
        };
        try {
            C.sync();
            await settle(C, started);
            if (p.cinderFailed || loggedError || (!p.started && C.host.usable(p))) throw new Error();
        } catch {
            return error("start", "Check start() and the hooks it registers. Startup failed or logged an error.");
        } finally {
            if (typeof start === "function") p.start = start;
        }

        // MessageEvents binds and registers this callback at start. Invoke it with
        // its real owner and a synthetic draft, bypassing native desktop waitIO.
        if (p.started && C.host.has("message.send") && p.__preSend) {
            try {
                const message = { content: "Hello", tts: false, validNonShortcutEmojis: [], invalidEmojis: [] };
                const options = { location: "chat_input", flags: 0,
                    allowedMentions: { parse: ["users", "roles", "everyone"], repliedUser: true } };
                const props = { content: message.content, channel: { id: "1", type: 0 }, hasStickers: false,
                    hasAttachments: false, openWarningPopout: noop };
                await settle(C, C.callOwned(p.__preSend, undefined, "1", message, options, props));
                if (loggedError) throw new Error();
            } catch {
                return error("send", "Check onBeforeMessageSend(). A simulated text send failed or logged an error.");
            }
        }

        const diagnostics = C.host.notes(p).map(message => ({ code: "feature", message }));
        const absent = Array.isArray(p.requires) ? p.requires.filter(f => typeof f === "string" && !C.host.has(f)) : [];
        if (absent.length) diagnostics.unshift({ code: "required-feature", message:
            "Requires " + absent.join(", ") + ". Choose a profile with support for these features." });
        if (!p.started) return { name, status: "off", reason: diagnostics[0]?.message ?? "No available entry point.", diagnostics };
        if (diagnostics.length) return { name, status: "limited", reason: diagnostics[0].message, diagnostics };
        return { name, status: "starts", reason: "Started with default settings.", diagnostics };
    };
};

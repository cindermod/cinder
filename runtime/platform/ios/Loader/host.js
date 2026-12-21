// Runs in Discord's own JavaScript engine, before its bundle. It is compiled to bytecode by
// bundle.mjs, because that engine can't read source. Two things happen here:
// - User Settings gets a Cinder section whose row opens Cinder's settings
// - messages the user types or edits go through Cinder's plugins first, unless that is switched off
// Modules are recognised by what they export, never by their number, which changes with every build.
// If Discord changes one of them, that part stays off and Discord runs as usual.
(function () {
    "use strict";
    const host = globalThis.__cinderHost;
    delete globalThis.__cinderHost;
    if (!host) return;

    const KEY = "CINDER";
    const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    // Discord's translation tables are proxies that have a function for every name you ask for, and
    // they load first. An object that also has this one is such a table, not what we look for.
    const own = (o, k) => hasOwn(o, k) && !hasOwn(o, "cinder: no module has this");
    // Reading a getter could load a module early, so only plain values count.
    const value = (o, k) => {
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && "value" in d ? d.value : undefined;
    };
    const replace = (o, k, v) => {
        Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
    };

    // Where Discord says a message comes from when the user didn't type its text: one that failed and
    // is sent again (it went through the plugins the first time), links, and things without text.
    const notTyped = new Set(["explicit_retry", "gif_reply", "sticker_reply", "voice_message", "poll_creation",
        "app_command", "activity_share", "gifting", "greet", "send_wave"]);
    // The first message to someone is sent twice by Discord: it makes the channel, then calls
    // sendMessage again with the same message. Each message object goes through the plugins once.
    const handled = new WeakSet();

    function rewrite(channelId, message, location) {
        try {
            if (!message || typeof message.content !== "string" || !message.content ||
                handled.has(message) || notTyped.has(location)) return message;
            const content = host.transform(message.content, typeof channelId === "string" ? channelId : "");
            const out = typeof content === "string" && content !== message.content
                ? Object.assign({}, message, { content }) : message;
            handled.add(out);
            return out;
        } catch (e) {
            count("bridge");
            return message;
        }
    }

    // Telling the loader something must never stop a message or a module of Discord's.
    const tell = (what, word) => { try { host[what](word); } catch (e) { /* carry on */ } };
    const count = word => tell("count", word);

    // SETTING_RENDERER_CONFIG: every setting by key. It is frozen, so it is copied.
    function addSetting(exports) {
        const config = value(exports, "SETTING_RENDERER_CONFIG");
        if (!config || own(config, KEY)) return false;
        replace(exports, "SETTING_RENDERER_CONFIG", Object.freeze(Object.assign({}, config, {
            [KEY]: {
                type: "pressable",
                parent: null,
                useTitle: () => "Cinder",
                IconComponent: config.ADVANCED && config.ADVANCED.IconComponent,
                withArrow: true,
                onPress: () => host.openSettings()
            }
        })));
        return true;
    }

    // createList builds every settings page. The overview is the one with both of these.
    function addSection(exports) {
        const createList = value(exports, "createList");
        if (typeof createList !== "function") return false;
        replace(exports, "createList", function (list) {
            const sections = list && list.sections;
            const has = key => sections.some(s => s && Array.isArray(s.settings) && s.settings.includes(key));
            if (ready.setting && Array.isArray(sections) && has("ACCOUNT") && has("LOGOUT") && !has(KEY))
                list = Object.assign({}, list, { sections: [{ label: "Cinder", settings: [KEY] }].concat(sections) });
            return createList.call(this, list);
        });
        return true;
    }

    // The counts tell a send that never came here from one the plugins left alone.
    function hookMessages(actions) {
        const { sendMessage, editMessage, _sendMessage } = actions;
        actions.sendMessage = function (channelId, message, wait, options, ...rest) {
            count("send");
            return sendMessage.call(this, channelId, rewrite(channelId, message, options && options.location), wait, options, ...rest);
        };
        actions.editMessage = function (channelId, messageId, message, ...rest) {
            count("edit");
            return editMessage.call(this, channelId, messageId, rewrite(channelId, message), ...rest);
        };
        actions._sendMessage = function (...args) {
            count("inner");
            return _sendMessage.apply(this, args);
        };
    }

    // Without transform the user has switched message changes off: only the settings are added.
    const messagesWanted = typeof host.transform === "function";
    const ready = { setting: false, section: false, messages: false, composer: !messagesWanted };
    const searching = () => !(ready.setting && ready.section && ready.composer);
    function done(part) {
        if (ready[part]) return;
        ready[part] = true;
        tell("ready", part);
    }

    // The message box must depend on a module we hooked. Until it does, whatever looks like the
    // message module is hooked as well: an object that only resembles it may load first.
    const hooked = [];
    let composerDeps;
    function checkComposer() {
        if (composerDeps && hooked.some(id => Array.prototype.includes.call(composerDeps, id))) done("composer");
    }

    function inspect(exports, id, deps) {
        if (!exports || typeof exports !== "object") return;
        if (!ready.setting && own(exports, "SETTING_RENDERER_CONFIG") && addSetting(exports)) done("setting");
        if (!ready.section && own(exports, "createList") && own(exports, "createPressable") && addSection(exports)) done("section");
        if (ready.composer) return;
        const actions = value(exports, "default");
        if (actions && typeof actions === "object" && own(actions, "sendMessage") &&
            ["sendMessage", "editMessage", "_sendMessage", "getSendMessageOptions"].every(k => typeof value(actions, k) === "function")) {
            hookMessages(actions);
            hooked.push(id);
            done("messages");
            checkComposer();
        }
        if (own(exports, "chatInputHandleSendText")) {
            composerDeps = deps;
            checkComposer();
        }
    }

    // Discord's start gets through far more modules than this. Reaching it says that the engine and
    // this script got along, whatever was found so far (see HookWatch.h).
    const RUNNING = 200;
    let ran = 0;

    function wrap(define) {
        return function (factory, id, dependencies) {
            return define.call(this, function (g, require, importDefault, importAll, module, exports, deps) {
                factory.call(this, g, require, importDefault, importAll, module, exports, deps);
                if (ran < RUNNING && ++ran === RUNNING) tell("ready", "running");
                if (searching()) try { inspect(module.exports, id, deps); } catch (e) { tell("failed", String(e && e.message)); }
            }, id, dependencies);
        };
    }

    // The bundle's module system assigns global.__d once; from then on it is a plain function again.
    Object.defineProperty(globalThis, "__d", {
        configurable: true,
        enumerable: true,
        get: () => undefined,
        set(define) { replace(globalThis, "__d", typeof define === "function" ? wrap(define) : define); }
    });
})();

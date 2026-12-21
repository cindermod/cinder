// Runs in Discord's own JavaScript engine, before its bundle. It is compiled to bytecode by
// bundle.mjs, because that engine can't read source. Two things happen here:
// - User Settings gets a Cinder section whose row opens Cinder's settings
// - messages the user sends or edits go through Cinder's plugins first
// Modules are recognised by what they export, never by their number, which changes with every build.
// If Discord changes one of them, that part stays off and Discord runs as usual.
(function () {
    "use strict";
    const host = globalThis.__cinderHost;
    delete globalThis.__cinderHost;
    if (!host) return;

    const KEY = "CINDER";
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    // Reading a getter could load a module early, so only plain values count.
    const value = (o, k) => {
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && "value" in d ? d.value : undefined;
    };
    const replace = (o, k, v) => {
        Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
    };

    function rewrite(channelId, message) {
        if (!message || typeof message.content !== "string" || !message.content) return message;
        const content = host.transform(message.content, typeof channelId === "string" ? channelId : "");
        return typeof content === "string" && content !== message.content
            ? Object.assign({}, message, { content }) : message;
    }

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
        actions.sendMessage = function (channelId, message, ...rest) {
            host.count("send");
            return sendMessage.call(this, channelId, rewrite(channelId, message), ...rest);
        };
        actions.editMessage = function (channelId, messageId, message, ...rest) {
            host.count("edit");
            return editMessage.call(this, channelId, messageId, rewrite(channelId, message), ...rest);
        };
        actions._sendMessage = function (...args) {
            host.count("inner");
            return _sendMessage.apply(this, args);
        };
        return true;
    }

    const ready = { setting: false, section: false, messages: false };
    let waiting = 3;
    function done(part) {
        ready[part] = true;
        waiting--;
        host.ready(part);
    }

    function inspect(exports) {
        if (!exports || typeof exports !== "object") return;
        if (!ready.setting && own(exports, "SETTING_RENDERER_CONFIG") && addSetting(exports)) done("setting");
        if (!ready.section && own(exports, "createList") && own(exports, "createPressable") && addSection(exports)) done("section");
        if (!ready.messages) {
            const actions = value(exports, "default");
            if (actions && typeof actions === "object" && typeof value(actions, "sendMessage") === "function" &&
                typeof value(actions, "editMessage") === "function" && typeof value(actions, "_sendMessage") === "function" &&
                hookMessages(actions)) done("messages");
        }
    }

    function wrap(define) {
        return function (factory, id, dependencies) {
            return define.call(this, function (g, require, importDefault, importAll, module, exports, deps) {
                factory.call(this, g, require, importDefault, importAll, module, exports, deps);
                if (waiting) try { inspect(module.exports); } catch (e) { host.failed(String(e && e.message)); }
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

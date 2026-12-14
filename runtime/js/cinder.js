// Cinder's JavaScript core. Runs once as a plain script before any plugin; everything plugins
// use comes from the Vencord-style modules under js/@... (import definePlugin from "@utils/types").
// The native side (core/js.cpp) provides globalThis.__native and calls the __cinder.* entry points.
"use strict";

(() => {
    const N = globalThis.__native;
    const plugins = [];          // definePlugin() results, in load order
    const byName = new Map();

    // ---- console / logging -------------------------------------------------------------------
    const fmt = a => typeof a === "string" ? a
        : a instanceof Error ? `${a.name}: ${a.message}\n${a.stack ?? ""}`
        : (() => { try { return JSON.stringify(a); } catch { return String(a); } })();
    const log = level => (...args) => N.log(level, args.map(fmt).join(" "));
    globalThis.console = { log: log("log"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") };

    function report(where, e) {
        console.error(`${where}:`, e);
    }

    // ---- timers (driven by the JS thread's loop via __cinder.tick) --------------------------------
    let timerSeq = 0;
    const timers = new Map();
    globalThis.setTimeout = (fn, ms = 0, ...args) => {
        const id = ++timerSeq;
        timers.set(id, { at: N.now() + Math.max(0, +ms || 0), fn, args, every: 0 });
        N.wake();
        return id;
    };
    globalThis.setInterval = (fn, ms = 0, ...args) => {
        const id = ++timerSeq, every = Math.max(1, +ms || 0);
        timers.set(id, { at: N.now() + every, fn, args, every });
        N.wake();
        return id;
    };
    globalThis.clearTimeout = globalThis.clearInterval = id => { timers.delete(id); };
    globalThis.queueMicrotask = fn => { Promise.resolve().then(fn); };

    // ---- settings ----------------------------------------------------------------------------------
    // Vencord's OptionType numbering, so ported plugins can keep their literals.
    const OptionType = Object.freeze({ STRING: 0, NUMBER: 1, BIGINT: 2, BOOLEAN: 3, SELECT: 4, SLIDER: 5, COMPONENT: 6, CUSTOM: 7 });

    function defaultOf(def) {
        if ("default" in def) return def.default;
        if (def.type === OptionType.SELECT) return def.options?.find(o => o.default)?.value;
        if (def.type === OptionType.SLIDER) return def.markers?.[0];
        return undefined;
    }

    function definePluginSettings(def, checks) {
        const s = {
            def, checks, pluginName: undefined,
            // settings.store.key reads/writes plugins.<name>.key in settings.json
            store: new Proxy({}, {
                get: (_, key) => {
                    if (typeof key !== "string") return undefined;
                    const raw = s.pluginName && N.settingGet(s.pluginName, key);
                    if (raw !== undefined && raw !== null && raw !== "null") return JSON.parse(raw);
                    return def[key] ? defaultOf(def[key]) : undefined;
                },
                set: (_, key, value) => {
                    if (!s.pluginName) return false;
                    N.settingSet(s.pluginName, key, JSON.stringify(value ?? null));
                    try { def[key]?.onChange?.(value); } catch (e) { report(`${s.pluginName} setting ${key} onChange`, e); }
                    return true;
                },
                has: (_, key) => key in def,
                ownKeys: () => Object.keys(def),
                getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
            }),
            get plain() { return Object.fromEntries(Object.keys(def).map(k => [k, s.store[k]])); },
            use() { return s.store; },   // React hook in Vencord; here just the store
            withPrivateSettings() { return s; },
        };
        return s;
    }

    // ---- plugins -----------------------------------------------------------------------------------
    function definePlugin(p) {
        if (!p || typeof p.name !== "string") throw new Error("definePlugin: name required");
        if (byName.has(p.name)) throw new Error(`definePlugin: duplicate plugin ${p.name}`);
        if (p.settings) p.settings.pluginName = p.name;
        else if (p.options) { p.settings = definePluginSettings(p.options); p.settings.pluginName = p.name; }
        p.started = false;
        plugins.push(p);
        byName.set(p.name, p);
        return p;
    }

    const isEnabled = p => p.required || N.pluginEnabled(p.name, !!p.enabledByDefault);

    function startPlugin(p) {
        if (p.started) return;
        globalThis.__cinder.currentPlugin = p.name;
        try { p.start?.(); } catch (e) { report(`${p.name} start`, e); }
        globalThis.__cinder.currentPlugin = undefined;
        p.started = true;
        console.info(`plugin ${p.name} started`);
    }
    function stopPlugin(p) {
        if (!p.started) return;
        p.started = false;
        try { p.stop?.(); } catch (e) { report(`${p.name} stop`, e); }
        console.info(`plugin ${p.name} stopped`);
    }

    // ---- flux (gateway dispatches, shaped like Discord's Flux actions) --------------------------
    const camel = d => {
        if (!d || typeof d !== "object" || Array.isArray(d)) return d;
        const o = {};
        for (const k in d) o[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = d[k];
        return o;
    };
    function fluxAction(type, d) {
        switch (type) {
            case "MESSAGE_CREATE":
                return { type, channelId: d.channel_id, guildId: d.guild_id, message: d, optimistic: false, isPushNotification: false };
            case "MESSAGE_UPDATE":
                return { type, guildId: d.guild_id, message: d };
            case "MESSAGE_DELETE":
                return { type, id: d.id, channelId: d.channel_id, guildId: d.guild_id };
            case "MESSAGE_DELETE_BULK":
                return { type, ids: d.ids, channelId: d.channel_id, guildId: d.guild_id };
            case "TYPING_START":
                return { type, channelId: d.channel_id, guildId: d.guild_id, userId: d.user_id };
            case "PRESENCE_UPDATE":
                return { type, updates: [{ ...camel(d), user: d.user, guildId: d.guild_id }] };
            default:
                return { type, ...camel(d) };
        }
    }
    const fluxListeners = new Map();   // FluxDispatcher.subscribe(type, fn)

    // ---- context menus ----------------------------------------------------------------------------
    const MENU_ITEM = Symbol("MenuItem");
    const el = (kind, props) => ({ $$typeof: MENU_ITEM, type: kind, props: props ?? {} });
    const Menu = {
        MenuItem: p => el("MenuItem", p),
        MenuCheckboxItem: p => el("MenuCheckboxItem", p),
        MenuRadioItem: p => el("MenuRadioItem", p),
        MenuControlItem: p => el("MenuControlItem", p),
        MenuGroup: p => el("MenuGroup", p),
        MenuSeparator: p => el("MenuSeparator", p),
    };
    // JSX factory (esbuild --jsx-factory=Cinder.h): components are plain functions of props.
    function h(type, props, ...children) {
        props = { ...(props ?? {}) };
        if (children.length) props.children = children.length === 1 ? children[0] : children;
        return typeof type === "function" ? type(props) : el(String(type), props);
    }
    const Fragment = p => p?.children ?? null;

    const menuPatches = new Map();   // navId -> Set<{plugin, fn}>
    function addContextMenuPatch(navId, fn, plugin) {
        for (const id of [].concat(navId)) {
            if (!menuPatches.has(id)) menuPatches.set(id, new Set());
            menuPatches.get(id).add({ plugin, fn });
        }
    }
    function removeContextMenuPatch(navId, fn) {
        for (const id of [].concat(navId)) for (const e of menuPatches.get(id) ?? []) if (e.fn === fn) menuPatches.get(id).delete(e);
    }

    // Phoenix's stock message menu, grouped like Discord's (ids as in core/context_menu.h).
    const STOCK_MESSAGE_GROUPS = [
        ["add-reaction", "reactions"],
        ["reply", "forward", "thread", "edit", "pin", "publish", "bookmark", "reminder", "apps", "resend", "mark-unread"],
        ["copy-text", "copy-link", "share-link", "tts"],
        ["end-poll-early", "view-interaction-info", "remove-emoji-reactions", "remove-reactions", "delete", "report"],
        ["copy-id"],
    ];
    const actions = new Map();   // "<plugin>\0<id>" -> action of the last built menu

    function collect(children, stock, out) {
        for (const c of [].concat(children ?? [])) {
            if (c == null || c === false) continue;
            if (Array.isArray(c)) { collect(c, stock, out); continue; }
            const p = c.props ?? {};
            if (c.$stock) { stock.add(p.id); continue; }
            if (c.type === "MenuGroup" || (p.children && c.type !== "MenuItem")) { collect(p.children, stock, out); continue; }
            if (c.type === "MenuSeparator" || !p.id) continue;
            if (p.children) {   // submenus are flattened into their items
                collect(p.children, stock, out);
                if (!p.action) continue;
            }
            out.push(p);
        }
    }

    // One plugin's patches for the message menu of `message`; returns { hide, add } for the native side.
    function messageMenu(pluginName, messageJson) {
        const message = JSON.parse(messageJson);
        const p = byName.get(pluginName);
        if (!p?.started) return null;
        const entries = [...(menuPatches.get("message") ?? [])].filter(e => e.plugin === pluginName);
        if (p.contextMenus?.message) entries.push({ plugin: pluginName, fn: p.contextMenus.message });
        if (!entries.length) return null;
        const children = STOCK_MESSAGE_GROUPS.map(g => el("MenuGroup", { children: g.map(id => ({ ...el("MenuItem", { id }), $stock: true })) }));
        const props = { message, channel: { id: message.channel_id, guild_id: message.guild_id }, navId: "message" };
        for (const e of entries) {
            try { e.fn(children, props); } catch (err) { report(`${pluginName} context menu`, err); }
        }
        const stock = new Set(), added = [];
        collect(children, stock, added);
        const hide = STOCK_MESSAGE_GROUPS.flat().filter(id => !stock.has(id));
        const add = added.map(it => {
            actions.set(`${pluginName}\0${it.id}`, it.action);
            const icon = typeof it.icon === "string" ? it.icon : (it.icon?.cinderIcon ?? "");
            return { id: String(it.id).slice(0, 23), label: String(it.label ?? it.id), icon, danger: it.color === "danger" };
        });
        return JSON.stringify({ hide, add });
    }

    function menuAction(pluginName, id) {
        const fn = actions.get(`${pluginName}\0${id}`);
        try { fn?.(); } catch (e) { report(`${pluginName} menu action ${id}`, e); }
    }

    // ---- entry points used by core/js.cpp ------------------------------------------------------
    globalThis.__cinder = {
        plugins, OptionType, definePlugin, definePluginSettings, Menu, h, Fragment,
        addContextMenuPatch, removeContextMenuPatch, fluxListeners, report, isEnabled,

        // Metadata for the native plugin registry and settings page.
        describe() {
            return JSON.stringify(plugins.map(p => ({
                name: p.name,
                description: p.description ?? "",
                authors: (p.authors ?? []).map(a => typeof a === "string" ? a : a?.name ?? "?"),
                enabledByDefault: !!(p.enabledByDefault || p.required),
                required: !!p.required,
                hidden: !!p.hidden,
                menus: Object.keys(p.contextMenus ?? {}),
                flux: Object.keys(p.flux ?? {}),
                options: Object.entries(p.settings?.def ?? {})
                    .filter(([, d]) => !d.hidden || typeof d.hidden === "function")
                    .map(([key, d]) => ({
                        key, type: d.type, description: d.description ?? "", default: defaultOf(d) ?? null,
                        choices: d.type === OptionType.SELECT ? (d.options ?? []).map(o => ({ label: String(o.label), value: o.value })) : undefined,
                    })),
            })));
        },

        // Starts/stops plugins to match their enabled settings.
        sync() {
            for (const p of plugins) (isEnabled(p) ? startPlugin : stopPlugin)(p);
        },

        flux(type, frameText) {
            const handlers = [];
            for (const p of plugins) if (p.started && p.flux?.[type]) handlers.push([p, p.flux[type]]);
            const subs = fluxListeners.get(type);
            if (!handlers.length && !subs?.size) return;
            let d;
            try { d = JSON.parse(frameText).d; } catch (e) { return report(`flux ${type}: bad frame`, e); }
            const action = fluxAction(type, d);
            for (const [p, fn] of handlers) {
                try {
                    const r = fn.call(p, action);
                    if (r && typeof r.catch === "function") r.catch(e => report(`${p.name} flux ${type}`, e));
                } catch (e) { report(`${p.name} flux ${type}`, e); }
            }
            for (const fn of subs ?? []) { try { fn(action); } catch (e) { report(`flux listener ${type}`, e); } }
        },

        messageMenu, menuAction,

        // Runs due timers; returns ms until the next one (-1: none).
        tick() {
            const now = N.now();
            let next = -1;
            for (const [id, t] of [...timers]) {
                if (!timers.has(id)) continue;
                if (t.at <= now) {
                    if (t.every) t.at = now + t.every; else timers.delete(id);
                    try { t.fn(...t.args); } catch (e) { report("timer", e); }
                }
            }
            for (const t of timers.values()) { const w = Math.max(0, t.at - N.now()); if (next < 0 || w < next) next = w; }
            return next;
        },
    };
})();

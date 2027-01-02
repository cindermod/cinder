// Cinder's JavaScript core. Runs once as a plain script before any plugin; everything plugins
// use comes from the Vencord-style modules under js/@... (import definePlugin from "@utils/types").
// The native side (core/js.cpp) provides globalThis.__native and calls the __cinder.* entry points.
"use strict";

(() => {
    const N = globalThis.__native;
    const plugins = [];          // definePlugin() results, in load order
    let colorPlugins = [];       // those with a userColor: asked for every name Discord paints
    const byName = new Map();

    // ---- console / logging -------------------------------------------------------------------
    // People share the log when they ask for help. The text of an error can have anything in it: the address that was
    // asked, with what somebody typed, or a piece of the answer. So an error is logged as its kind, a status number and
    // where in the code it was, never with its text. What the JavaScript engine itself says is always the same few
    // sentences, so those are logged, in the words of this list and without the name in them: the place in the code
    // leads to that. After the first text of a warning or an error comes what went wrong: a text or an object there may
    // be a thrown text or an answer, so it is only named.
    // Modules of Vencord's that Cinder doesn't have, for whoever brings a plugin over.
    const VENCORD_ONLY = new Set(Object.entries({
        "@api": "NicknameIcons Styles Themes UserSettings index",
        "@components": "BaseText CheckedTextInput DonateButton ExpandableHeader Icons index",
        "@utils": "ChangeList Queue css dependencies guards index intlHash lazy lazyReact localStorage margins mergeDefaults native onlyOnce patches settingsSync text updater",
        "@webpack": "index patcher types",
        "@vencord": "types",
    }).flatMap(([folder, names]) => names.split(" ").map(n => n === "index" ? folder : `${folder}/${n}`)));
    const REASONS = [
        [/^cannot read propert.* of (undefined|null)$|^cannot read properties of (undefined|null)/i, m => `cannot read property of ${m[1] ?? m[2]}`],
        [/^cannot set propert.* of (undefined|null)$|^cannot set properties of (undefined|null)/i, m => `cannot set property of ${m[1] ?? m[2]}`],
        // What core/js.cpp says about an import. One of Vencord's modules is named; anything else could be a path.
        [/^Cinder has no module '(?:js\/)?([^']*?)(?:\.js)?'$/, m => VENCORD_ONLY.has(m[1]) ? `Cinder has no module ${m[1]}` : "it imports a module that Cinder doesn't have"],
        [/^Cinder has no module /, () => "it imports a module that Cinder doesn't have"],
        [/^cannot read module /, () => "a file that it imports can't be read"],
        ...Object.entries({
            "not a function": /\bnot a function$/, "is not defined": /\bis not defined$/, "is not iterable": /\bnot iterable\b/, "not an object": /\bnot an object$/,
            "not a constructor": /\bnot a constructor$/, "is read-only": /\bread[- ]only\b|^assignment to constant/i, "used before it was made": /\bnot initialized$|before initialization$/,
            "too much recursion": /^stack overflow$|^maximum call stack/i, "out of memory": /^out of memory$/, "interrupted": /^interrupted$/, "invalid array length": /^invalid array (length|index)/i,
            "refers to itself": /^circular reference$|^converting circular/i, "invalid date": /^invalid time value$|^date value is nan$/i, "invalid regular expression": /^invalid regular expression|\bregexp?\b/i,
        }).map(([words, how]) => [how, () => words]),
    ];
    const reasonOf = (name, text) => {
        for (const [how, words] of REASONS) { const m = how.exec(text); if (m) return words(m); }
        // What can't be parsed is data: the code itself was compiled long before.
        return name === "SyntaxError" ? "invalid JSON" : undefined;
    };
    // Cinder's own words to the author of a plugin, with nothing in them but what that plugin's code says.
    // The log has these words, not what the error says later.
    const ours = new WeakMap();
    const mistake = text => { const e = new Error(text); ours.set(e, text); return e; };
    // What anybody hands over can fail when it is read. Writing a line into the log must never break anything.
    const read = (o, k) => { try { return o[k]; } catch { return undefined; } };
    const isError = v => { try { return v instanceof Error; } catch { return false; } };
    // The files of ours that a place in the code can be in. An error's text can have a line that looks like a place, so
    // only these count: Cinder's modules (test/private_logs_test.mjs compares them with js/), and the files that plugins
    // are defined in, added when they are.
    const FILES = new Map(Object.entries({
        "": "@webpack cinder",
        "@api": "Assets Badges ChatButtons Commands ContextMenu DataStore Gateway HeaderBar Http LoadingQuotes MemberListDecorators MessageAccessories MessageDecorations MessageEvents MessagePopover MessageUpdater Notices Notifications PluginManager ServerList Settings Upload",
        "@components": "Button Card CodeBlock ConfirmModal Divider ErrorBoundary ErrorCard Flex FormSwitch Grid Heading Link Paragraph PhoenixIcon Span Switch Text TooltipContainer UserLook margins",
        "@utils": "Logger clipboard constants discord misc modal react types",
        "@vencord/discord-types": "enums",
        "@webpack": "common",
        "cinder": "accounts activities canvas collate credits electron fallbackNames fileTypes graphemes host iconUtils keys lookups markdown native offNotice rest safeMode stores timers ui url userLook userplugins vencordImport welcome",
    }).flatMap(([folder, names]) => names.split(" ").map(n => `${folder && `${folder}/`}${n}.js`)).flatMap(f => [[`js/${f}`, `js/${f}`], [f, `js/${f}`]]));
    const placesOf = stack => (typeof stack === "string" ? stack : "").split("\n").map(l => /^\s*at (?:[^\n]*\()?([^()\n]+?):(\d{1,6})(?::(\d{1,6}))?\)?$/.exec(l)).filter(Boolean);
    // The plugin that is being defined: its file is the first one on the way that isn't one of Cinder's modules.
    const MODULES = new Set(FILES.keys());
    function learnFile() {
        const file = placesOf(read(new Error(), "stack")).map(m => m[1]).find(f => !MODULES.has(f) && f !== "<anonymous>");
        if (file && !FILES.has(file) && FILES.size < 2000) FILES.set(file, file.startsWith("plugins/") || file.startsWith("plugin:") ? file : file.split(/[\\/]/).pop());
    }
    const KINDS = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError", "InternalError", "EvalError", "URIError", "AggregateError", "AbortError"]);
    // The names of a user plugin's files (core/user_modules.h): numbers, whoever says them.
    const USER_FILE = /^(?:user plugin \d{1,5} of \d{1,5}|a user plugin)(?:, file \d{1,5})?$/;
    // loading: a file was being read, so what can't be parsed is code.
    const errorWords = (e, loading) => {
        const name = read(e, "name"), text = read(e, "message"), status = read(e, "status"), code = read(e, "code") ?? read(read(e, "body") ?? {}, "code");
        const reason = ours.get(e) ?? (loading && name === "SyntaxError" ? "not JavaScript, or an import of something that isn't there" : typeof text === "string" && KINDS.has(name) ? reasonOf(name, text) : undefined);
        const where = placesOf(read(e, "stack")).filter(m => FILES.has(m[1]) || USER_FILE.test(m[1])).map(m => `    at ${FILES.get(m[1]) ?? m[1]}:${m[2]}`);
        return [KINDS.has(name) ? name : "Error", ...reason ? [reason] : [], ...Number.isInteger(status) ? [`status ${status}`] : [], ...Number.isInteger(code) ? [`code ${code}`] : []].join(", ")
            + (where.length ? `\n${where.join("\n")}` : "");
    };
    const json = a => { try { return JSON.stringify(a) ?? String(a); } catch { return "(can't be read)"; } };
    const answerWords = status => Number.isInteger(status) ? `(an answer, status ${status})` : "(an object)";
    const fmt = (a, named) => isError(a) ? errorWords(a)
        : typeof a === "string" ? (named && a ? "(a text)" : a)
        : named && typeof a === "symbol" ? "(a text)"
        : named && a && (typeof a === "object" || typeof a === "function") ? answerWords(read(a, "status"))
        : json(a);
    // The last look, also for a plugin of the user's own: no ids, and of an address only the site. After that everything
    // goes until white space, or a character that no address has. A bracket and an apostrophe can be in one.
    const clean = s => s.replace(/(?<!\d)(?<!\d\.)\d{16,}/g, ":id").replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s\/?#"<>`]*@)?([\w.-]*(?::\d+)?)[^\s"<>`]*/gi, "$1$2");
    const log = level => (...args) => {
        let line;
        try { line = clean(args.map((a, i) => fmt(a, i > 0 && (level === "warn" || level === "error"))).join(" ")); } catch { line = "(a line that can't be read)"; }
        N.log(level, line);
    };
    globalThis.console = { log: log("log"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") };

    // by: the plugin whose code it came from, where the caller knows it (what a promise was rejected with).
    function report(where, e, by) {
        console.error(`${where}:`, e);
        wentWrong(by ?? throwerOf(e), e);
    }
    // One of the user's plugins that has WRONGS errors or timeouts within a minute is switched off (core/user_plugins.h, cut()).
    const WRONGS = 5, WRONG_TIME = 60000;
    const wrongs = new Map();       // a plugin -> when it went wrong
    const throwers = new WeakMap();   // an error -> the plugin whose code threw it (runAs)
    let thrown = null;              // the last one: also for what is no object
    let dataTurn = 0;
    const dataWaits = new Map();     // files of plugins that are being written: id -> what is called then
    const throwerOf = e => e !== null && typeof e === "object" ? throwers.get(e) : thrown?.e === e ? thrown.by : undefined;
    function wentWrong(name, e) {
        if (!name || !fromUser.has(name) || !byName.get(name)?.started) return;
        const now = N.now(), times = (wrongs.get(name) ?? []).filter(t => now - t < WRONG_TIME);
        times.push(now);
        wrongs.set(name, times);
        if (times.length < WRONGS) return;
        wrongs.delete(name);
        let text = "";
        try { text = String(e?.message ?? e); } catch { }
        if (N.userPluginCut?.(name, text) && realFn("toast")) N.toast(`${shownName(name)} was switched off: too many errors. Its page in Cinder's settings says more.`, "failure");
    }

    // ---- the host: what it is and what it can do -----------------------
    // Each feature with its __native functions and what it does (runtime/host/contract.json: its
    // "functions", and its "what" up to the first full stop), for the lines on a plugin's settings
    // page ("Not available on this platform: keyboard shortcuts"). test/host_test.mjs checks this
    // list against core/js.cpp, and against contract.json where that file is.
    const FEATURES = Object.fromEntries([
        ["core", "log now wake settingGet settingSet pluginSettings pluginEnabled settingsGen optionState dataLoad dataSave dataKeepBad nativeHelpers nativeCall", "Log, clock, timers, settings, plugin data, the list of plugins"],
        ["settings.backup", "settingsBackup settingsFlush settingsImport", "A copy of the settings in a file, before an import changes them, whether they were saved after it, and a whole backup taken back"],
        ["wait", "runJobs waitIO", "Hold a request until a plugin’s async code has an answer"],
        ["settings.open", "", "A way into Cinder’s settings from Discord’s own"],
        ["settings.pages", "", "A list of the plugins and a page for each, made from describe()"],
        ["settings.component", "uiSet pointerInside largeText", "A plugin’s own component on its settings page: an element tree in the slot setting:<plugin>:<key>"],
        ["fetch", "fetch", "The plugin’s own web requests"],
        ["gateway.events", "fluxWant fluxUnwant", "Copies of what the gateway sends, for flux handlers and for all of Cinder’s stores"],
        ["gateway.rewrite", "gatewayWant gatewayUnwant", "Change or drop a gateway event before Discord handles it"],
        ["gateway.send", "", "Change what Discord sends to the gateway (presence, voice state)"],
        ["gateway.inject", "inject", "Hand Discord an event as if the gateway had sent it: update a message, show a local bot message"],
        ["rest", "rest", "Requests to Discord’s API through Discord’s own client, so with its session, rate limits and headers"],
        ["http.request", "", "Change the body of an API request"],
        ["http.response", "", "Change the answer to an API request before Discord sees it"],
        ["http.block", "", "Don’t send an API request"],
        ["http.url", "", "Change the address and query of an API GET request"],
        ["message.send", "", "Run the send and edit listeners on a message the user typed, once"],
        ["message.cancel", "composerAtEnter", "Stop a message the user sent before it goes out, the message box kept as it was"],
        ["clipboard", "copy", "Copy text"],
        ["links", "openUrl", "Open a web link"],
        ["navigate", "navigate", "Go to a channel, a message or a profile"],
        ["links.hook", "", "See, change or stop a link Discord is about to open"],
        ["toast", "toast", "A short message on screen"],
        ["notice", "noticeShow noticeClear", "The bar across the top, with a button"],
        ["notify", "notify appFocused notifLogAdd notifLogGet", "A system notification while the app is open, and the notification log"],
        ["menu.message", "", "Entries in the menu of a message"],
        ["menu.user", "", "Entries in the menu of a user"],
        ["menu.channel", "", "Entries in the menu of a channel, thread or group"],
        ["menu.guild", "serverMenus", "Entries in the menu of a server"],
        ["menu.role", "", "Entries in the menu of a role (Vencord’s dev-context)"],
        ["menu.expression", "", "Entries in the menu of an emoji or sticker"],
        ["profile.open", "", "Open Discord’s own profile of somebody in a server from a menu entry"],
        ["menu.element", "contextMenuOpen", "A menu that a plugin’s own element opens"],
        ["modal", "modalOpen modalClose", "A plugin’s own window: an element tree, text fields, pictures"],
        ["commands", "", "Run plugin slash commands when you submit them"],
        ["composer.text", "draftText appendDraftText replaceDraftText", "Read, add to and replace the text in the message box"],
        ["composer.refuse", "", "Keep a typed message from being sent"],
        ["composer.stickerToDraft", "", "Put a sticker picked in the sticker picker into the message box instead of sending it"],
        ["slot.chatbar", "", "Buttons next to the message box"],
        ["slot.channelToolbar", "", "Buttons at the top of a channel"],
        ["slot.message", "messageTopSlot drawnMessages", "Elements under a message, or above its text"],
        ["slot.messagePopover", "messagePopoverWant", "Buttons in the bar over a message under the mouse"],
        ["slot.serverList", "", "Elements in the server list"],
        ["slot.memberList", "", "Elements above the member list"],
        ["slot.account", "", "Elements above the account panel"],
        ["slot.settingsFooter", "", "Text under Discord’s settings list"],
        ["message.click", "messageClicksOn", "A click on a message with its keys and count, and the reply and edit it can start"],
        ["channel.click", "", "A click on a channel in a server’s channel list, which a plugin can take over"],
        ["text.messageHeader", "", "Text and icons after the time of a message"],
        ["text.authorName", "", "The author’s name on a message"],
        ["text.replyName", "", "The name in the line above a reply, of the message it answers"],
        ["text.memberRow", "", "Text after a name in the member list, and the owner’s crown"],
        ["text.dmRow", "", "Text after a name in the list of private chats"],
        ["text.channelRow", "channelListRows", "The name of a channel in a server’s list"],
        ["text.typing", "", "The text of the typing indicator"],
        ["color.user", "", "The colour of a name where Discord doesn’t use the role colour"],
        ["color.voice", "", "The colour of names in a voice channel’s list"],
        ["message.authorColor", "", "The colour of the author’s name on a message"],
        ["color.memberRow", "", "The colour of a name in the member list"],
        ["redraw", "requestRedraw decorationsChanged channelNamesChanged", "Draw again after something a plugin shows has changed"],
        ["spoilers.reveal", "revealSpoilers", "Show the spoilers in a message’s text as opened"],
        ["image.inline", "iconMarker imageMarker imageReady", "A small icon or picture inside a line of text"],
        ["image.paint", "", "Pictures in what Cinder shows: avatars, icons and previews"],
        ["image.decode", "decodeImage", "The pixels of a picture, to draw on a canvas"],
        ["files.pick", "openFile", "Let the user choose a file"],
        ["speech", "", "Speak a text aloud"],
        ["theme", "themeTokens themePluginColors themeColor", "Read and change the client’s colours"],
        ["assets", "assetOverrides assetOverridesPlatform", "Replace pictures of Discord’s own"],
        ["loading.quotes", "loadingQuotes loadingQuotesPlatform", "The sentences on the loading screen"],
        ["keys", "keyPressedWithin keyWant dropKeyCommands", "Keyboard shortcuts"],
        ["voice.elapsed", "", "How long this account has been in its call, for the native timer"],
        ["choices", "", "What Discord decides differently while a plugin is on: values from a fixed list, not code"],
        ["native.lists", "", "Lists that C++ plugins ask the runtime for while Discord draws"],
        ["updater", "updateInfo updateRequest updateSetMode updateQuit discordRequest discordQuit", "Cinder’s own updates through its launcher"],
    ].map(([id, fns, what]) => [id, { functions: fns ? fns.split(" ") : [], what }]));
    const STATES = new Set(["yes", "starting", "no", "missing"]);
    const PLATFORMS = new Set(["windows", "macos", "linux", "ios", "android"]);
    // The words before the feature on a settings page and in the log, per state.
    const stateWords = state => state !== "no" ? "Doesn't work with this version of Discord" : hostPlatform() === "linux" ? "Not available on Linux yet" : "Not available on this platform";
    // A hook of a plugin's own ("hook.PinDMs") is a feature without functions.
    const featureWords = f => {
        if (f.startsWith("hook.")) return `its own change inside Discord (${shownName(f.slice(5))})`;
        const w = FEATURES[f]?.what ?? shownName(f);   // (what a user's plugin wrote in requires)
        return w[0].toLowerCase() + w.slice(1);
    };

    // The functions the host really has. Missing ones get a stand-in below, so this is read once,
    // before them (and again on hostChanged, ignoring the stand-ins).
    const standIns = new WeakSet();
    const realFn = name => typeof N[name] === "function" && !standIns.has(N[name]);
    // A host's toast has three kinds: 0 message, 1 success, 2 failure (core/toast.h). Vencord names more of them, in
    // Toasts.Type and as variants: a word becomes its number here and nowhere else, and one without an icon a message.
    const TOAST_KINDS = new Map([["success", 1], ["failure", 2], ["critical", 2], ["error", 2]]);
    if (realFn("toast")) {
        const show = N.toast;
        N.toast = (text, kind) => show.call(N, text, typeof kind === "number" ? kind : TOAST_KINDS.get(kind) ?? 0);
    }
    // __native.hostInfo(), parsed: null for a host without it (an old desktop core) or with an answer
    // that is not a JSON object. host.state(feature): "yes", "starting", "no" or "missing".
    // - with hostInfo().features (a phone host): what it says; a feature not in it is "no";
    // - without hostInfo, or a hostInfo without "features" (the desktop core, core/js.cpp): "yes"
    //   when all of the feature's functions are there, else "no". A feature without functions of its
    //   own (menus, slots, text, http.*, hook.*) is there: the desktop core calls its entry points,
    //   and has every plugin's C++;
    // - then hostInfo().states ({ feature: state }, core/features.h): what the desktop core's installs
    //   really came to on this Discord, once they ran (hostReady). "hook.<Plugin>": that plugin's
    //   native.cpp, "no" when it isn't in it, but not in a start without plugins ("safe"), which leaves
    //   their native sides out whatever they could do. Another feature not in it stays as above.
    //   Only Linux goes by it (byStates). On another desktop a plugin keeps its switch and starts
    //   whatever it says, and so does hostState: there it only makes the words on the card and the page.
    // hostInfo().off: what this version of Discord broke, turned off until Cinder is updated
    // (core/broken.h): { plugins: { name: why }, features: { name: why } }. Those features are "missing".
    // hookStates: a desktop core whose hooks into Phoenix come one part at a time (Windows ARM64,
    // core/js.cpp n_host_info "hookFeatures") says which features that need one run here.
    let hostInfo = null, listedStates = null, installed = null, byStates = false, featureState = {}, saidState = {}, offPlugins = new Map(), offFeatures = new Map(), hookStates = false;
    const whyMap = v => new Map(v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).filter(([, why]) => typeof why === "string") : []);
    function deepFreeze(v) {
        if (v && typeof v === "object" && !Object.isFrozen(v)) { Object.freeze(v); for (const k of Object.keys(v)) deepFreeze(v[k]); }
        return v;
    }
    function readHost() {
        let text, info = null;
        try { text = realFn("hostInfo") ? N.hostInfo() : undefined; } catch (e) { report("hostInfo", e); }
        if (typeof text === "string" && text) {
            try { info = JSON.parse(text); } catch (e) { report("hostInfo: not JSON", e); }
            if (!info || typeof info !== "object" || Array.isArray(info)) info = null;
        }
        // Frozen all the way down, and the states are a copy of their own: what cinder/host
        // hostInfo() hands a plugin can't change what Cinder believes the host can do.
        hostInfo = info && deepFreeze(info);
        listedStates = info && info.features && typeof info.features === "object" && !Array.isArray(info.features) ? Object.freeze({ ...info.features }) : null;
        offPlugins = whyMap(info?.off?.plugins);
        offFeatures = whyMap(info?.off?.features);
        featureState = {};
        for (const [f, { functions }] of Object.entries(FEATURES)) featureState[f] = functions.every(realFn) ? "yes" : "no";
        // The desktop core stops a message at Enter (ui/composer.cpp) only where its hook is in.
        if (featureState["message.cancel"] === "yes") {
            let on = false;
            try { on = N.composerAtEnter() === true; } catch (e) { report("composerAtEnter", e); }
            featureState["message.cancel"] = on ? "yes" : "no";
        }
        installed = !listedStates && info?.states && typeof info.states === "object" && !Array.isArray(info.states) ? info.states : null;
        byStates = !!installed && info.platform === "linux";
        const hooks = !listedStates && info?.hookFeatures;
        hookStates = !!hooks && typeof hooks === "object" && !Array.isArray(hooks);
        if (hookStates) for (const [f, on] of Object.entries(hooks)) if (f in featureState && on !== true) featureState[f] = "no";
        saidState = { ...featureState };
        for (const [f, s] of Object.entries(installed ?? {}))   // (message.cancel: "no" above only means that the hook isn't in)
            if (STATES.has(s) && (saidState[f] !== "no" || f === "message.cancel" && s !== "yes")) saidState[f] = s;
    }
    readHost();
    const stateIn = (f, seen) => offFeatures.has(f) ? "missing" : listedStates ? (STATES.has(listedStates[f]) ? listedStates[f] : "no")
        : (seen ? saidState : featureState)[f] ?? (seen && installed && !hostInfo.safe && f.startsWith("hook.") ? "no" : "yes");
    const hostState = f => stateIn(f, byStates);
    // What to say about it: what the installs came to, on every desktop.
    const hostSays = f => stateIn(f, true);
    // "starting" counts: Discord hasn't loaded that part yet, and nothing is said about it.
    const there = s => s === "yes" || s === "starting";
    const hostHas = f => there(hostState(f));
    // A host that lists its features has the whole contract, the answers to __cinder.http
    // included: CANCEL, and {"pending": n} with __native.httpDone. The desktop core waits for async
    // answers inside a request instead (runJobs, waitIO: waitHere) and can't stop a request
    // (core/http.cpp); a message that must not go it refuses by its body (refusable).
    const hostFull = () => !!listedStates;
    // windows, macos, linux, ios or android. A host without hostInfo is a desktop core from before
    // it, which ran on Windows only.
    const hostPlatform = () => PLATFORMS.has(hostInfo?.platform) ? hostInfo.platform : hostInfo ? "unknown" : "windows";

    // A __native function the host doesn't have: calling it does nothing and returns what that
    // function answers when it doesn't work (false, or NOTHING's: the same as runtime/host/kernel.mjs
    // on the runtime/ios-plugins branch), logs once per plugin which feature is missing, and adds that
    // feature to the plugin's lines on its settings page. Never throws. ABSENT stay missing: the shims
    // look whether they are there and have their own way without them.
    const NOTHING = { draftText: "", themeTokens: "", iconMarker: "", imageMarker: "", nativeHelpers: "[]", channelListRows: 0,
        themePluginColors: -1, updateInfo: undefined, decodeImage: null, settingGet: undefined };
    const ABSENT = new Set(["notifLogAdd", "notifLogGet", "dataKeepBad", "themeColor"]);
    const missingTold = new Set();
    function standIn(feature, name) {
        const fn = function () {
            const who = owner ?? null;
            const p = who ? byName.get(who) : null;
            if (p) (p.cinderMissing ??= new Set()).add(feature);
            const key = `${who}|${feature}`;
            if (!missingTold.has(key)) {
                missingTold.add(key);
                console.warn(`[${who ?? "Cinder"}] ${stateWords(hostState(feature) === "missing" ? "missing" : "no")}: ${featureWords(feature)} (__native.${name})`);
            }
            return name in NOTHING ? NOTHING[name] : false;
        };
        standIns.add(fn);
        return fn;
    }
    function addStandIns() {
        for (const [f, { functions }] of Object.entries(FEATURES)) {
            for (const name of functions) {
                if (typeof N[name] === "function" || ABSENT.has(name)) continue;
                try { N[name] = standIn(f, name); } catch (e) { report(`__native.${name}: no stand-in`, e); }
            }
        }
    }
    addStandIns();

    // What a plugin's fields need: each field is
    // something that starts it. Its own start() needs only core, which every host has. What it
    // imports is found by the plugin build (runtime/host/plugins.json for the built-in plugins); a
    // plugin can name more in requires: ["speech", "hook.PinDMs"]; a list in it, ["speech", ["text.dmRow",
    // "text.memberRow"]], needs one of its features. uses: ["image.paint"] names what only a part of it needs.
    const MENU_FEATURES = {
        "message": "menu.message", "message-actions": "menu.message", "search-result": "menu.message",
        "user-context": "menu.user", "user-profile-actions": "menu.user", "stream-context": "menu.user",
        "channel-context": "menu.channel", "gdm-context": "menu.channel", "thread-context": "menu.channel",
        "guild-context": "menu.guild", "dev-context": "menu.role", "expression-picker": "menu.expression",
    };
    const FIELD_FEATURES = {
        flux: "gateway.events", gateway: "gateway.rewrite", gatewaySend: "gateway.send",
        httpRequest: "http.request", httpResponse: "http.response", httpBlock: "http.block", httpUrl: "http.url",
        onBeforeMessageSend: "message.send", onBeforeMessageEdit: "message.send",
        chatBarButton: "slot.chatbar", messagePopoverButton: "slot.messagePopover", headerBarButton: "slot.channelToolbar", renderMessageAccessory: "slot.message", renderMessageDecoration: "text.messageHeader",
        renderMemberListDecorator: "text.memberRow", messageAuthorName: "text.authorName", messageReplyName: "text.replyName", channelListName: "text.channelRow",
        userColor: ["color.user", "message.authorColor"], typingSeveralText: "text.typing", typingDecorate: "text.typing", refuseSend: "composer.refuse",
        onOpenLink: "links.hook", onMessageClick: "message.click", onKeyDown: "keys", keybinds: "keys", commands: "commands",
        // Hooks that only some hosts have: a plugin whose only way in is one of them is "not
        // available" where the host says no (ui/composer_sticker.cpp, ui/channel_click.cpp and the
        // author colour of ui/message_header.cpp on the desktop core).
        stickerToDraft: "composer.stickerToDraft", onChannelClick: "channel.click",
        choices: "choices",
    };
    // A plugin's native.cpp, on the desktop core: a feature of its own, and one of the things that make the plugin work.
    const ownHook = p => `hook.${p.name}`;
    const nativeSide = p => !!installed && Object.hasOwn(installed, ownHook(p));
    function entryFeatures(p, native = byStates && nativeSide(p)) {
        const out = new Set();
        for (const [field, f] of Object.entries(FIELD_FEATURES)) {
            const v = p[field];
            if (field === "choices" && native) continue;   // for phones: here the plugin's native side does it
            // a field with several features (userColor: lists, and message authors) needs one of them
            if (v != null && v !== false && !(typeof v === "object" && !Object.keys(v).length)) for (const one of [].concat(f)) out.add(one);
        }
        for (const id of Object.keys(p.contextMenus ?? {})) if (MENU_FEATURES[id]) out.add(MENU_FEATURES[id]);
        if (native) out.add(ownHook(p));
        return out;
    }
    // An empty start() { }, as in the plugin that tools/new-plugin.mjs makes, starts nothing.
    const startsItself = p => typeof p.start === "function" && !/\)\s*\{\s*\}$/.test(String(p.start).slice(-80));
    // (its own native.cpp in requires counts for the desktop core: a phone has its own ways, see choices)
    const requiredList = p => (Array.isArray(p.requires) ? p.requires : []).map(f => [f].flat().filter(x => typeof x === "string" && !(hostFull() && x === ownHook(p)))).filter(l => l.length);
    const requiredFeatures = p => requiredList(p).flat();
    // What it requires and the host lacks: of a list in requires, one is enough.
    const requiredGone = p => requiredList(p).filter(l => !l.some(hostHas)).flat();
    // Whether the plugin can be switched on here (case 3 of "What a plugin needs" is no): what it
    // requires is there (its own hook too), and something can start it. The saved setting is left as
    // it is, so it is on again on a host that has it.
    function hostUsable(p) {
        if (offPlugins.has(p.name) && !requiredOf(p)) return false;
        if (requiredGone(p).length) return false;
        // A plugin that protects something (definePlugin({ protects })) must not look as if it did
        // where one of its ways in is missing (a core whose hooks come part by part): off, with why.
        if (p.protects && hookStates && [...entryFeatures(p)].some(f => !hostHas(f))) return false;
        if (startsItself(p)) return true;
        const entries = [...entryFeatures(p)];
        return !entries.length || entries.some(hostHas);
    }
    // Why the plugin is off in this version of Discord, as its settings page says it; undefined when it isn't.
    function offLine(p) {
        if (requiredOf(p) || hostUsable(p)) return undefined;
        const f = [...requiredFeatures(p), ...entryFeatures(p)].find(x => offFeatures.has(x));
        const why = offPlugins.get(p.name) ?? offFeatures.get(f);
        if (why === undefined) return undefined;
        return `Off in this version of Discord${why ? `: ${why.replace(/[.\s]+$/, "")}` : ""}. It comes back by itself.`;
    }
    const list = words => words.join("; ");
    // Why the plugin can't do anything on this desktop, as its page says it in place of the switch; undefined when it can.
    function absentLine(p) {
        if (!byStates || requiredOf(p) || hostUsable(p)) return undefined;
        const gone = requiredGone(p), all = gone.length ? gone : [...entryFeatures(p)], parts = all.filter(f => !f.startsWith("hook."));
        const no = all.some(f => hostState(f) === "no");   // else: nothing on this platform is to blame
        const where = !no ? "this version of Discord" : hostPlatform() === "linux" ? "Linux yet" : "this platform";
        return `Does nothing on ${where}` + (parts.length ? `. Missing: ${list(parts.slice(0, 8).map(featureWords))}`
            : no ? ": Cinder can't change this part of Discord" : ": Cinder can't find what it changes there")
            + (savedOn(p) ? ". It starts by itself once this works" : "");
    }
    // The plugins that are off for that, though the user has them on: [{ name, protects }].
    const wanted = line => plugins.filter(p => says(() => line(p) !== undefined) && savedOn(p)).map(p => ({ name: p.name, protects: protects(p.name) }));
    const offWanted = () => wanted(offLine);
    // ... and those that can't do anything here for another reason. yet: Linux lacks it, not this version of Discord.
    const absentWanted = () => wanted(p => offLine(p) === undefined ? absentLine(p) : undefined)
        .map(p => ({ ...p, yet: absentLine(byName.get(p.name)).startsWith("Does nothing on Linux yet") }));
    function savedOn(p) {
        const v = N.settingGet(p.name, "enabled");
        return v === "true" || (v !== "false" && onByDefault(p));
    }
    // In a start without plugins (core/safe_mode.h): those the user has on that would protect something.
    const savedProtectors = () => plugins.filter(p => !requiredOf(p) && protects(p.name) && savedOn(p)).map(p => ({ name: p.name, protects: protects(p.name) }));
    // One line for each feature the plugin uses that isn't there, "no" first.
    function lackLines(p) {
        // (uses is for a host that says it: a phone that doesn't list one of them has its own way)
        const uses = (Array.isArray(p.uses) ? p.uses : []).filter(f => typeof f === "string" && (!hostFull() || Object.hasOwn(listedStates, f)));
        const all = [...new Set([...requiredFeatures(p), ...entryFeatures(p, nativeSide(p)), ...uses, ...(p.cinderMissing ?? [])])].slice(0, 20);
        return ["no", "missing"].flatMap(state => all.filter(f => hostSays(f) === state)
            .map(f => `${stateWords(state)}: ${f === ownHook(p) ? "what it changes inside Discord" : featureWords(f)}`));
    }
    // The line on the card of a plugin that has lackLines and keeps its switch. Off Linux that can be one that lost all it
    // needs: it runs all the same, because a hook that is wrongly called missing must not take it away.
    function partLine(p, lines) {
        if (!hostUsable(p)) return "";   // (the page says why)
        const has = f => there(hostSays(f)), entries = [...entryFeatures(p, nativeSide(p))];
        const all = requiredList(p).some(l => !l.some(has)) || !startsItself(p) && entries.length && !entries.some(has);
        const where = hostPlatform() === "linux" && lines.some(l => l.startsWith(stateWords("no"))) ? "Linux so far" : "this version of Discord";
        return `${all && !requiredOf(p) ? "May do nothing" : "Works in part"} on ${where}: see its page`;
    }
    // The lines for the plugin's settings page: one per missing feature, "no" first. Empty when
    // nothing is missing.
    function hostNotes(p) {
        const lines = lackLines(p);
        if (p.protects && hookStates && [...entryFeatures(p)].some(f => !hostHas(f)))
            lines.push(`Off here: it protects ${protects(p.name)}, and not all of what it needs for that is in on this platform yet`);
        const state = stateLine(p);
        if (state) lines.push(state);
        // (what a message check doesn't reach, anywhere: MessageEvents "forum posts and slash commands")
        if (p.protects && p.onBeforeMessageSend)
            lines.push("Not checked: a message's poll and embeds, a forum post's title and embeds, a command's suggestions while it is typed, and bots' forms");
        return lines;
    }
    const host = {
        info: () => hostInfo, platform: hostPlatform, state: hostState, has: hostHas, works: f => there(hostSays(f)), full: hostFull,
        features: () => Object.keys(FEATURES), functions: f => FEATURES[f]?.functions.slice() ?? [], words: featureWords,
        usable: hostUsable, notes: hostNotes, offWanted, absentWanted, savedProtectors,
    };

    // ---- VencordNative.pluginHelpers ---------------------------------------------------------
    // A plugin's native side: the helpers its native.cpp registers (NativeHelper in
    // core/plugins.h), as Vencord exposes a plugin's native.ts exports. Calls are synchronous and
    // return the value itself; `await Native.fn()` works the same.
    const helperCache = new Map();
    // The user's own plugins have a native.ts instead, as in Vencord: its exports, which get an event (an empty object) before
    // the arguments and answer with a promise. It is ordinary plugin code; what it can do more is "cinder/native".
    const nativeSides = new Map();   // plugin -> the exports
    let nativeOfFile = null;         // those of the file that is being loaded: index.tsx may ask for them before its definePlugin
    let nativeLoad = 0;
    let declaredNative = new Set();
    function sideFor(plugin, load) {
        // Only objects requested by the incoming file can see its exports. endUser clears staged
        // before stopping the previous version, which may look up a helper again in stop().
        if (staged && load === nativeLoad) {
            const replacing = olds.has(plugin) || replaces.has(plugin);
            if (nativeOfFile && declaredNative.has(plugin) && (!byName.has(plugin) || replacing)) return nativeOfFile;
            if (!nativeOfFile && replacing) return undefined;   // the new index may cache the compiled helpers instead
        }
        return nativeSides.get(plugin);
    }
    // A saved function follows a reload without keeping the old module alive.
    function nativeCall(plugin, name, load) {
        return (...args) => new Promise(done => {
            const side = sideFor(plugin, load);
            if (typeof side?.[name] !== "function") throw new Error("This plugin helper is no longer available.");
            done(runAs(plugin, side[name], undefined, {}, ...args));
        });
    }
    const nativeFns = (plugin, load) => new Proxy({}, { get(_, name) {
        const now = sideFor(plugin, load);
        if (typeof name !== "string" || typeof now?.[name] !== "function") return undefined;
        return nativeCall(plugin, name, load);
    } });
    function pluginHelpers(plugin) {
        if (sideFor(plugin, nativeLoad)) return nativeFns(plugin, nativeLoad);
        if (helperCache.has(plugin)) return helperCache.get(plugin);
        const names = JSON.parse(N.nativeHelpers(plugin) ?? "[]");
        if (!names.length) return nativeFns(plugin, nativeLoad);
        const obj = {};
        for (const name of names)
            obj[name] = (...args) => {
                const r = N.nativeCall(plugin, name, JSON.stringify(args));
                return r === undefined ? undefined : JSON.parse(r) ?? undefined;
            };
        helperCache.set(plugin, Object.freeze(obj));
        return obj;
    }
    globalThis.VencordNative = Object.freeze({
        pluginHelpers: new Proxy({}, { get: (_, plugin) => typeof plugin === "string" ? pluginHelpers(plugin) : undefined }),
    });

    // ---- owners ----------------------------------------------------------------------------------
    // The plugin whose code is running (its name), or null: set by the host around every call it
    // makes into a plugin (start/stop, flux and gateway handlers, menus, clicks, keybinds, render
    // hooks, ...), and by the shared modules around the plugin callbacks they keep (store change
    // listeners, slot renderers, commands, ...). A timer (setTimeout/setInterval) belongs to the
    // owner it was created under and its callback runs under that owner again; a plugin's timers
    // are cleared when it stops (stopPlugin). Wrong is worse than unknown: a timer of the wrong
    // owner dies with a plugin it does not belong to, an unowned one only outlives its plugin. So
    // code whose owner is not known runs as null, and shared modules (cinder/*, @api/*) never use
    // the global timers: their timers are unowned (__cinder.timers, cinder/timers).
    let owner = null;
    const fnOwners = new WeakMap();   // a callback kept by a registry -> the owner it was added under
    // Runs fn(...args) with `this` = self under owner o (null: none), then restores the previous one.
    // Settings code (onChange, hidden(), disabled()) also runs while its plugin is off; it is the
    // plugin's only while the plugin runs.
    const settingsOwner = name => byName.get(name)?.started ? name : null;
    function runAs(o, fn, self, ...args) {
        const prev = owner;
        owner = o ?? null;
        try { return fn.apply(self, args); } catch (e) {
            // (the innermost plugin it went through first is the one)
            if (owner !== null) { if (e === null || typeof e !== "object") thrown = { e, by: owner }; else if (!throwers.has(e)) throwers.set(e, owner); }
            throw e;
        } finally { owner = prev; }
    }
    // A registry keeps fn: it belongs to the owner running now (or the one given). The first claim
    // stands, so a shared module's own function marked unowned() stays unowned whoever adds it.
    function claim(fn, o = owner) {
        if (typeof fn === "function" && !fnOwners.has(fn)) { fnOwners.set(fn, o ?? null); loadingFile?.fns.push(fn); }
        return fn;
    }
    // What a file of the user's registers while it loads belongs to no plugin yet. When its plugin is taken away, or a newer
    // file takes its place, that goes too.
    let loadingFile = null;            // { fns, timers, load } between beginUser and endUser
    let ending = null;                 // what endUser still has to do: { file, next, gone, commit }
    const fileOf = new Map();          // plugin -> { fns: WeakSet, timers }
    const isOf = (fn, name) => (ownerOf(fn) === name || !!fileOf.get(name)?.fns.has(fn));
    // A badge or an override can be added without a callback, or with a
    // callback shared by several plugins. Track who added the entry itself.
    // Plugin names are strings. A file being evaluated has a number, so a
    // failed edit can be removed without touching the previous version.
    const registrationSource = () => owner ?? loadingFile?.load ?? null;
    const registeredBy = (source, name) => source === name || (typeof source === "number" && source === fileOf.get(name)?.load);
    const removed = new Set();         // (name, replacing) => {}: the shared modules' part of forget()
    const unowned = fn => claim(fn, null);
    const ownerOf = fn => fnOwners.get(fn) ?? null;
    // Calls a kept callback under the owner it was added under (null if never claimed).
    const callOwned = (fn, self, ...args) => runAs(ownerOf(fn), fn, self, ...args);
    // Promise continuations: .then/.catch/.finally callbacks added under an owner run under it, so
    // `fetch(...).then(() => setTimeout(...))` in a plugin gives the plugin's timer. `await` does not
    // look up .then on a native promise, so tools/build_plugins.mjs compiles plugins' async
    // functions to generators driven by .then (esbuild's lowering, tools/plugin_syntax.mjs); user
    // plugins loaded as plain JS keep native await, whose continuations run unowned.
    const promiseThen = Promise.prototype.then;
    const bindTo = (f, o) => typeof f === "function" ? function (v) { return runAs(o, f, this, v); } : f;
    Promise.prototype.then = function then(onFulfilled, onRejected) {
        const o = owner;
        return o === null ? promiseThen.call(this, onFulfilled, onRejected) : promiseThen.call(this, bindTo(onFulfilled, o), bindTo(onRejected, o));
    };

    // ---- timers (driven by the JS thread's loop via __cinder.tick) --------------------------------
    let timerSeq = 0;
    const timers = new Map();   // id -> { at, fn, args, every, owner, by }
    // A plugin that is off sets no timers: code of it that still runs after its stop() (an async
    // start() still waiting, a fetch answer arriving later, a listener it forgot to remove) gets
    // an id that never fires. Only its stop() may set timers then (a last save, a cleanup).
    const isOff = o => { const p = o !== null && byName.get(o); return !!p && p.started === false && !isBusy(p); };
    function addTimer(fn, ms, every, args, o) {
        const id = ++timerSeq;
        if (isOff(o)) { console.debug(`[Cinder] plugin ${o} is off: a timer it set after its stop() was not set`); return id; }
        const wait = every ? Math.max(1, +ms || 0) : Math.max(0, +ms || 0);
        // by: the plugin whose code set it (an unowned timer of a shared module it called included)
        timers.set(id, { at: N.now() + wait, fn, args, every: every ? wait : 0, owner: o ?? null, by: o ?? owner });
        loadingFile?.timers.push(id);
        N.wake();
        return id;
    }
    // Runs the due timers that `keep` accepts, each under its owner, as tick() does; returns ms
    // until the next of them (-1: none).
    function runTimers(keep) {
        const prev = owner;
        owner = null;
        let next = -1;
        try {
            const now = N.now();
            for (const [id, t] of [...timers]) {
                if (!timers.has(id) || !keep(t) || t.at > now) continue;
                if (t.every) t.at = now + t.every; else timers.delete(id);
                const where = t.owner ? `${t.owner} timer` : "timer";
                try { reportAsync(runAs(t.owner, t.fn, undefined, ...t.args), where, t.owner); } catch (e) { report(where, e); }
            }
            for (const t of timers.values()) if (keep(t)) { const w = Math.max(0, t.at - N.now()); if (next < 0 || w < next) next = w; }
        } finally { owner = prev; }
        return next;
    }
    // Waits for v, at most ms, where the host waits inside a request (or at Enter): on Phoenix's
    // HTTP or UI thread, holding the JS lock, so the JS thread's loop (timers) can't run meanwhile.
    // Here run its promise jobs, the network answers (waitIO), and the due timers of the plugins in
    // `of` (and those that code of theirs set through a shared module): a check that waits for a
    // timer can finish. No other plugin's timer runs here. A wait opened inside one (a timer of
    // theirs that sends a request) doesn't wait: it gets what is there at once.
    // { done, ok, value, error }.
    let waitDepth = 0;
    function waitHere(v, ms, of = [], slice = 50) {
        const got = { done: false, ok: false, value: undefined, error: undefined };
        // (a thenable's then() is its plugin's code: under its owner, so the timers it sets are its)
        const ask = () => v.then(r => { if (!got.done) Object.assign(got, { done: true, ok: true, value: r }); },
            e => { if (!got.done) Object.assign(got, { done: true, error: e }); });
        if (of.length === 1 && of[0]) runAs(of[0], ask); else ask();
        N.runJobs();
        if (got.done || waitDepth > 0) return got;
        const mine = new Set(of.filter(Boolean));
        const keep = t => t.owner !== null ? mine.has(t.owner) : mine.has(t.by);
        waitDepth++;
        try {
            const until = Date.now() + ms;
            while (!got.done) {
                const next = mine.size ? runTimers(keep) : -1;
                N.runJobs();
                const left = until - Date.now();
                if (got.done || left <= 0) break;
                N.waitIO(Math.max(1, Math.min(slice, left, next >= 0 ? Math.ceil(next) || 1 : slice)));
            }
        } finally { if (waitDepth > 0) waitDepth--; }
        return got;
    }
    const clearTimer = id => { timers.delete(id); };
    // The ids of the timers `name` owns now.
    const timersOf = name => { const ids = []; for (const [id, t] of timers) if (t.owner === name) ids.push(id); return ids; };
    // Draws something of a plugin's that stays as it is, as the icon in a menu. A timer that it sets
    // meanwhile could change nothing any more, so it ends here. (A timer without an owner may be one of
    // Cinder's own, such as the next draw of the elements: those stay.)
    function drawStill(draw) {
        const before = timerSeq;
        try { return draw(); } finally {
            for (const [id, t] of timers) if (id > before && t.owner !== null && t.owner === owner) timers.delete(id);
        }
    }
    // btoa / atob as in browsers: binary strings (one char per byte) to and from base64.
    if (!globalThis.btoa) {
        const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        globalThis.btoa = (str = "") => {
            str = String(str);
            let out = "";
            for (let i = 0; i < str.length; i += 3) {
                const a = str.charCodeAt(i), b = str.charCodeAt(i + 1), c = str.charCodeAt(i + 2);
                if (a > 255 || b > 255 || c > 255) throw new Error("btoa: the string has characters outside Latin1");
                const n = (a << 16) | ((b || 0) << 8) | (c || 0);
                out += B64[n >> 18] + B64[(n >> 12) & 63]
                    + (i + 1 < str.length ? B64[(n >> 6) & 63] : "=")
                    + (i + 2 < str.length ? B64[n & 63] : "=");
            }
            return out;
        };
        globalThis.atob = (str = "") => {
            const clean = String(str).replace(/[\t\n\f\r =]/g, "");
            let out = "", acc = 0, bits = 0;
            for (const ch of clean) {
                const v = B64.indexOf(ch);
                if (v < 0) throw new Error("atob: invalid character");
                acc = (acc << 6) | v; bits += 6;
                if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 0xff); }
            }
            return out;
        };
    }
    // TextEncoder / TextDecoder (UTF-8 only), which QuickJS does not have.
    if (!globalThis.TextEncoder) {
        globalThis.TextEncoder = class TextEncoder {
            get encoding() { return "utf-8"; }
            encode(str = "") {
                const out = [];
                for (const ch of String(str)) {
                    let c = ch.codePointAt(0);
                    if (c >= 0xd800 && c < 0xe000) c = 0xfffd;   // lone surrogate
                    if (c < 0x80) out.push(c);
                    else if (c < 0x800) out.push(0xc0 | c >> 6, 0x80 | c & 63);
                    else if (c < 0x10000) out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
                    else out.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63);
                }
                return Uint8Array.from(out);
            }
        };
        globalThis.TextDecoder = class TextDecoder {
            get encoding() { return "utf-8"; }
            decode(buf) {
                if (buf == null) return "";
                const b = buf instanceof Uint8Array ? buf : ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf);
                // The desktop core does it at once (core/js_bytes.h). Here 250 KB take 150 ms, and a plugin that answers
                // Discord's request with them (GifProviderSwitcher's search) is cut off before that.
                const text = N.utf8Text?.(b);
                if (typeof text === "string") return text;
                let out = "";
                for (let i = 0; i < b.length;) {
                    let c = b[i++], n = 0;
                    if (c >= 0xf0 && c < 0xf8) { n = 3; c &= 7; } else if (c >= 0xe0) { n = 2; c &= 15; } else if (c >= 0xc0) { n = 1; c &= 31; } else if (c >= 0x80) { out += "\ufffd"; continue; }
                    let ok = i + n <= b.length;
                    for (let k = 0; ok && k < n; k++) { const x = b[i + k]; if ((x & 0xc0) !== 0x80) ok = false; else c = (c << 6) | (x & 63); }
                    if (!ok) { out += "\ufffd"; continue; }
                    i += n;
                    out += String.fromCodePoint(c > 0x10ffff ? 0xfffd : c);
                }
                return out;
            }
        };
    }

    // Blob, File and FormData (QuickJS has none): Vencord plugins build files and forms with them,
    // e.g. ExpressionManager's sticker clone. Bytes are held in memory; no streams.
    const bytesOfPart = p => {
        if (p instanceof Blob) return p._bytes;
        if (p instanceof ArrayBuffer) return new Uint8Array(p);
        if (ArrayBuffer.isView(p)) return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
        return new TextEncoder().encode(String(p));
    };
    class Blob {
        constructor(parts = [], opts = {}) {
            const list = Array.from(parts, bytesOfPart);
            const out = new Uint8Array(list.reduce((n, b) => n + b.byteLength, 0));
            let at = 0;
            for (const b of list) { out.set(b, at); at += b.byteLength; }
            this._bytes = out;
            const type = String(opts?.type ?? "");
            this.type = /^[\x20-\x7e]*$/.test(type) ? type.toLowerCase() : "";
        }
        get size() { return this._bytes.byteLength; }
        async arrayBuffer() { return this._bytes.slice().buffer; }
        async bytes() { return this._bytes.slice(); }
        async text() { return new TextDecoder().decode(this._bytes); }
        slice(start = 0, end = this.size, type = "") {
            const n = this.size, at = v => v < 0 ? Math.max(n + v, 0) : Math.min(v, n);
            return new Blob([this._bytes.subarray(at(start), Math.max(at(start), at(end)))], { type });
        }
        get [Symbol.toStringTag]() { return "Blob"; }
    }
    class File extends Blob {
        constructor(parts, name, opts = {}) {
            super(parts, opts);
            this.name = String(name);
            this.lastModified = Number(opts?.lastModified ?? Date.now());
        }
        get [Symbol.toStringTag]() { return "File"; }
    }
    class FormData {
        constructor() { this._entries = []; }
        _entry(name, value, filename) {
            if (value instanceof Blob) {
                const fname = filename !== undefined ? String(filename) : value instanceof File ? value.name : "blob";
                if (!(value instanceof File) || value.name !== fname) value = new File([value], fname, { type: value.type });
            } else value = String(value);
            return [String(name), value];
        }
        append(name, value, filename) { this._entries.push(this._entry(name, value, filename)); }
        set(name, value, filename) {
            const e = this._entry(name, value, filename), i = this._entries.findIndex(([k]) => k === e[0]);
            this._entries = this._entries.filter(([k], j) => k !== e[0] || j === i);
            if (i < 0) this._entries.push(e); else this._entries[this._entries.findIndex(([k]) => k === e[0])] = e;
        }
        get(name) { return this._entries.find(([k]) => k === String(name))?.[1] ?? null; }
        getAll(name) { return this._entries.filter(([k]) => k === String(name)).map(([, v]) => v); }
        has(name) { return this._entries.some(([k]) => k === String(name)); }
        delete(name) { this._entries = this._entries.filter(([k]) => k !== String(name)); }
        forEach(fn, self) { for (const [k, v] of this._entries) fn.call(self, v, k, this); }
        entries() { return this._entries.map(e => e.slice())[Symbol.iterator](); }
        keys() { return this._entries.map(([k]) => k)[Symbol.iterator](); }
        values() { return this._entries.map(([, v]) => v)[Symbol.iterator](); }
        [Symbol.iterator]() { return this.entries(); }
        get [Symbol.toStringTag]() { return "FormData"; }
    }
    globalThis.Blob ??= Blob;
    globalThis.File ??= File;
    globalThis.FormData ??= FormData;
    // A form as multipart/form-data bytes (WHATWG's encoding: quotes and line breaks in names are
    // percent-escaped, text values get CRLF line breaks). The boundary has the shape of the one Rust's
    // reqwest (Phoenix's HTTP stack) writes: four 16-digit hex groups.
    const hex16 = () => Array.from({ length: 16 }, () => "0123456789abcdef"[Math.random() * 16 | 0]).join("");
    const escName = v => String(v).replace(/\r\n|\r|\n/g, "\r\n").replace(/[\n\r"]/g, c => ({ "\n": "%0A", "\r": "%0D", '"': "%22" })[c]);
    globalThis.__cinderEncodeForm = (form) => {
        const boundary = `${hex16()}-${hex16()}-${hex16()}-${hex16()}`;
        const enc = new TextEncoder(), parts = [];
        for (const [name, value] of form) {
            let head = `--${boundary}\r\nContent-Disposition: form-data; name="${escName(name)}"`;
            if (typeof value !== "string") {
                head += `; filename="${escName(value.name)}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`;
                parts.push(enc.encode(head), value._bytes, enc.encode("\r\n"));
            } else {
                parts.push(enc.encode(`${head}\r\n\r\n${value.replace(/\r\n|\r|\n/g, "\r\n")}\r\n`));
            }
        }
        parts.push(enc.encode(`--${boundary}--\r\n`));
        return { bytes: new Blob(parts)._bytes, contentType: `multipart/form-data; boundary=${boundary}` };
    };

    // fetch(): a small WHATWG-style fetch over WinHTTP (no Discord auth, no streaming).
    const fetches = new Map();
    let fetchId = 0;
    class Headers {
        constructor(init) {
            this.map = new Map();
            if (init instanceof Headers) init.forEach((v, k) => this.set(k, v));
            else if (Array.isArray(init)) for (const [k, v] of init) this.set(k, v);
            else if (init) for (const k of Object.keys(init)) this.set(k, init[k]);
        }
        get(k) { return this.map.get(String(k).toLowerCase()) ?? null; }
        set(k, v) { this.map.set(String(k).toLowerCase(), String(v)); }
        append(k, v) { const o = this.get(k); this.set(k, o == null ? v : `${o}, ${v}`); }
        has(k) { return this.map.has(String(k).toLowerCase()); }
        delete(k) { this.map.delete(String(k).toLowerCase()); }
        forEach(fn) { for (const [k, v] of this.map) fn(v, k, this); }
        entries() { return this.map.entries(); }
        [Symbol.iterator]() { return this.map.entries(); }
    }
    class Response {
        constructor(body, init = {}) {
            // body: an ArrayBuffer (from the network) or a string.
            this._bytes = body instanceof ArrayBuffer ? body : null;
            this._body = this._bytes ? null : body ?? "";
            this.status = init.status ?? 200;
            this.ok = this.status >= 200 && this.status < 300;
            this.statusText = init.statusText ?? "";
            this.headers = init.headers instanceof Headers ? init.headers : new Headers(init.headers);
            this.url = init.url ?? "";
        }
        async text() { return this._body ??= new TextDecoder().decode(this._bytes); }
        async json() { return JSON.parse(await this.text()); }
        async arrayBuffer() { return this._bytes ? this._bytes.slice(0) : new TextEncoder().encode(this._body).buffer; }
        async bytes() { return new Uint8Array(await this.arrayBuffer()); }
        async blob() { return new Blob([await this.arrayBuffer()], { type: this.headers.get("content-type") ?? "" }); }
    }
    globalThis.Headers = Headers;
    globalThis.Response = Response;
    // An error of fetch often ends in the log, which people share. An address can have what somebody typed in it (a
    // text to translate, a search), so only the site is named.
    const siteOf = url => /^\w+:\/\/[^/?#@]+(?=[/?#]|$)/.exec(url)?.[0] ?? "";
    globalThis.fetch = (input, init = {}) => new Promise((resolve, reject) => {
        const url = String(input?.url ?? input);
        const headers = {};
        new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
        // As a browser's fetch: no CR, LF or NUL in a header (core/js.cpp checks again, header_ok).
        for (const [k, v] of Object.entries(headers))
            if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(k) || /[\r\n\0]/.test(v)) return reject(new TypeError(`fetch ${siteOf(url)}: bad header ${JSON.stringify(k)}`));
        let body = init.body ?? "";
        if (typeof body !== "string" && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) {
            if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) { body = body.toString(); headers["content-type"] ??= "application/x-www-form-urlencoded"; }
            else if (body instanceof FormData) { const f = __cinderEncodeForm(body); body = f.bytes; headers["content-type"] = f.contentType; }
            else if (body instanceof Blob) { if (body.type) headers["content-type"] ??= body.type; body = body._bytes; }
            else body = JSON.stringify(body);
        }
        const id = String(++fetchId);
        fetches.set(id, { resolve, reject, url });
        // redirect: "manual" gives the 3xx itself (status and Location header; Windows and Linux,
        // a rejection on macOS); anything else follows redirects, as before.
        const redirect = init.redirect === "manual" ? "manual" : "follow";
        if (!N.fetch(id, (init.method ?? "GET").toUpperCase(), url, JSON.stringify(headers), body, redirect)) {
            fetches.delete(id);
            reject(new TypeError("fetch failed"));
        }
    });
    // Called by core/js.cpp when a request finishes.
    globalThis.__cinderFetchDone = (id, status, error, rawHeaders, body) => {
        const f = fetches.get(id);
        if (!f) return;
        fetches.delete(id);
        if (status === "0") {
            // Only a reason of Cinder's own (core/js.cpp, the host's fetch). The system's may have the address in it.
            return f.reject(new TypeError(`fetch ${siteOf(f.url)}: ${/^(redirect: manual not supported on \w+|timed out|libcurl not available|response too large)$/.test(error) ? error : "failed"}`));
        }
        const headers = new Headers();
        for (const line of rawHeaders.split("\r\n").slice(1)) {
            const i = line.indexOf(":");
            if (i > 0) headers.append(line.slice(0, i).trim(), line.slice(i + 1).trim());
        }
        f.resolve(new Response(body, { status: Number(status), headers, url: f.url }));
    };

    // Opening a link, for window.open, @utils/misc openUrl, Link, Button and @utils/discord.
    // A link to Discord itself (https://discord.com/channels/..., /users/<id>; ptb. and canary. too)
    // stays in the client that runs, where the host can open it there: __native.navigate(path, true)
    // (on a phone the system could open another Discord app). Where it
    // can't (true not returned; macOS has no in-client navigation yet), and for every other link,
    // __native.openUrl: the default browser, or the app of an app link (spotify:, steam://, ... as in
    // core/link_schemes.h). Anything else is refused. True when opened.
    // A desktop core (!hostFull()) opens channels and messages only (core/js.cpp
    // navigate_path_ok), so a profile isn't asked of it: it opens in the browser, as before.
    const DISCORD_LINK = /^https?:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com(\/(?:channels|users)\/[^?#]*)(?:[?#].*)?$/i;
    function openUrl(url) {
        const text = String(url);
        const path = DISCORD_LINK.exec(text)?.[1].replace(/\/+$/, "");
        const inClient = path && (path.startsWith("/channels/") || hostFull());
        if (inClient && hostHas("navigate") && N.navigate(path, true) === true) return true;
        return N.openUrl(text) === true;
    }
    globalThis.open = (url) => { openUrl(url); return null; };
    // Vencord plugins call window.open, window.setTimeout and the like.
    globalThis.window ??= globalThis;
    // The global timers belong to the plugin running (see owners above); shared modules use the
    // unowned ones in __cinder.timers instead.
    globalThis.setTimeout = (fn, ms = 0, ...args) => addTimer(fn, ms, false, args, owner);
    globalThis.setInterval = (fn, ms = 0, ...args) => addTimer(fn, ms, true, args, owner);
    globalThis.clearTimeout = globalThis.clearInterval = clearTimer;
    globalThis.queueMicrotask = fn => { Promise.resolve().then(fn); };
    // For Cinder's shared modules (cinder/timers re-exports these): timers of no plugin, never
    // cleared by a plugin's stop. set(fn, ms, { every, owner }) also takes an explicit owner, for a
    // timer a shared module keeps for one plugin's callback (sleep(), a notification's onClose).
    // Nor does taking the plugin away that called the module: the module waits for its timer (cinder/ui draws nothing before).
    const shared = id => {
        const t = timers.get(id);
        if (t) t.shared = true;
        if (loadingFile?.timers.at(-1) === id) loadingFile.timers.pop();
        return id;
    };
    const timerApi = Object.freeze({
        set: (fn, ms = 0, { every = false, owner: o = null, args = [] } = {}) => addTimer(fn, ms, every, args, o),
        clear: clearTimer,
        setTimeout: (fn, ms = 0, ...args) => shared(addTimer(fn, ms, false, args, null)),
        setInterval: (fn, ms = 0, ...args) => shared(addTimer(fn, ms, true, args, null)),
        clearTimeout: clearTimer,
        clearInterval: clearTimer,
    });

    // ---- settings ----------------------------------------------------------------------------------
    // Vencord's OptionType numbering, so ported plugins can keep their literals.
    const OptionType = Object.freeze({ STRING: 0, NUMBER: 1, BIGINT: 2, BOOLEAN: 3, SELECT: 4, SLIDER: 5, COMPONENT: 6, CUSTOM: 7 });

    function defaultOf(def) {
        if ("default" in def) return def.default;
        if (def.type === OptionType.SELECT) return def.options?.find(o => o.default)?.value;
        if (def.type === OptionType.SLIDER) return def.markers?.[0];
        return undefined;
    }

    // Whether a saved value can be this option's (core/plugins.h option_fits says the same of a native reader's;
    // test/odd_settings.json has the cases). Text for a switch, a choice that is gone: settings.json can be edited, or
    // from another version. A kind without a type (CUSTOM, BIGINT, COMPONENT) is the plugin's own to check.
    // The core sorts an object's keys, so their order says nothing.
    const sameJson = (a, b) => a === b || (!!a && !!b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)
        && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && sameJson(a[k], b[k])));
    function choiceIs(choice, value) {
        if (choice === value) return true;
        if (typeof choice === "bigint") return String(choice) === value;   // (describe() names it so on the settings page)
        if (!choice || typeof choice !== "object" || typeof value !== "object") return false;
        try { return sameJson(JSON.parse(JSON.stringify(choice)), value); } catch { return false; }   // (one that contains itself is never saved)
    }
    function optionFits(def, value) {
        switch (def?.type) {
            case OptionType.STRING: return typeof value === "string";
            case OptionType.NUMBER: case OptionType.SLIDER: return typeof value === "number";
            case OptionType.BOOLEAN: return typeof value === "boolean";
            case OptionType.SELECT:
                return !Array.isArray(def.options) || !def.options.length || def.options.some(o => choiceIs(o.value, value));
            default: return true;
        }
    }
    // What the plugin gets for one that can't be: its default, or ifUnreadable where the default would show others
    // something. The file keeps what it has. (The log names the setting, once, and never what was saved.)
    const unreadable = new Set();
    function readable(plugin, key, def, value) {
        if (value === null || value === undefined || optionFits(def, value)) return value;
        const setting = `${plugin}.${key}`;   // both names from definePlugin
        if (!unreadable.has(setting)) {
            unreadable.add(setting);
            console.warn(`settings: what is saved for ${setting} can't be read, so ${"ifUnreadable" in def ? "the safe side" : "its default"} counts`);
        }
        return "ifUnreadable" in def ? def.ifUnreadable : defaultOf(def);
    }

    // An object or array setting, as Vencord's SettingsStore gives it: changing it in place
    // (settings.store.list[id] ??= [], .push(...), delete ...) saves the whole setting.
    function savingProxy(root, save) {
        const proxies = new WeakMap();
        const wrap = o => {
            if (!o || typeof o !== "object") return o;
            let p = proxies.get(o);
            if (!p) {
                p = new Proxy(o, {
                    get: (t, k) => wrap(Reflect.get(t, k)),
                    set: (t, k, v) => { const r = Reflect.set(t, k, v); save(); return r; },
                    deleteProperty: (t, k) => { const r = Reflect.deleteProperty(t, k); save(); return r; },
                });
                proxies.set(o, p);
            }
            return p;
        };
        return wrap(root);
    }

    const restrictedOptions = new Set(), optionGenerations = new Map();
    let inactiveOptions = new Set();   // the page is for a user plugin that has not run
    function clearOptionState(name) {
        optionGenerations.delete(name);
        if (restrictedOptions.delete(name)) N.optionState(name, '{"hidden":[],"disabled":[]}');
    }
    // Vencord's isSettingHidden / isSettingDisabled for settings with a hidden() or disabled()
    // function: the keys they hide or disable now go to the settings page (N.optionState). Static
    // `hidden` options are left out in describe(). An option with unavailable: "why", for something of
    // Vencord's that Cinder doesn't have, is always disabled.
    function refreshHidden(s) {
        if (!s?.pluginName || !N.optionState || inactiveOptions.has(s.pluginName) || byName.get(s.pluginName)?.settings !== s) return;
        const keysWhere = prop => Object.entries(s.def).filter(([key, d]) => {
            if (prop === "disabled" && d?.unavailable) return true;
            if (typeof d?.[prop] !== "function") return false;
            try { return !!runAs(settingsOwner(s.pluginName), d[prop], s); } catch (e) { report(`${s.pluginName} setting ${key} ${prop}`, e); return false; }
        }).map(([key]) => key);
        const fields = Object.values(s.def);
        if (fields.some(d => typeof d?.hidden === "function" || typeof d?.disabled === "function"))
            optionGenerations.set(s.pluginName, N.settingsGen?.());
        else {
            optionGenerations.delete(s.pluginName);
            if (!fields.some(d => d?.unavailable)) return clearOptionState(s.pluginName);
        }
        const hidden = keysWhere("hidden"), disabled = keysWhere("disabled");
        if (hidden.length || disabled.length) restrictedOptions.add(s.pluginName);
        else restrictedOptions.delete(s.pluginName);
        N.optionState(s.pluginName, JSON.stringify({ hidden, disabled }));
    }
    function refreshPageOptions(name) {
        try { refreshHidden(byName.get(name)?.settings); }
        catch (e) { report(`${name}: which settings it hides`, e); }
    }

    function definePluginSettings(def, checks) {
        // As Vencord: the checks (hidden(), disabled(), isValid()) are merged into the definitions.
        if (checks) for (const [name, check] of Object.entries(checks)) if (def[name]) Object.assign(def[name], check);
        const cache = new Map();   // key -> { raw, proxy } for object settings
        // Values read, while settings.json is unchanged (the native settings generation, bumped by
        // every change from anywhere): a read on a hot path (a gateway handler) is then a Map lookup
        // after one call for the generation (a number), instead of the setting copied out as JSON
        // and parsed again.
        const values = new Map();
        let valuesGen;
        function read(key) {
            const raw = s.pluginName && N.settingGet(s.pluginName, key);
            let has = raw !== undefined && raw !== null && raw !== "null";
            let value = has ? JSON.parse(raw) : def[key] ? defaultOf(def[key]) : undefined;
            if (has && def[key] && !optionFits(def[key], value)) { value = readable(s.pluginName, key, def[key], value); has = false; }
            if (!value || typeof value !== "object" || !s.pluginName) return value;
            const c = cache.get(key);
            if (c && c.raw === (has ? raw : null)) return c.proxy;
            // A default object is a copy, saved once it is changed.
            const obj = has ? value : JSON.parse(JSON.stringify(value));
            const entry = { raw: has ? raw : null, proxy: null };
            entry.proxy = savingProxy(obj, () => {
                const ok = N.settingSet(s.pluginName, key, JSON.stringify(obj));
                entry.raw = N.settingGet(s.pluginName, key);   // as stored, so the next read keeps this object
                if (ok !== false) redrawPluginRows(s.pluginName);
            });
            cache.set(key, entry);
            return entry.proxy;
        }
        const s = {
            def, checks, pluginName: undefined,
            // settings.store.key reads/writes plugins.<name>.key in settings.json
            store: new Proxy({}, {
                get: (_, key) => {
                    if (typeof key !== "string") return undefined;
                    const gen = s.pluginName ? N.settingsGen?.() : undefined;
                    if (typeof gen !== "number") return read(key);
                    if (gen !== valuesGen) { values.clear(); valuesGen = gen; }
                    else if (values.has(key)) return values.get(key);
                    const v = read(key);
                    values.set(key, v);
                    return v;
                },
                set: (_, key, value) => {
                    if (!s.pluginName) return false;
                    cache.delete(key);
                    const ok = N.settingSet(s.pluginName, key, JSON.stringify(value ?? null));
                    try { if (def[key]?.onChange) runAs(settingsOwner(s.pluginName), def[key].onChange, def[key], value); } catch (e) { report(`${s.pluginName} setting ${key} onChange`, e); }
                    refreshHidden(s);
                    if (ok !== false) redrawPluginRows(s.pluginName);
                    return true;
                },
                has: (_, key) => key in def,
                ownKeys: () => Object.keys(def),
                getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
            }),
            // Vencord: the plugin's whole stored settings, private ones (withPrivateSettings) included.
            get plain() {
                const keys = new Set(Object.keys(def));
                const raw = s.pluginName && N.pluginSettings(s.pluginName);
                if (raw) try { for (const k of Object.keys(JSON.parse(raw))) keys.add(k); } catch { }
                return Object.fromEntries([...keys].map(k => [k, s.store[k]]));
            },
            use() { return s.store; },   // React hook in Vencord; here just the store
            // Cinder: takes the names too, so that an import knows them (cinder/vencordImport).
            withPrivateSettings(keys) { s.privateKeys = keys ?? []; return s; },
            privateKeys: [],
        };
        return s;
    }

    // ---- plugins -----------------------------------------------------------------------------------
    // Plugins defined while a reload runs (CINDER_JS_DIR, core/js.cpp): a definition under a name
    // already taken replaces that plugin, stopped first, in its place in the load order.
    let reloading = null;
    // name -> the ids of Discord's rows that it may hide in a menu, as hidesMenuItems named them when it was
    // defined. Its settings show this list, and a host that has them hides nothing else for it.
    const hidden = new Map();
    function hideable(p) {
        try {
            const ids = p.hidesMenuItems;
            return Object.freeze(Array.isArray(ids) ? [...new Set(ids)].filter(id => typeof id === "string" && STOCK_MESSAGE_GROUPS.flat().includes(id) && mayHideRow(id)) : []);
        } catch {
            console.warn(`[Cinder] plugin ${p.name}: hidesMenuItems can't be read, so it hides nothing`);
            return Object.freeze([]);
        }
    }
    // Plugins from the user plugins folder. They are on only when the user switched them on, whatever
    // they say about themselves (enabledByDefault, required), and always on the Plugins page (hidden).
    // core/js.cpp loads the built-in plugins first, then calls beginUser(): from there on every new
    // definition is a user's. defining: the names since beginUser().
    const fromUser = new Set();
    // Shown at each of them (core/plugin_notes.h has the same, and says so itself whatever comes from here).
    const USER_SECURITY = "Not checked by Cinder. It can read your messages and act as you.";
    const USER_PRIVACY = "Doesn't say what it does with your data.";
    const NOTES = 5, NOTE_LENGTH = 140;
    // What a plugin says about privacy and security: the sentences, for its place in the list. Nobody checked a
    // user's own plugin, so its page says that first, and also when it says nothing about privacy.
    // The list is read by its indexes: its own map() or iterator could be the plugin's. At most NOTES texts of NOTE_LENGTH
    // characters. core/plugin_notes.h has the last word on all of this. null: no list, or nothing in it is a text.
    const notesIn = (p, field, first) => {
        const out = first ? [first] : [];
        let had;
        try {
            const list = p[field];
            if (!Array.isArray(list)) return null;
            had = Math.min(list.length, 50);   // (somebody's Proxy can say any length)
            for (let i = 0; i < had && out.length < NOTES; i++) {
                const n = list[i], said = `${(typeof n === "string" ? n : n?.text) ?? ""}`.slice(0, 1000).replace(/\s+/g, " ").trim();
                if (said === first || !/[^\s\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]/u.test(said)) continue;
                out[out.length] = said.length > NOTE_LENGTH ? said.slice(0, NOTE_LENGTH - 3).replace(/[\ud800-\udbff]$/, "") + "..." : said;
            }
        } catch { return null; }
        return out.length || !had ? out : null;
    };
    const saysOf = p => {
        const own = fromUser.has(p.name);
        return { privacy: notesIn(p, "privacy") ?? (own ? [USER_PRIVACY] : []),
            security: notesIn(p, "security", own ? USER_SECURITY : undefined) ?? (own ? [USER_SECURITY] : []) };
    };
    let defining = null, usersOnly = false;
    let replaces = new Map();   // Cinder's own plugins that this file may replace: the user's answer named them (core/user_plugins.h)
    function definePlugin(p) {
        // Once user files start, only a staged load or an explicit developer reload can register a plugin.
        // A continuation from a file that failed to load may still resume after its registrations were removed.
        if (usersOnly && !loadingFile && !reloading) return p;
        const name = p?.name;
        if (typeof name !== "string") throw mistake("definePlugin: name required");
        // (the core would know it under another name, and its switch would do nothing)
        if (/[\ud800-\udfff]/u.test(name)) throw mistake("definePlugin: the name has half an emoji in it");
        // (the core refuses such a name: userplugins::good_name)
        if (!name || /\p{Cc}/u.test(name)) throw mistake("definePlugin: the name is empty or has a control character in it");
        // From here on the name is this text: a getter could say something else later, or throw wherever Cinder asks for it.
        try { Object.defineProperty(p, "name", { value: name, enumerable: true, writable: false, configurable: false }); } catch { throw mistake("definePlugin: the name can't be kept"); }
        learnFile();
        const old = byName.get(name);
        const newer = !!staged && olds.has(name) && !staged.some(([s]) => s.name === name);
        const instead = !!old && !newer && !reloading && !fromUser.has(name) && replaces.has(name);
        if ((old && !reloading && !instead && !newer) || staged?.some(([s]) => s.name === name)) throw mistake(fromUser.has(name) || !usersOnly ? `definePlugin: duplicate plugin ${p.name}`
            : `definePlugin: duplicate plugin ${p.name}: Cinder has its own. To replace it, its name has to stand in definePlugin as plain text`);
        const hides = hideable(p);   // before anything is replaced: it runs code of the plugin
        if (p.settings) p.settings.pluginName = p.name;
        else if (p.options) { p.settings = definePluginSettings(p.options); p.settings.pluginName = p.name; }
        p.started = false;
        if (staged) { staged.push([p, hides]); return p; }
        return place(p, hides, instead);
    }
    // Into the list, in the place of the one with its name.
    function place(p, hides, instead) {
        const old = byName.get(p.name);
        if (old) {
            stopPlugin(old);
            plugins[plugins.indexOf(old)] = p;
            if (instead) { replaces.delete(p.name); fromUser.add(p.name); defining?.push(p.name); covered.set(p.name, { own: old, native: nativeSides.get(p.name) }); }
        } else {
            plugins.push(p);
            if (usersOnly) { fromUser.add(p.name); defining?.push(p.name); }
        }
        return enlist(p, hides);
    }
    function enlist(p, hides) {
        // A built-in may be covered by a file with the same keys but no conditions.
        clearOptionState(p.name);
        if (fromUser.has(p.name)) inactiveOptions.delete(p.name);
        byName.set(p.name, p);
        globalThis.__cinder.refreshSettingComponents?.(p.name);
        try { checkProtects(p); } catch { console.error(`plugin ${p.name}: protects can't be read`); }
        const sends = type => handlerOf(p, "gatewaySend", type);
        if (protects(p.name) && !sends("send:2") !== !sends("send:3"))
            console.warn(`plugin ${p.name} protects a presence in ${sends("send:2") ? "IDENTIFY, but not in PRESENCE_UPDATE" : "PRESENCE_UPDATE, but not in IDENTIFY"}: the other one goes out unchecked`);
        colorPlugins = plugins.filter(x => { try { return typeof x.userColor === "function"; } catch { return false; } });
        hidden.set(p.name, hides);
        reloading?.push(p.name);
        try { noteGuarded(); } catch { }   // (the core's default holds from its registration on, before its start)
        return p;
    }

    // A plugin of the user's whose files changed runs in place of the one from before, once its file got to its end.
    let staged = null, olds = new Set();   // [plugin, what it hides]; the names of the ones from before
    const covered = new Map();             // name -> Cinder's own, while one of the user's is in its place
    // Everything that it registered and didn't take away itself.
    function forget(name, replacing = false) {
        const p = byName.get(name);
        if (p) { stopPlugin(p); lifeOf(p).said = ""; showState(p); }
        takeOut(name, replacing);
        clearOptionState(name);
        fileOf.delete(name);
        unread.delete(name); helperCache.delete(name);
    }
    function takeOut(name, replacing) {
        const sweep = (map, unwant) => { for (const [key, set] of map) for (const fn of [...set]) if (isOf(fn, name) && set.delete(fn)) unwant?.(key); };
        sweep(fluxListeners, N.fluxUnwant); sweep(httpInterceptors, N.gatewayUnwant); sweep(gatewayInterceptors, N.gatewayUnwant);
        for (const fn of [...messageClickListeners]) if (isOf(fn, name)) messageClickListeners.delete(fn);
        for (const set of menuPatches.values()) for (const e of [...set]) if (e.plugin === name || isOf(e.fn, name)) set.delete(e);
        let drawn = false;
        for (const [id, fn] of [...decorationsFactories]) if (isOf(fn, name)) drawn = decorationsFactories.delete(id);
        for (const [id, d] of [...memberListDecorators]) if (isOf(d.render, name)) drawn = memberListDecorators.delete(id);
        if (drawn) N.decorationsChanged?.();
        for (const [id, t] of [...timers]) if (t.owner === name || (t.by === name && !t.shared)) timers.delete(id);
        for (const id of fileOf.get(name)?.timers ?? []) timers.delete(id);
        for (const fn of removed) try { fn(name, replacing); } catch (e) { report("a plugin was taken away", e); }
    }
    function removeUser(name) {
        const p = byName.get(name);
        if (!p || !fromUser.has(name)) return;
        forget(name, covered.has(name));
        fromUser.delete(name);
        nativeSides.delete(name);
        const { own, native } = covered.get(name) ?? {};
        covered.delete(name);
        if (own) {
            if (native) nativeSides.set(name, native);
            plugins[plugins.indexOf(p)] = own;
            enlist(own, hideable(own));
            refreshPageOptions(name);
            return;
        }
        plugins.splice(plugins.indexOf(p), 1);
        byName.delete(name);
        hidden.delete(name);
        colorPlugins = colorPlugins.filter(x => x !== p);
        try { noteGuarded(); } catch { }
    }

    // Plugin `httpBlock: { "POST /channels/:id/typing"(req) { return true; } }` and
    // addHttpInterceptor("block", ...): a true result stops the request before it is sent.
    function blocked(key, path) {
        const route = key.slice(6);
        const info = { method: route.slice(0, route.indexOf(" ")), path, route: route.slice(route.indexOf(" ") + 1) };
        let fns = [];
        for (const p of plugins) { const fn = p.started && handlerOf(p, "httpBlock", key); if (fn) fns.push([p.name, fn, p, p.name]); }
        for (const fn of httpInterceptors.get(key) ?? []) fns.push(["interceptor", fn, undefined, ownerOf(fn)]);
        // A protecting plugin that is on but not running (its start failed or was cut off): blocked.
        const out = down(route, "httpBlock", null, info);
        if (out) { console.warn(`[${out}] http ${key}: blocked, as ${out} isn't running and protects ${protects(out)}`); return true; }
        fns = protectFirst(fns);
        // (cut off while a protecting one is still to answer: blocked, see dueFallback)
        let held;   // (said once at the start in any case: the core's default may differ)
        const hold = i => { const h = fns.slice(i).some(guards); if (h !== held) { held = h; fallback(h ? "BLOCK" : ""); } };
        for (let i = 0; i < fns.length; i++) {   // (MessageEvents adds no block)
            const [who, fn, self, o] = fns[i];
            hold(i);
            try { if (runAs(o, fn, self, info) === true) return true; } catch (e) {
                report(`${who} http ${key}`, e);
                // A protecting plugin that fails (SilentTyping): blocked, never sent without it. This
                // host can stop the request: that is what it asked for.
                if (protects(o)) { console.warn(`[${o}] http ${key}: failed; blocked, as ${o} protects ${protects(o)}`); return true; }
            }
        }
        hold(fns.length);
        return false;
    }

    // Plugin `httpUrl: { "GET /channels/:id/messages/search"(url, req) { return newUrl; } }` and
    // addHttpInterceptor("url", ...): a GET request's new path and query ("/path?k=v"), for the same
    // method and host, before it is sent. Each handler gets the URL the one before it left; undefined
    // (or null) keeps it. A URL that core/http.cpp would refuse (urlOk, its url_ok) is reported and
    // skips only that handler. Returns the new URL, or "" when it is unchanged. core/http.cpp then
    // refuses the whole result (path too, logged there) when it gives a query to a GET sent without
    // one, or when Phoenix's query could not be read (the URL shown has none) and it has a query.
    const URL_PATH = /^\/(?!\/)[A-Za-z0-9\-._~/@%=&+,:;!*'()[\]]*$/, URL_QUERY = /^[A-Za-z0-9\-._~/@%?=&+,:;!*'()[\]$]*$/;
    // The query must also fit Phoenix's query list (core/http.cpp parse_query): at most 32 pairs,
    // keys of [a-z0-9_.-] up to 64 bytes, values that decode ("+" is a space) to UTF-8 text without
    // control characters, up to 2 KiB.
    const utf8Length = t => { let n = 0; for (const ch of t) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; };
    function urlOk(u) {
        if (typeof u !== "string" || u.length > 4096) return false;
        const q = u.indexOf("?"), path = q === -1 ? u : u.slice(0, q);
        if (!(path.length >= 2 && path.length <= 2048 && URL_PATH.test(path) && !path.includes("..") && !/%(2e|2f|5c)/i.test(path))) return false;
        if (q === -1) return true;
        const query = u.slice(q + 1);
        if (!URL_QUERY.test(query)) return false;
        let pairs = 0;
        for (const part of query.split("&")) {
            if (!part) continue;
            const eq = part.indexOf("="), dec = t => { try { return decodeURIComponent(t.replace(/\+/g, " ")); } catch { return null; } };
            const k = dec(eq === -1 ? part : part.slice(0, eq)), v = dec(eq === -1 ? "" : part.slice(eq + 1));
            if (k === null || v === null || ++pairs > 32 || !/^[a-z0-9_.-]{1,64}$/.test(k) || /[\x00-\x1f\x7f]/.test(v)
                || utf8Length(v) > 2048) return false;
        }
        return true;
    }
    function rewriteUrl(key, path) {
        const route = key.slice(4), method = route.slice(0, route.indexOf(" "));
        if (method !== "GET") return "";
        const fns = [];
        for (const p of plugins) { const fn = p.started && handlerOf(p, "httpUrl", key); if (fn) fns.push([p.name, fn, p, p.name]); }
        for (const fn of httpInterceptors.get(key) ?? []) fns.push(["interceptor", fn, undefined, ownerOf(fn)]);
        let url = path;
        for (const [who, fn, self, o] of fns) {
            const info = { method, path: url, route: route.slice(route.indexOf(" ") + 1) };
            let r;
            try { r = runAs(o, fn, self, url, info); } catch (e) { report(`${who} http ${key}`, e); continue; }
            if (r === undefined || r === null) continue;
            if (urlOk(r)) url = r;
            else report(`${who} http ${key}`, mistake(`not an API path with URL characters only, ignored (${typeof r})`));
        }
        return url === path ? "" : url;
    }

    // skip(owner): leaves out the handlers and subscribers of that plugin (or shared module).
    function runFlux(type, makeAction, skip) {
        for (const _ of runFluxSteps(type, makeAction, skip)) { }
    }
    // The same, one handler or listener per step: a big event (READY) is handed over in slices
    // (core/flux_slices.h), and other threads may run JS between two steps.
    function* runFluxSteps(type, makeAction, skip) {
        const handlers = [];
        for (const p of plugins) {
            const fn = p.started && !skip?.(p.name) && handlerOf(p, "flux", type);
            if (fn) handlers.push([p, fn]);
        }
        let subs = fluxListeners.get(type);
        if (skip && subs) subs = [...subs].filter(fn => !skip(ownerOf(fn)));
        if (!handlers.length && !(subs?.size ?? subs?.length)) return;
        const action = makeAction();
        for (const [p, fn] of handlers) {
            try {
                const r = runAs(p.name, fn, p, action);
                if (r && typeof r.catch === "function") r.catch(e => report(`${p.name} flux ${type}`, e, p.name));
            } catch (e) { report(`${p.name} flux ${type}`, e); }
            yield;
        }
        for (const fn of subs ?? []) {
            try { callOwned(fn, undefined, action); } catch (e) { report(`flux listener ${type}`, e); }
            yield;
        }
    }

    // APIs that act on plugin fields when a plugin starts/stops (like Vencord's PluginManager does
    // for onBeforeMessageSend etc.): { start(p), stop(p) }.
    const pluginHooks = new Set();
    // Off where the host can't run it (host.usable), whatever its saved setting says.
    const wantsOn = p => !!(p.enabledByDefault || p.required);
    // (a plugin whose fields can't be read is on as its switch says: it doesn't start, but what it protects is held back)
    const says = f => { try { return !!f(); } catch { return false; } };
    // What a plugin from the user plugins folder says about itself doesn't count.
    // Vencord's authors: [{ name, id: 123n }], as names and, in the same order, ids as text ("" for none). The id may also be
    // text. Anything that isn't a Discord id counts as none (as core/plugin_authors.h, which reads them).
    const plainIds = new Set();
    const authorsOf = p => {
        const authors = [p.authors ?? []].flat();
        const idOf = a => {
            const id = a && typeof a === "object" ? read(a, "id") : undefined;
            if (typeof id === "number" && id !== 0 && !plainIds.has(p.name)) {
                plainIds.add(p.name);
                console.warn(`plugin ${p.name}: an author's id is a plain number. Those lose digits, so it isn't used. Write it with an n at the end (id: 1234n) or as text (id: "1234")`);
            }
            const digits = typeof id === "bigint" || typeof id === "string" ? String(id) : "";
            return /^[1-9]\d{16,19}$/.test(digits) && BigInt(digits) < 1n << 64n ? digits : "";
        };
        const authorIds = authors.map(idOf);
        return {
            authors: authors.map(a => String(typeof a === "string" ? a : a?.name ?? "?")),
            ...(authorIds.some(Boolean) ? { authorIds } : {}),
        };
    };
    const requiredOf = p => !fromUser.has(p.name) && says(() => p.required), onByDefault = p => !fromUser.has(p.name) && says(() => p.enabledByDefault);
    const isEnabled = p => requiredOf(p) || (N.pluginEnabled(p.name, onByDefault(p)) && !says(() => !hostUsable(p)));

    // A promise a plugin hook returned: its rejection is reported under the plugin's name.
    const reportAsync = (r, where, by) => { if (r && typeof r.catch === "function") r.catch(e => report(where, e, by)); };

    // Starting and stopping run under the plugin as owner, its start/stop hooks (the APIs that
    // register its fields) included, so what they add is the plugin's.
    // Each start of a plugin gets a number of its own (startOf): work a plugin began before it was
    // switched off counts for nothing once it is off, also when it was switched on again meanwhile.
    let startSeq = 0;
    const oddTypes = new Set();   // "plugin.setting": said in the log by describe()
    const unread = new Set();   // the names of plugins describe() couldn't describe: they don't start (syncOne)
    // The number of name's current start: 0 while it is off; -1 for what no plugin owns (the core).
    const startOf = name => { if (!name) return -1; const p = byName.get(name); return !p ? -1 : p.started ? lifeOf(p).run : 0; };
    // The ids of Cinder's notices: whole numbers from 1 (what noticeShow and noticeClear take, core/notice_id.h), from one
    // counter for the core's own and the Notices API's (js/@api/Notices.js), so no two notices have one.
    let noticeSeq = 0;
    const noticeId = () => ++noticeSeq;
    // A protecting plugin that is on but not running: a notice that stays until it is switched off
    // (and the line on its page, hostNotes). Others only log it, as before. Without the bar (noticeShow
    // says false) it comes as a notification. cinderDownNotice: the id of its notice that is shown, 0 for none, and
    // cinderDownText what it says.
    function downNotice(p, why, then = "Switch it off and on to try again.") {
        if (!protects(p.name)) return;
        p.cinderDown = why;
        try {
            if (p.cinderDownNotice && realFn("noticeClear")) N.noticeClear(p.cinderDownNotice);   // (the reason it says changed)
            const id = noticeId();
            p.cinderDownText = `${shownName(p.name)} ${why}, so Cinder holds back what it would check (${protects(p.name)}). ${then}`;
            p.cinderDownNotice = realFn("noticeShow") && N.noticeShow(id, p.cinderDownText, "", 4) ? id : 0;
            if (!p.cinderDownNotice) downNotified(p);
        } catch { }
        showState(p);
        noteGuarded();
    }
    const downNotified = p => { if (realFn("notify")) N.notify("Cinder", p.cinderDownText, ""); };
    // Discord's bar turned out to be one Cinder can't use (core/notice.cpp give_up): a notice that was in it comes
    // as a notification. This one is only downNotice's; the Notices API's own: C.noticeEvent (js/@api/Notices.js).
    function noticeOff(id) {
        const p = plugins.find(q => q.cinderDownNotice && String(q.cinderDownNotice) === String(id));
        if (!p) return;
        p.cinderDownNotice = 0;
        downNotified(p);
    }
    function downCleared(p) {
        if (!p.cinderDown) return;
        p.cinderDown = "";
        const id = p.cinderDownNotice;
        p.cinderDownNotice = 0;
        try { if (id && realFn("noticeClear")) N.noticeClear(id); } catch { }
        showState(p);
    }
    // ---- where a plugin is between off and on ------------------------------------------------------
    //   off -> starting (its start()) -> joining (the start hooks) -> running -> stopping -> off
    //   starting -> stopping -> failed: its start() threw, and what it had done is undone
    //   starting, joining, stopping -> cut: its time was up. QuickJS's interrupt can't be caught, so afterInterrupt finds it.
    //       The JS thread's next turn undoes the rest (-> stopping). A plugin that protects something and is still switched on
    //       then starts once more. Any other one whose start was cut off has failed.
    //   failed -> off: switched off (also when it was on again before anybody looked: offs), or replaced
    // A start() that returns a promise has got through: when that fails later, the plugin runs on and its page says so.
    // When Discord quits, nothing moves: no stop() runs then.
    // Only moveTo() writes the state and p.started, which says whether the plugin's handlers count.
    const lives = new WeakMap();
    // run: the number of this start (startOf). offs: how often it had been switched off by then. undo: what is left to undo.
    // why: what was wrong with this start. cut: what was cut off, "start" or "stop". again: it has started once more.
    // said, shown: for its page (stateLine, showState).
    function lifeOf(p) {
        let life = lives.get(p);
        if (!life) lives.set(p, life = { state: "off", run: 0, offs: 0, undo: [], why: "", cut: "", again: false, said: "", shown: "" });
        return life;
    }
    function moveTo(p, state) {
        lifeOf(p).state = state;
        p.started = state === "joining" || state === "running";
    }
    const isBusy = p => ["starting", "joining", "stopping"].includes(lifeOf(p).state);
    const offsOf = name => +N.pluginOffs?.(name) || 0;
    // What its page says about it, or "".
    const stateLine = p => p.cinderDown ? `Not running: it ${p.cinderDown}. What it protects is held back until it is switched off and on` : lifeOf(p).said;
    function showState(p) {
        const life = lifeOf(p), line = stateLine(p);
        if (line === life.shown) return;
        life.shown = line;
        if (realFn("pluginState")) N.pluginState(p.name, line);
    }
    // The steps that undo a start. A step that is cut off is done again at most `tries - 1` times: never a stop() of the plugin's.
    const undoOf = (p, joined) => [
        { where: joined || lifeOf(p).cut ? "stop" : "", tries: 1, run: () => p.stop?.() },
        ...(joined ? [() => retireMessageActions(p), ...[...pluginHooks].filter(h => h.stop).map(h => () => h.stop(p))]
            : [() => globalThis.__cinder.dropNotices?.(p.name)]).map(run => ({ where: "stop hook", tries: 2, run })),   // (@api/Notices)
    ];
    function startPlugin(p) {
        const life = lifeOf(p), { name } = p;
        if (life.state !== "off") return;
        stopping.delete(name); unreadHeld.delete(name);
        Object.assign(life, { offs: offsOf(name), run: ++startSeq, why: "", cut: "", said: "" });
        globalThis.__cinder.currentPlugin = name;
        moveTo(p, "starting");
        try { startLater(p, runAs(name, p.start ?? noop, p)); } catch (e) { life.why = "failed to start"; report(`${name} start`, e); }
        globalThis.__cinder.currentPlugin = undefined;
        if (life.why) {
            // As Vencord: a plugin whose start() threw is not started (no hooks, no handlers). Its
            // stop() undoes what start() did before it threw, and the timers start() left are
            // cleared as on any stop. Not tried again until it is turned off and on.
            life.undo = undoOf(p, false);
            return finish(p);
        }
        moveTo(p, "joining");
        for (const h of pluginHooks) try { if (h.start) runAs(name, h.start, h, p); } catch (e) { report(`${name} start hook`, e); }
        moveTo(p, "running");
        console.info(`plugin ${name} started`);
        downCleared(p);
        showState(p);
        noteGuarded();
    }
    // What start() returned can still fail. It counts only for the start that it came from.
    function startLater(p, promise) {
        if (!promise || typeof promise.catch !== "function") return;
        const life = lifeOf(p), { run } = life;
        promise.catch(e => {
            if (!p.started || life.run !== run) return console.error(`${p.name} start:`, e);
            report(`${p.name} start`, e, p.name);
            life.said = "Its start ended with an error, so part of it may not work. Switch it off and on to try again";
            showState(p);
        });
    }
    // To "off", from wherever it is.
    function stopPlugin(p) {
        const life = lifeOf(p);
        stopping.delete(p.name); unreadHeld.delete(p.name);
        if (isBusy(p)) return;
        life.again = false; life.why = "";
        if (life.state === "running") life.undo = undoOf(p, true);
        else if (life.state !== "cut") {
            if (life.state === "off") return;
            moveTo(p, "off");
            life.said = "";
            return p.cinderDown ? downCleared(p) : showState(p);
        }
        finish(p);
    }
    // After stop(), the plugin's timers that were running before it are cleared: an interval the
    // plugin forgot to clear no longer runs once it is off. Timers its stop() (or a stop hook)
    // sets are kept, so a cleanup it schedules still runs (but sets no further timer: see isOff).
    // Cleared timers are counted in the log line ("left 2 timer(s) running, cleared"), which
    // points at a plugin whose stop() forgets them.
    // Undoes what is left of a start, and then the plugin is off or has failed.
    function finish(p) {
        const life = lifeOf(p), { name } = p, left = timersOf(name);
        moveTo(p, "stopping");
        for (let step; (step = life.undo[0]); life.undo.shift()) {
            if (step.tries-- > 0) try { runAs(name, step.run); } catch (e) { if (step.where) report(`${name} ${step.where}`, e); }
        }
        let n = 0;
        for (const id of left) if (timers.delete(id)) n++;
        if (life.cut) {   // (its stop() may not have come to what it takes away itself)
            // What its file registered while it loaded stays. (life.file: this can be cut off too, and is done again then)
            life.file ??= fileOf.get(name);
            fileOf.delete(name);
            takeOut(name, true);
            if (life.file) fileOf.set(name, life.file);
            life.file = undefined;
            globalThis.__cinder.refreshSettingComponents?.(name);
        }
        const on = isEnabled(p) && life.offs === offsOf(name);
        if (!life.why || !on) {
            life.said = life.cut === "stop" ? "It took too long to stop, so Cinder ended it. If something of it is still there, restart Discord" : "";
            moveTo(p, "off");
            console.info(`plugin ${name} stopped` + (n ? `; it left ${n} timer(s) running, cleared` : ""));
        } else if (life.cut && protects(name) && !life.again) {
            life.again = true;
            moveTo(p, "off");   // (cutOff's timer starts it again)
            console.warn(`plugin ${name}: started again`);
        } else {
            life.said = `Not running: it ${life.why}. Switch it off and on to try again`;
            moveTo(p, "failed");
            console.warn(`plugin ${name} ${life.why}`);
            if (life.cut && protects(name) && realFn("toast"))
                try { N.toast(`${shownName(name)} ${life.why}, so it doesn't protect ${protects(name)} yet. Switch it off and on.`, "failure"); } catch { }
            downNotice(p, life.why);   // (only for one that protects something)
        }
        showState(p);
        noteGuarded();
    }
    // afterInterrupt: p was cut off in its start or its stop. The timer first: cut off in here, the next afterInterrupt still
    // finds p where it was and does this again.
    function cutOff(p) {
        const life = lifeOf(p), start = life.state !== "stopping";
        console.warn(`plugin ${p.name}: its ${start ? "start" : "stop"} was cut off by the time budget`);
        addTimer(() => {
            if (life.state !== "cut") return;
            finish(p);
            globalThis.__cinder.syncOne(p.name);
        }, 0, false, [], null);
        if (start) {
            life.why = "couldn't start in time";
            life.cut = "start";
            life.undo = undoOf(p, life.state === "joining");
        } else {
            life.cut ||= "stop";
            if (life.why) life.again = true;   // (a start that can't even be undone in time isn't tried again)
        }
        moveTo(p, "cut");
        noteGuarded();   // (what it protects is held back meanwhile: down())
    }

    // ---- keybinds --------------------------------------------------------------------------------
    // definePlugin({ keybinds: [{ key: "ArrowUp", ctrl: true }], onKeyDown(e) {...} }): Cinder's stand-in
    // for the document keydown listeners Vencord plugins add. Phoenix has no DOM to listen on, so a
    // plugin names its combos up front; core/links.cpp swallows them in Phoenix's window (Vencord's
    // preventDefault) and onKeyDown gets a KeyboardEvent-like object. Windows only for now.
    // Modifiers: ctrl, shift, alt, meta (Cmd on macOS, the Windows key on Windows), and primary: the
    // platform's main shortcut key, Cmd on macOS and Ctrl elsewhere (cinder/keys primaryKey(e) for
    // the event). mods bits: 1 ctrl, 2 shift, 4 alt, 8 meta.
    const VK_NAMES = { 8: "Backspace", 9: "Tab", 13: "Enter", 27: "Escape", 32: " ", 33: "PageUp", 34: "PageDown", 35: "End", 36: "Home",
        37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown", 45: "Insert", 46: "Delete" };
    const NAME_VK = { space: 32, esc: 27 };
    for (const [vk, n] of Object.entries(VK_NAMES)) NAME_VK[n.toLowerCase()] = +vk;
    function keyVk(key) {
        if (typeof key !== "string" || !key) return -1;
        const k = key.toLowerCase();
        if (k in NAME_VK) return NAME_VK[k];
        if (/^f([1-9]|1\d|2[0-4])$/.test(k)) return 111 + +k.slice(1);
        if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
        return -1;
    }
    // The one place that says which key "primary" is: the keybinds below, cinder/keys primaryKey(e)
    // and its name PRIMARY_KEY all ask this, so what a setting says and what works can't differ.
    const primaryIsCmd = () => hostPlatform() === "macos";
    function keybindCombos(p) {
        const out = [];
        for (const b of Array.isArray(p.keybinds) ? p.keybinds : []) {
            const vk = keyVk(b?.key);
            if (vk < 0) { report(`${p.name} keybinds`, mistake(`unknown key ${JSON.stringify(b?.key)}`)); continue; }
            const mac = primaryIsCmd();
            const ctrl = b.ctrl || (b.primary && !mac), meta = b.meta || (b.primary && mac);
            out.push([vk, (ctrl ? 1 : 0) | (b.shift ? 2 : 0) | (b.alt ? 4 : 0) | (meta ? 8 : 0)]);
        }
        return out;
    }
    // A plugin whose keys only start a reply or edit (keybindsNeedMessageClicks: true) leaves them to
    // Phoenix on builds where those can't run (__native.messageClicksOn() false), logged once. That
    // can also happen later (message clicks turn off after a fault): its keys are given back then.
    const releaseKeys = p => { for (const [vk, m] of p.keybindCombos ?? []) N.keyWant?.(vk, m, false); p.keybindCombos = undefined; };
    const clicksOff = p => fieldOf(p, "keybindsNeedMessageClicks") && N.messageClicksOn?.() === false;
    // The keypress whose reply/edit may still be waiting to run (natively, after a jump settles):
    // dropped if the channel changes or a plugin that queued it stops first.
    let pendingKeyCmds = null;   // { channelId, owners: Set of plugin names }
    const dropKeyCmds = why => {
        if (!pendingKeyCmds) return;
        pendingKeyCmds = null;
        if (N.dropKeyCommands?.()) N.log("info", `keybind: queued reply/edit dropped (${why})`);
    };
    pluginHooks.add({
        start(p) {
            if (!p.keybinds) return;
            if (clicksOff(p)) {
                console.info(`[${p.name}] keybinds left to Phoenix: message clicks are off on this build, so replies and edits can't start`);
                return;
            }
            for (const [vk, m] of (p.keybindCombos = keybindCombos(p))) N.keyWant?.(vk, m, true);
        },
        stop(p) {
            releaseKeys(p);
            if (pendingKeyCmds?.owners.has(p.name)) dropKeyCmds(`${p.name} stopped`);
        },
    });
    // core/links.cpp -> core/js.cpp: a wanted combo was pressed (and swallowed).
    function keyDown(vk, mods, repeat) {
        vk = +vk; mods = +mods;
        const named = VK_NAMES[vk] ?? (vk >= 112 && vk <= 135 ? `F${vk - 111}` : String.fromCharCode(vk));
        const key = /^[A-Z]$/.test(named) && !(mods & 2) ? named.toLowerCase() : named;
        const code = /^[A-Z]$/.test(named) ? `Key${named}` : /^[0-9]$/.test(named) ? `Digit${named}` : named === " " ? "Space" : named;
        // Commands for Phoenix (reply/edit, see queueUiCommand) queued while the handlers run are
        // returned as messageClick's are; "" = none.
        const cmds = [];
        const owners = new Set();
        uiQueue = cmds;
        uiNavigated = false;
        try {
            for (const p of plugins) {
                if (!p.started || !p.keybindCombos?.some(([v, m]) => v === vk && m === mods)) continue;
                if (clicksOff(p)) {
                    // This press is lost (already taken from Phoenix); the next ones go to Phoenix.
                    releaseKeys(p);
                    console.info(`[${p.name}] keybinds given back to Phoenix: message clicks turned off, so replies and edits can't start`);
                    continue;
                }
                const before = cmds.length;
                const e = {
                    type: "keydown", key, code, keyCode: vk, which: vk,
                    ctrlKey: !!(mods & 1), shiftKey: !!(mods & 2), altKey: !!(mods & 4), metaKey: !!(mods & 8),
                    repeat: repeat === true || repeat === "1", defaultPrevented: true, preventDefault() {}, stopPropagation() {},
                };
                try {
                    const r = p.onKeyDown ? runAs(p.name, p.onKeyDown, p, e) : undefined;
                    if (r && typeof r.catch === "function") r.catch(err => report(`${p.name} onKeyDown`, err, p.name));
                } catch (err) { report(`${p.name} onKeyDown`, err); }
                if (cmds.length > before) owners.add(p.name);
            }
        } finally {
            uiQueue = null;
        }
        // These replace any still waiting (ui/click_actions.cpp keeps one keypress's).
        if (cmds.length) pendingKeyCmds = { channelId: globalThis.__cinder.selectedChannel?.() ?? null, owners };
        // A jump opened in the same keypress: the commands wait for it to settle (ui/click_actions.cpp).
        return cmds.length ? JSON.stringify(uiNavigated ? { cmds, settle: UI_SETTLE_MS } : { cmds }) : "";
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
            // The payload's own `type` (normal 0 / burst 1) is Flux's `reactionType`.
            case "MESSAGE_REACTION_ADD": case "MESSAGE_REACTION_REMOVE":
                return {
                    type, channelId: d.channel_id, messageId: d.message_id, guildId: d.guild_id, userId: d.user_id, emoji: d.emoji,
                    optimistic: false, burst: !!d.burst, reactionType: d.type ?? (d.burst ? 1 : 0), colors: d.burst_colors, messageAuthorId: d.message_author_id,
                };
            // Discord's Flux wraps these payloads (relationshipNotifier destructures them so); the
            // relationship's and channel's own `type` stay inside the wrapper.
            case "RELATIONSHIP_ADD": case "RELATIONSHIP_UPDATE": case "RELATIONSHIP_REMOVE":
                return { type, relationship: camel(d) };
            case "GUILD_DELETE":
                return { type, guild: { id: d.id, unavailable: d.unavailable } };
            case "CHANNEL_DELETE":
                return { type, channel: d };
            default:
                // `type` last: a payload's own `type` (a channel's, say) must not replace the event name.
                return { ...camel(d), type };
        }
    }
    const fluxListeners = new Map();   // FluxDispatcher.subscribe(type, fn)
    const messageClickListeners = new Set();   // @api/MessageEvents addMessageClickListener
    const httpInterceptors = new Map();      // addHttpInterceptor("req:POST /route" | "res:GET /route", fn)
    const gatewayInterceptors = new Map();   // addGatewayInterceptor(type, fn); "send:<op>" for outgoing
    // Gateway opcodes the client sends (plugin `gatewaySend` keys may use these names or numbers).
    const GatewayOpcodes = {
        HEARTBEAT: 1, IDENTIFY: 2, PRESENCE_UPDATE: 3, VOICE_STATE_UPDATE: 4, VOICE_SERVER_PING: 5, RESUME: 6,
        REQUEST_GUILD_MEMBERS: 8, CALL_CONNECT: 13, GUILD_SUBSCRIPTIONS: 14, LOBBY_CONNECT: 15, LOBBY_DISCONNECT: 16,
        LOBBY_VOICE_STATES_UPDATE: 17, STREAM_CREATE: 18, STREAM_DELETE: 19, STREAM_WATCH: 20, STREAM_PING: 21,
        STREAM_SET_PAUSED: 22, REQUEST_GUILD_APPLICATION_COMMANDS: 24, EMBEDDED_ACTIVITY_LAUNCH: 25,
        EMBEDDED_ACTIVITY_CLOSE: 26, EMBEDDED_ACTIVITY_UPDATE: 27, REQUEST_FORUM_UNREADS: 28, REMOTE_COMMAND: 29,
        GET_DELETED_ENTITY_IDS_NOT_MATCHING_HASH: 30, REQUEST_SOUNDBOARD_SOUNDS: 31, SPEED_TEST_CREATE: 32,
        SPEED_TEST_DELETE: 33, REQUEST_LAST_MESSAGES: 34, SEARCH_RECENT_MEMBERS: 35, REQUEST_CHANNEL_STATUSES: 36,
        GUILD_SUBSCRIPTIONS_BULK: 37, GUILD_CHANNELS_RESYNC: 38, REQUEST_CHANNEL_MEMBER_COUNT: 39,
        QOS_HEARTBEAT: 40, UPDATE_TIME_SPENT_SESSION_ID: 41,
    };
    const sendKey = k => "send:" + (/^\d+$/.test(k) ? k : GatewayOpcodes[k]);
    // What gatewaySend handlers see as d.token (IDENTIFY, RESUME). The desktop core has put it there
    // already (core/token_guard.h), so the token isn't in this engine at all. What intercept does with
    // it is for a host that hands over the whole frame.
    const TOKEN_HIDDEN = "[token hidden by Cinder]";
    // Whether what a plugin made of IDENTIFY or a presence update (d) still is one, as Discord's own (came, as text) was.
    function readablePresence(type, d, came) {
        const plain = x => !!x && typeof x === "object" && !Array.isArray(x);
        const ok = p => plain(p) && typeof p.status === "string" && (p.activities === undefined || Array.isArray(p.activities));
        if (type === "send:3") return ok(d) || !ok(JSON.parse(came)) && plain(d);
        return plain(d) && typeof d.token === typeof JSON.parse(came).token && (ok(d.presence) || !ok(JSON.parse(came).presence));
    }
    const PRESENCE_SENDS = new Set(["send:2", "send:3"]);
    const guardsSend = (p, type) => !!protects(p.name) && isEnabled(p) && !!handlerOf(p, "gatewaySend", type);
    let heldTold = false;
    const BIG_FRAME = 1 << 19;   // characters
    let cutHandler = null;   // the plugin that ran when a call was cut off, until the next frame (interceptAgain)
    let wholeAnswer = null;   // the whole text of the answer given as "PARTS", until partsDone
    // A handler that changed little of a big event can say what: onlyChanged([["user"], ["guilds", 3, "name"]]) as its answer
    // stands for d with these places changed. Writing a whole READY anew is the longest part of its rewrite.
    const changesOf = new WeakMap();   // that answer -> its places
    function onlyChanged(places) {
        const answer = Object.freeze({});
        changesOf.set(answer, places);
        return answer;
    }
    // These places with what is there now: "PARTS[place,value,place,value,...]" (core/json_parts.h). "" when one isn't there.
    // One that a plugin added isn't in Discord's text: the core says so then (partsDone).
    function partsText(d, places) {
        const list = new Map();
        for (const place of places) {
            let value = d;
            for (const key of place) value = value?.[key];
            const text = JSON.stringify(value);
            if (text === undefined) return "";
            list.set(JSON.stringify(["d", ...place]), text);
        }
        return list.size ? `PARTS[${Array.from(list, ([place, text]) => `${place},${text}`).join(",")}]` : "";
    }
    // A payload as text. Throws for one that has none: a circle, a BigInt, a function.
    function sendable(d) {
        const text = JSON.stringify(d);
        if (text === undefined) throw new TypeError("the payload can't be sent");
        return text;
    }
    const sendHandler = (p, type) => {
        if (!p.gatewaySend) return undefined;
        for (const k of Object.keys(p.gatewaySend)) if (sendKey(k) === type) return p.gatewaySend[k];
    };
    // A plugin's fields are its own code: reading one can throw. handlerOf() then says it in the log, once, and gives a
    // protecting plugin a handler that fails for what the field may be about (heldKeys), so that is held back like after any
    // failure and names the plugin. Of another plugin's field nothing is left.
    const unreadTold = new Set();
    const unreadHeld = new Set();   // names of the plugins that got it since their start (protectFailed says so)
    const unreadHandler = () => { throw mistake("its handlers can't be read"); };
    // key: "req:POST /route", "block:POST /route", "url:GET /route", "send:3"
    function handlerOf(p, field, key) {
        try { return field === "gatewaySend" ? sendHandler(p, key) : p[field]?.[key.slice(key.indexOf(":") + 1)]; } catch (e) {
            tellUnread(p, field, e);
            if (field === "flux" || field === "gateway") missesEvents(p);
            if (!protects(p.name) || !heldKeys(p, field).includes(key)) return undefined;
            unreadHeld.add(p.name);
            return unreadHandler;
        }
    }
    function tellUnread(p, field, e) {
        const id = `${p.name} ${field}`;
        if (!unreadTold.has(id)) { unreadTold.add(id); report(`${p.name}: its ${field} can't be read`, e); }
    }
    // A protecting plugin that runs and gets no events any more: what it knows may be out of date, so its checks say
    // nothing. It is stopped (from the next turn: this can be in the middle of an event), and as it is on, what it
    // checks is held back as for one that couldn't be described (syncOne).
    const stopping = new Set();   // names (unread doesn't say it: describe() may have found the same before)
    function missesEvents(p) {
        if (!p.started || !protects(p.name) || stopping.has(p.name)) return;
        unread.add(p.name);
        stopping.add(p.name);
        addTimer(() => {
            if (!stopping.has(p.name)) return;   // stopped meanwhile (and maybe started again)
            stopPlugin(p);
            globalThis.__cinder.syncOne(p.name);
        }, 0, false, [], null);
    }
    // Any other field: undefined when it can't be read. can(): the plugin runs and has this function. Every place that asks
    // all plugins reads their fields with these or handlerOf(), else one plugin would stop it for the others.
    const fieldOf = (p, field) => { try { return p[field]; } catch (e) { tellUnread(p, field, e); return undefined; } };
    const can = (p, field) => !!p.started && typeof fieldOf(p, field) === "function";
    // A pre-send or pre-edit listener given as a field: a protecting plugin's that can't be read fails, which stops the message.
    const listenerOf = (p, field) => {
        try { return p[field] ? p[field].bind(p) : null; } catch (e) {
            tellUnread(p, field, e);
            if (!protects(p.name)) return null;
            unreadHeld.add(p.name);
            return () => unreadHandler();   // (one of its own: a listener is claimed by its plugin)
        }
    };
    const refusables = p => { try { return Array.isArray(p.httpRefusable) ? p.httpRefusable.map(r => "req:" + r) : []; } catch { return []; } };
    // What a protecting plugin holds back when a field can't be read: what a user writes, their files' names, and what others
    // see of them. Not everything: Discord wouldn't work without the rest.
    const heldKeys = (p, field) => field === "gatewaySend" ? [...PRESENCE_SENDS] : field === "httpRequest" ? [...STOPPABLE, SLOT_KEY, ...refusables(p)]
        : field === "httpBlock" ? ["block:POST /channels/:id/typing", "block:POST /science"] : [];
    // The keys of a field with handlers, as the core knows them.
    const FIELD_KEYS = { gateway: k => k, gatewaySend: sendKey, httpRequest: k => "req:" + k, httpResponse: k => "res:" + k, httpBlock: k => "block:" + k, httpUrl: k => "url:" + k };
    function keysOf(p, field) {
        try { return Object.keys(p[field] ?? {}).map(FIELD_KEYS[field]).filter(k => k !== "send:undefined"); } catch { return heldKeys(p, field); }
    }

    // ---- context menus ----------------------------------------------------------------------------
    const MENU_ITEM = Symbol("MenuItem");
    const el = (kind, props) => ({ $$typeof: MENU_ITEM, type: kind, props: props ?? {} });
    const Menu = {
        // <Menu.Menu navId=...> around a menu's items (ContextMenuApi.openContextMenu); its children are the items
        Menu: p => el("Menu", p),
        MenuItem: p => el("MenuItem", p),
        MenuCheckboxItem: p => el("MenuCheckboxItem", p),
        MenuRadioItem: p => el("MenuRadioItem", p),
        MenuControlItem: p => el("MenuControlItem", p),
        MenuSliderControl: p => el("MenuSliderControl", p),
        MenuGroup: p => el("MenuGroup", p),
        MenuSeparator: p => el("MenuSeparator", p),
    };
    // React hooks for components drawn in Phoenix's UI (cinder/ui.js). A component's hook state is
    // kept by its slot and by how many components of its name came before it in that render (React
    // keys by tree position; Cinder calls components while the element tree is built, so the call
    // order stands in for the position). A state change renders the slots again. Outside a slot
    // render (no scope) the hooks hold no state, as before.
    const hookStore = new Map();   // key -> { scope, hooks: [] }
    let hookScope = null;          // { prefix, counts: Map<name, n>, seen: Set<key>, effects: [] }
    let hookCur = null;            // { rec, i } of the component being called
    const noop = () => { };
    function callComponent(type, props) {
        if (!hookScope) return type(props);
        const name = type.displayName || type.name || "c";
        const n = hookScope.counts.get(name) ?? 0;
        hookScope.counts.set(name, n + 1);
        const key = hookScope.prefix + name + "#" + n;
        let rec = hookStore.get(key);
        if (!rec) hookStore.set(key, rec = { scope: hookScope.prefix, hooks: [] });
        hookScope.seen.add(key);
        const prev = hookCur;
        hookCur = { rec, i: 0 };
        try { return type(props); } finally { hookCur = prev; }
    }
    function dropHooks(rec) {
        for (const hk of rec.hooks) if (typeof hk?.cleanup === "function") try { runAs(hk.owner, hk.cleanup); } catch (e) { report("hooks", e); }
    }
    // Runs fn (a slot render) with hooks scoped to prefix; components of the slot not drawn this
    // time are unmounted (their effects cleaned up).
    function withHooks(prefix, fn) {
        const prev = hookScope;
        const scope = hookScope = { prefix, counts: new Map(), seen: new Set(), effects: [] };
        try { return fn(); } finally {
            hookScope = prev;
            for (const [key, rec] of hookStore) {
                if (rec.scope !== prefix || scope.seen.has(key)) continue;
                dropHooks(rec);
                hookStore.delete(key);
            }
            // Effects run after the render, under the owner of the component that asked for them.
            for (const [hk, effect, o] of scope.effects) {
                if (typeof hk.cleanup === "function") try { runAs(hk.owner, hk.cleanup); } catch (e) { report("hooks", e); }
                hk.owner = o;
                try { hk.cleanup = runAs(o, effect); } catch (e) { report("hooks", e); hk.cleanup = undefined; }
            }
        }
    }
    function dropHookScope(prefix) {
        for (const [key, rec] of hookStore) if (rec.scope.startsWith(prefix)) { dropHooks(rec); hookStore.delete(key); }
    }
    const hookSlot = init => {
        if (!hookCur) return null;
        const { rec } = hookCur, i = hookCur.i++;
        if (!(i in rec.hooks)) rec.hooks[i] = init();
        return rec.hooks[i];
    };
    const depsChanged = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
    function useState(init) {
        const hk = hookSlot(() => ({ v: typeof init === "function" ? init() : init }));
        if (!hk) return [typeof init === "function" ? init() : init, noop];
        hk.set ??= v => {
            const nv = typeof v === "function" ? v(hk.v) : v;
            if (Object.is(nv, hk.v)) return;
            hk.v = nv;
            globalThis.__cinder.uiSchedule?.(true);
        };
        return [hk.v, hk.set];
    }
    function useReducer(reducer, arg, init) {
        const [s, set] = useState(() => init ? init(arg) : arg);
        return [s, a => set(prev => reducer(prev, a))];
    }
    function useRef(init) { return hookSlot(() => ({ current: init })) ?? { current: init }; }
    function useMemo(f, deps) {
        const hk = hookSlot(() => ({}));
        if (!hk) return f();
        if (!("v" in hk) || depsChanged(hk.deps, deps)) { hk.v = f(); hk.deps = deps; }
        return hk.v;
    }
    const useCallback = (f, deps) => useMemo(() => f, deps);
    function useEffect(effect, deps) {
        const hk = hookSlot(() => ({}));
        if (!hk || !hookScope) return;
        if (hk.ran && !depsChanged(hk.deps, deps)) return;
        hk.ran = true;
        hk.deps = deps;
        hookScope.effects.push([hk, effect, owner]);
    }

    // JSX factory (esbuild --jsx-factory=Cinder.h): components are plain functions of props.
    function h(type, props, ...children) {
        props = { ...(props ?? {}) };
        if (children.length) props.children = children.length === 1 ? children[0] : children;
        return typeof type === "function" ? callComponent(type, props) : el(String(type), props);
    }
    const Fragment = p => p?.children ?? null;

    const menuPatches = new Map();   // navId -> Set<{plugin, fn}>
    function addContextMenuPatch(navId, fn, plugin) {
        // Patches belong to the plugin whose start() adds them; one added elsewhere (at import, or
        // later from a callback) has no plugin, and the menus never ask for it.
        if (!plugin) console.warn(`[Cinder] addContextMenuPatch(${JSON.stringify(navId)}) outside a plugin's start(): it is not used. Add it in start(), or use contextMenus in definePlugin`);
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
    // A plugin hides one of Discord's rows by taking it out of its group. These stay whatever it does:
    // reporting, copying an id, and all that is about safety or blocked users. The words cover rows that
    // Discord may add later.
    const mayHideRow = id => !/(^|-)(report|copy-id|block|blocked|unblock|ignore|ignored|unignore|safety)(-|$)/.test(id);
    const actions = new Map();   // "<plugin>\0<id>" -> { fn, owner }: action of the last built menu
    let uiQueue = null;          // commands for Phoenix while a message click or keybind is handled
    let uiNavigated = false;     // a keybind handler opened a jump (MessageActions.jumpToMessage)
    const UI_SETTLE_MS = 400;
    const decorationsFactories = new Map();   // @api/MessageDecorations
    const memberListDecorators = new Map();   // @api/MemberListDecorators: id -> { render, onlyIn }
    let iconTips = 0;   // > 0 while a member list decorator's text is read: its icons keep their Tooltip's text
    // Whether a plugin that is on shows something at names in lists or at the time or author of messages.
    const drawsRows = p => ["renderMemberListDecorator", "renderMessageDecoration", "messageAuthorName", "listUserName"].some(f => can(p, f));
    const decorates = () => memberListDecorators.size > 0 || decorationsFactories.size > 0 || plugins.some(drawsRows);

    // Registration through the two APIs above already invalidates cached rows. A hook on
    // definePlugin does not go through either API. Remember it until stop, even if stop()
    // removes the hook before we can ask again.
    // userColor counts here too: it colours names in the member list, and nothing else tells the list.
    const changesRows = p => drawsRows(p) || can(p, "userColor");
    const rowPlugins = new WeakSet();
    pluginHooks.add({
        start(p) {
            if (!changesRows(p)) return;
            rowPlugins.add(p);
            N.decorationsChanged?.();
        },
        stop(p) {
            if (rowPlugins.delete(p)) N.decorationsChanged?.();
        },
    });
    function redrawPluginRows(name) {
        if (!rowPlugins.has(byName.get(name))) return false;
        N.decorationsChanged?.();
        return true;
    }
    // Whose DM it is; a group is not one user's.
    const dmUser = channel => channel?.type === 1 ? channel.recipients?.[0] : undefined;
    // Every member list decorator for a row (props.type "guild" or "dm"), as text joined by " · ".
    function decorate(props) {
        if (!memberListDecorators.size && !plugins.some(p => can(p, "renderMemberListDecorator"))) return "";
        const parts = [];
        const add = (who, fn, o) => {
            iconTips++;
            try { const t = runAs(o, () => trimText(textOf(fn(props)))); if (t) parts.push(t); } catch (e) { report(`${who} member list decorator`, e); } finally { iconTips--; }
        };
        const skip = props.type === "dm" ? "guilds" : "dms";
        for (const [key, { render, onlyIn }] of memberListDecorators) if (onlyIn !== skip) add(key, render, ownerOf(render));
        for (const p of plugins) if (can(p, "renderMemberListDecorator")) add(p.name, q => p.renderMemberListDecorator(q), p.name);
        return parts.join("  ·  ");
    }

    // Icons in text: an <svg> element (or Cinder's PhoenixIcon) becomes a marker that the native
    // side draws as that icon where the text is painted (core/inline_icons.cpp).
    const SVG_CAMEL = new Set(["viewBox", "preserveAspectRatio", "gradientUnits", "gradientTransform", "patternUnits",
        "patternContentUnits", "patternTransform", "clipPathUnits", "maskUnits", "maskContentUnits", "spreadMethod"]);
    const escAttr = v => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    // inMask: inside a <mask>, whose colours (white shows, black hides) must stay as they are.
    function svgMarkup(node, root, inMask = false) {
        if (node == null || node === false || node === true) return "";
        if (typeof node === "string" || typeof node === "number") return escAttr(node);
        if (Array.isArray(node)) return node.map(n => svgMarkup(n, false, inMask)).join("");
        if (typeof node !== "object") return "";
        const p = node.props ?? {};
        if (typeof node.type === "function") { try { return svgMarkup(node.type(p), root, inMask); } catch { return ""; } }
        if (typeof node.type !== "string") return svgMarkup(p.children, false, inMask);
        const mask = inMask || node.type === "mask";
        let attrs = root ? ' xmlns="http://www.w3.org/2000/svg"' : "";
        for (const [k, v] of Object.entries(p)) {
            if (k === "children" || k === "key" || k === "ref" || k === "className" || k === "style" || k === "xmlns"
                || k.startsWith("on") || k.startsWith("aria") || k === "data-cinder-tip" || v == null || v === false || typeof v === "function" || typeof v === "object") continue;
            const name = SVG_CAMEL.has(k) ? k : k.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
            // Icons are drawn as one-colour masks: any paint but "none" just marks the shape.
            const val = !mask && (name === "fill" || name === "stroke") && v !== "none" && v !== "transparent" ? "#000" : v;
            attrs += ` ${name}="${escAttr(val)}"`;
        }
        return `<${node.type}${attrs}>${svgMarkup(p.children, false, mask)}</${node.type}>`;
    }
    // Discord's CSS colour variables plugins use, as a dark theme has them: where the theme on screen can't be
    // asked (N.themeColor: macOS, a build it isn't found on), and for names it doesn't have.
    const CSS_VARS = {
        "--text-normal": "#dbdee1", "--text-default": "#dbdee1", "--text-muted": "#949ba4", "--text-link": "#00a8fc",
        "--header-primary": "#f2f3f5", "--header-secondary": "#b5bac1", "--interactive-normal": "#b5bac1",
        "--interactive-hover": "#dbdee1", "--interactive-active": "#ffffff", "--interactive-muted": "#4e5058",
        "--text-danger": "#fa777c", "--status-danger": "#da373c", "--status-positive": "#23a55a", "--status-warning": "#f0b232",
        "--brand-500": "#5865f2", "--brand-experiment": "#5865f2", "--white-500": "#ffffff",
        "--background-primary": "#313338", "--background-secondary": "#2b2d31", "--background-secondary-alt": "#232428",
        "--background-tertiary": "#1e1f22", "--modal-background": "#313338", "--background-modifier-accent": "#3f4147",
    };
    const themeColors = new Map();   // "--text-muted" -> its colour in the theme on screen, or null; until that changes
    function themeColor(name) {
        let c = themeColors.get(name);
        if (c === undefined) themeColors.set(name, c = N.themeColor?.(name.slice(2)) ?? null);
        return c;
    }
    const colors = new Map();   // what parseColor gave: the same few again and again, for every element of every slot
    // From the native side: another theme, or other colours in it. Elements are described again (cinder/ui.js); icons in
    // texts follow on their own (iconMarker's last argument).
    function themeChanged() {
        themeColors.clear();
        colors.clear();
        globalThis.__cinder.uiSchedule?.(true);
    }
    const CSS_VAR = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/;
    // "#rgb", "#rrggbb", "#rrggbbaa", "rgb(a)(...)", "var(--text-muted, #949ba4)" -> 0xRRGGBBAA; anything else
    // (currentColor, a variable nobody knows) -> 0, the text's own colour.
    // themed false: what a variable is where the theme isn't known.
    function parseColor(c, themed = true) {
        if (typeof c === "number") return c >>> 0;
        if (typeof c !== "string") return 0;
        if (!themed) return readColor(c, false);
        let v = colors.get(c);
        if (v === undefined) {
            v = readColor(c, true);
            if (colors.size >= 500) colors.clear();
            if (c.length < 100) colors.set(c, v);   // (a picture as a background is no colour, and long)
        }
        return v;
    }
    function readColor(c, themed) {
        const v = c.trim().match(CSS_VAR);
        if (v) return (themed ? themeColor(v[1]) : null) ?? (CSS_VARS[v[1]] ? parseColor(CSS_VARS[v[1]]) : v[2] ? parseColor(v[2], themed) : 0);
        let m = c.trim().match(/^#([0-9a-f]{3,8})$/i);
        if (m) {
            let h = m[1];
            if (h.length === 3 || h.length === 4) h = [...h].map(x => x + x).join("");
            if (h.length === 6) h += "ff";
            return h.length === 8 ? parseInt(h, 16) >>> 0 : 0;
        }
        m = c.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i);
        if (m) {
            let a = m[4] == null ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
            return ((+m[1] & 255) << 24 | (+m[2] & 255) << 16 | (+m[3] & 255) << 8 | Math.round(a * 255) & 255) >>> 0;
        }
        return 0;
    }
    // An icon's colour for iconMarker: [the colour where the theme isn't known, the theme's name for it or ""].
    // In "var(--mine, var(--text-muted))" that is text-muted when the theme has no --mine.
    function iconColor(c) {
        let name = "";
        for (let v, at = c; typeof at === "string" && (v = at.trim().match(CSS_VAR)); at = v[2]) {
            name ||= v[1];
            if (themeColor(v[1]) !== null) { name = v[1]; break; }
        }
        return [parseColor(c, false), name.slice(2)];
    }
    // An icon inside Discord's Tooltip carries its text (the Tooltip puts it in the icon's props,
    // @webpack/common), shown by Phoenix's native side when the icon is hovered (ui/tooltip.cpp).
    // Member and DM rows have per-icon tooltips. On Windows the message's platform icons
    // also use them. Other decorations still contribute to the time's tooltip.
    // An icon that can't be drawn (no icons in text on this build, or every icon slot used) is
    // shown as its aria-label, unless it is aria-hidden.
    function iconOf(node) {
        const p = node.props ?? {};
        // At most 200 characters, cut between code points (a cut surrogate pair would show as U+FFFD).
        const sink = globalThis.__cinder.tipSink;
        const individual = sink?.iconStart !== undefined;
        const tip = (iconTips || individual) && typeof p["data-cinder-tip"] === "string" ? Array.from(p["data-cinder-tip"].trim()).slice(0, 200).join("") : "";
        // At a message's time Discord's own tooltip, the date, opens above: U+2060, which nobody sees or hears, puts this one below (ui/tooltip.cpp).
        const shown = individual && tip ? "\u2060" + tip : tip;
        let marker = "";
        const [color, theme] = iconColor(node.type === "phoenix-icon" ? p.color : p.fill ?? p.color);
        if (node.type === "phoenix-icon") {
            const name = String(p.name ?? "");
            if (/^[A-Za-z0-9]+$/.test(name)) marker = N.iconMarker?.(`icons/${name}.svg`, "", color, +p.size || 0, shown, theme) ?? "";
        } else {
            const scale = parseFloat(p.style?.scale ?? p.style?.transform?.match?.(/scale\(([\d.]+)\)/)?.[1]) || 1;   // CSS scale
            const size = Math.max(+p.width || 0, +p.height || 0, +p.size || 0) * scale;
            marker = N.iconMarker?.("", svgMarkup(node, true), color, size, shown, theme) ?? "";
        }
        if (marker) {
            // inline_icon_marker_tip adds a selector after the tag only when it has a tooltip
            // slot. Keep missing labels under the time, as well as any from earlier plugins.
            // (U+E0100 to U+E01EF as surrogates: in an expression with the u flag, Node 26 misses such a range before a $.)
            if (individual && sink.iconStart >= 0 && tip && /\u200c\udb40[\udd00-\uddef]\u2009\u2002?$/.test(marker)) {
                const at = sink.indexOf(tip, sink.iconStart);
                if (at >= 0) sink.splice(at, 1);
            }
            // The time's text is so small that an icon as wide as one of its letters has neither its size nor a gap: another half one.
            return wideIcons && marker.endsWith("\u2009") ? marker + "\u2002" : marker;
        }
        const hidden = p["aria-hidden"] === true || p["aria-hidden"] === "true";
        const label = p["aria-label"];
        return spoken = !hidden && (typeof label === "string" || typeof label === "number") ? String(label) : "";
    }
    let wideIcons = false;   // in a message's device icons
    let spoken = "";   // the label that iconOf last gave instead of an icon

    // Labels stand apart from what is next to them, as icons do: "Desktop, Mobile", "12 ms late".
    function joinText(nodes) {
        let out = "", wasLabel = false;
        for (const n of nodes) {
            spoken = "";
            const t = textOf(n), isLabel = t !== "" && t === spoken;
            if (!t) continue;
            if (out && (isLabel || wasLabel) && !/\s$/.test(out) && !/^\s/.test(t)) out += isLabel && wasLabel ? ", " : " ";
            out += t;
            wasLabel = isLabel;
        }
        return out;
    }

    // The text of a rendered element tree (strings, numbers, children of elements; icons as markers).
    function textOf(node) {
        if (node == null || node === false || node === true) return "";
        if (typeof node === "string" || typeof node === "number") return String(node);
        if (Array.isArray(node)) return joinText(node);
        if (typeof node === "object") {
            const p = node.props ?? {};
            if (node.type === "svg" || node.type === "phoenix-icon") return iconOf(node);
            if (typeof node.type === "function") { try { return textOf(node.type(p)); } catch { return ""; } }
            return textOf(p.children);
        }
        return "";
    }
    // trim() would also strip an icon marker's spaces.
    const trimText = s => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

    // Phoenix's menus have no slider rows a plugin can fill: a MenuControlItem holding a
    // MenuSliderControl is listed as its value (a disabled row) and two items that move it a tenth
    // of its range down or up, calling onChange as Discord's slider does when dragged there.
    function sliderOf(p) {
        let ctl = null;
        try { ctl = typeof p.control === "function" ? p.control({}, null) : p.children; } catch (e) { report("MenuControlItem control", e); }
        for (const c of [].concat(ctl ?? [])) if (c?.type === "MenuSliderControl") return c.props ?? {};
        return null;
    }
    function sliderItems(p, s, prefix, disabled) {
        const min = Number(s.minValue ?? 0), max = Number(s.maxValue ?? 100);
        if (!isFinite(min) || !isFinite(max) || max <= min) return [];
        const whole = Number.isInteger(min) && Number.isInteger(max) && max - min >= 10;
        const clamp = v => Math.min(max, Math.max(min, whole ? Math.round(v) : v));
        const value = clamp(isFinite(Number(s.value)) ? Number(s.value) : min);
        const fmt = v => {
            if (typeof s.renderValue === "function") {
                try { const t = trimText(textOf(s.renderValue(v))); if (t) return t; } catch (e) { report("MenuSliderControl renderValue", e); }
            }
            return whole ? String(v) : String(Math.round(v * 100) / 100);
        };
        const step = (max - min) / 10, lo = clamp(value - step), hi = clamp(value + step);
        const label = prefix + (p.label ?? p.id), id = String(p.id).slice(0, 20);
        const change = v => () => { try { s.onChange?.(v); } catch (e) { report(`${p.id} onChange`, e); } };
        return [
            { id: String(p.id), label: `${label}: ${fmt(value)}`, disabled: true },
            { id: `${id}|-`, label: `Lower to ${fmt(lo)}`, disabled: disabled || lo === value, action: change(lo) },
            { id: `${id}|+`, label: `Raise to ${fmt(hi)}`, disabled: disabled || hi === value, action: change(hi) },
        ];
    }

    // Phoenix's menus have no submenus: a submenu's items are listed in its place, labelled
    // "<submenu>: <item>". A disabled submenu disables its items.
    // Each item records the stock item before it in the tree ($after), so the native side can keep
    // it there (Translate spliced right after "copy-text") instead of at the end of the section.
    // rowOf() below tells a phone's sheets which submenus an item is in ($path) and what it is ($type).
    // An item that can't be read is left out; the others stay.
    function collect(children, stock, out, prefix = "", disabled = false, path = []) {
        for (const c of [].concat(children ?? [])) {
            if (c == null || c === false) continue;
            try { collectItem(c, stock, out, prefix, disabled, path); } catch (e) { report("menu item", e); }
        }
    }
    function collectItem(c, stock, out, prefix, disabled, path) {
        if (Array.isArray(c)) { collect(c, stock, out, prefix, disabled, path); return; }
        const p = c.props ?? {};
        if (c.$stock) { stock.add(p.id); out.$after = p.id; return; }
        const place = () => ({ $after: out.$after ?? "", $path: path });
        if (c.type === "MenuControlItem") {
            const s = p.id ? sliderOf(p) : null;
            if (s) out.push(...sliderItems(p, s, prefix, disabled || !!p.disabled).map(it => ({ ...it, freshNavAction: p.freshNavAction, ...place(), $label: it.label.slice(prefix.length) })));
            return;
        }
        if (c.type === "MenuGroup" || (p.children && c.type !== "MenuItem")) { collect(p.children, stock, out, prefix, disabled, path); return; }
        if (c.type === "MenuSeparator" || !p.id) return;
        const off = disabled || !!p.disabled;
        if (p.children) {
            collect(p.children, stock, out, `${prefix}${p.label ?? p.id}: `, off, [...path, { id: String(p.id), label: ownLabel(p), icon: iconName(p.icon), disabled: off }]);
            if (!p.action) return;
        }
        out.push({ ...p, label: prefix + (p.label ?? p.id), disabled: off, ...place(), $label: ownLabel(p), $type: c.type });
    }
    const iconName = icon => typeof icon === "string" ? icon : (icon?.cinderIcon ?? "");
    // Only for rowOf().
    const ownLabel = p => !hostFull() ? undefined
        : (typeof p.label === "object" ? drawStill(() => trimText(textOf(p.label))) : String(p.label ?? "")) || String(p.id);
    // An icon that a plugin draws itself, as SVG text: icon={<svg>...</svg>} or a component that returns one.
    function iconSvg(icon) {
        if (!icon || typeof icon === "string" || icon.cinderIcon) return undefined;
        const find = n => {
            if (Array.isArray(n)) { for (const c of n) { const svg = find(c); if (svg) return svg; } return undefined; }
            if (!n || typeof n !== "object") return undefined;
            if (n.type === "svg") return n;
            return find(typeof n.type === "function" ? n.type(n.props ?? {}) : n.props?.children);
        };
        try { const svg = find(typeof icon === "function" ? h(icon, { width: 24, height: 24 }) : icon); return svg && svgMarkup(svg, true); }
        catch (e) { report("menu icon", e); return undefined; }   // the item stays, without its icon
    }
    // What only a host that draws menus itself gets of an item (a phone: hostFull): its own label, its
    // submenus, its tick, and whether a tap does anything. Phoenix's flat menus have the joined label, and
    // the desktop core gets exactly what it always got. The icon is the plugin's code, so this runs under
    // the owner of the menu.
    const rowOf = it => !hostFull() ? undefined : {
        text: it.$label, path: it.$path, svg: drawStill(() => iconSvg(it.icon)),
        type: it.$type === "MenuCheckboxItem" ? "check" : it.$type === "MenuRadioItem" ? "radio" : undefined,
        checked: it.$type === "MenuCheckboxItem" || it.$type === "MenuRadioItem" ? !!it.checked : undefined,
        plain: typeof it.action !== "function" && !it.phoenixAction || undefined,
    };
    // A menu item's action under its key, with the owner it runs under (the plugin whose menu
    // patch made it) and that plugin's start; a disabled item has none (its click never runs anything).
    // Undefined marks an ordinary action. Null records a menu opened before login.
    const menuLogin = () => globalThis.__cinder.currentLogin?.() ?? null;
    const setAction = (key, it, o, login) => it.disabled ? actions.delete(key) : actions.set(key, { fn: it.action, owner: o, start: startOf(o), login });
    // Whether what a plugin made for a menu still counts: it is on, and hasn't been off since. A menu that was
    // open meanwhile does nothing; the next one has the items of the new start.
    const current = m => !!m && startOf(m.owner) !== 0 && startOf(m.owner) === m.start;
    // An item id as Phoenix keeps it: at most 23 bytes of UTF-8 (inline), cut on a character.
    function cutId(id) {
        let out = "", n = 0;
        for (const ch of id) {
            const c = ch.codePointAt(0), b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
            if (n + b > 23) break;
            out += ch; n += b;
        }
        return out;
    }

    // A queued click on a message menu must not run a newer item's callback.
    // Opt-in actions live only until the next message menu for this plugin.
    const shortLivedActions = new WeakMap();
    let nextMessageAction = 0;
    function retireMessageActions(p) {
        const previous = shortLivedActions.get(p);
        if (!previous) return;
        for (const key of previous) actions.delete(key);
        shortLivedActions.delete(p);
    }

    // One plugin's patches for the message menu of the message getMessage() gives: { hide, add } for the native
    // side, or null. Only a started plugin that has patches asks for the message.
    function messageMenuOf(p, getMessage) {
        if (!p?.started) return null;
        const pluginName = p.name;
        const entries = [...(menuPatches.get("message") ?? [])].filter(e => e.plugin === pluginName);
        const own = handlerOf(p, "contextMenus", "message");
        if (own) entries.push({ plugin: pluginName, fn: own });
        if (!entries.length) return null;
        retireMessageActions(p);
        const message = getMessage();
        const children = STOCK_MESSAGE_GROUPS.map(g => el("MenuGroup", { children: g.map(id => ({ ...el("MenuItem", { id }), $stock: true })) }));
        const props = { message, channel: { id: message.channel_id, guild_id: message.guild_id }, navId: "message" };
        const stock = new Set(), added = [];
        runAs(pluginName, () => {
            for (const e of entries) {
                try { e.fn(children, props); } catch (err) { report(`${pluginName} context menu`, err); }
            }
            collect(children, stock, added);   // a slider's control() is the plugin's too
        });
        const hide = STOCK_MESSAGE_GROUPS.flat().filter(id => !stock.has(id) && mayHideRow(id));
        const reserved = added.some(it => it.freshMessageAction === true)
            ? new Set(added.map(it => cutId(String(it.id)))) : null;
        const login = reserved ? menuLogin() : undefined;
        const held = reserved && N.changesHeld?.();
        const add = added.map(it => {
            // The click comes back with this id, so the action is kept under it. Phoenix gets the item's own id (shown): the
            // menu is built again while it is open, and when an id in it has changed, Phoenix places it again, elsewhere.
            const transient = it.freshMessageAction === true;
            let id = cutId(String(it.id)), shown;
            if (transient) {
                shown = id;
                do { id = "c-action-" + (++nextMessageAction).toString(36); } while (reserved.has(id));
            }
            const key = `${pluginName}\0${id}`;
            if (transient) {
                if (!shortLivedActions.has(p)) shortLivedActions.set(p, new Set());
                shortLivedActions.get(p).add(key);
            }
            // Disable the row itself while the host has more than one account connected.
            if (transient && held) it = { ...it, disabled: true };
            setAction(key, it, pluginName, transient ? login : undefined);
            const icon = iconName(it.icon);
            return { id, shown, label: String(it.label ?? it.id), icon, danger: it.color === "danger", disabled: !!it.disabled, after: it.$after, ...runAs(pluginName, rowOf, undefined, it) };
        });
        return { hide, add };
    }
    function menuMessage(messageJson) {
        const message = JSON.parse(messageJson);
        return message.content === undefined ? globalThis.__cinder.findMessage?.(message.id) ?? message : message;
    }
    function messageMenu(pluginName, messageJson) {
        const menu = messageMenuOf(byName.get(pluginName), () => menuMessage(messageJson));
        return menu && JSON.stringify(menu);
    }
    // The same of every started plugin in one call: JSON [{ plugin, hide, add }]. When the time budget cuts one off,
    // nothing can be caught here and the call has no answer: messageMenusRest() goes on behind that plugin.
    let menuRun = null;   // { at, list }: the plugin being asked, what the ones before it gave
    function messageMenus(messageJson) {
        menuRun = { at: -1, list: [] };
        return messageMenusRest(messageJson);
    }
    function messageMenusRest(messageJson) {
        const run = menuRun;
        if (!run) return null;
        let message;
        const getMessage = () => message ??= menuMessage(messageJson);
        while (++run.at < plugins.length) {
            const p = plugins[run.at];
            try {
                const menu = messageMenuOf(p, getMessage);
                if (menu) run.list.push({ plugin: p.name, ...menu });
            } catch (e) { report(`${p.name} context menu`, e); }
        }
        menuRun = null;
        return JSON.stringify(run.list);
    }

    // Every started plugin's items for a menu Phoenix builds natively without stock ids to hide
    // (user-context, channel-context, gdm-context, guild-context): JSON [{plugin, id, label, icon, danger, disabled}].
    const NAV_ANCHORS = {
        "user-context": props => props.channel ? ["user-profile", "mention", "call", "close-dm"] : ["user-profile", "mention"],
        "gdm-context": () => ["mark-channel-read", "leave-channel"],
    };
    // ContextMenuApi.openContextMenu: the menu is rendered once, kept under its own navId and opened
    // by the native side as a Phoenix menu at the last press on a plugin element, which asks
    // navMenu for its items like any other menu.
    // navIds come from a ring of 8 (one menu is open at a time), so actions and the native side's
    // interned names stay bounded.
    const openMenus = new Map();   // "cinder-open:<n>" -> { tree, owner, start }: rendered menu, who opened it, and in which start
    let openSeq = 0;
    function openContextMenu(event, render) {
        // Opening another menu also retires opt-in clicks in a different slot of the ring.
        for (const open of openMenus.values()) retireNavActions(open.recent);
        const navId = `cinder-open:${openSeq++ % 8}`;
        for (const k of actions.keys()) if (k.startsWith(`Cinder\0${navId}|`)) actions.delete(k);
        let tree;
        try { tree = typeof render === "function" ? render({ onClose() {}, config: { context: "APP" }, context: "APP", target: event?.currentTarget ?? null }) : render; }
        catch (e) { report("openContextMenu", e); return; }
        openMenus.set(navId, { tree, owner, start: startOf(owner), login: menuLogin(), held: !!N.changesHeld?.(), recent: new Set() });
        event?.preventDefault?.();
        event?.stopPropagation?.();
        if (!N.contextMenuOpen?.(navId)) console.warn("[Cinder] openContextMenu: cannot open a menu here (not on this system yet, or no click on a plugin element yet)");
    }

    // Role and search menus always need fresh actions. Elsewhere a plugin opts a
    // row in when its target can change between drawing the menu and the click.
    const transientMenus = new Map([
        "search-result", "dev-context", "user-context", "user-profile-actions", "channel-context",
        "thread-context", "gdm-context", "guild-context", "expression-picker"
    ].map(id => [id, new Set()]));
    let nextNavAction = 0;
    function retireNavActions(recent) {
        if (!recent?.size) return;
        for (const key of recent) actions.delete(key);
        recent.clear();
    }
    function navMenu(navId, a, b) {
        const open = openMenus.get(navId);
        const recent = transientMenus.get(navId) ?? open?.recent;
        retireNavActions(recent);
        // A plugin can open its menu before the native side requests its rows.
        const login = menuLogin();
        const held = N.changesHeld?.() || (open && (open.held || open.login !== login));
        const out = [];
        function append(plugin, owner, added) {
            const all = navId === "search-result" || navId === "dev-context";
            const reserved = recent && !all && added.some(it => it.freshNavAction === true)
                ? new Set(added.map(it => String(it.id))) : null;
            for (let it of added) {
                const fresh = recent && (all || it.freshNavAction === true);
                // The click comes back with this id. Phoenix gets the item's own (shown) in the menus where each item has a click
                // of its own: an open menu is built again and again, and with other ids in it Phoenix places it anew.
                let id = String(it.id), shown;
                if (fresh) {
                    shown = id;
                    do { id = "nav-" + (++nextNavAction).toString(36); } while (reserved?.has(id));
                }
                const key = `${plugin}\0${navId}|${id}`;
                if (fresh) {
                    recent.add(key);
                    if (held) it = { ...it, disabled: true };
                }
                setAction(key, it, owner, fresh ? login : undefined);
                const icon = iconName(it.icon);
                const phoenixAction = it.phoenixAction && typeof it.phoenixAction === "object" ? it.phoenixAction : undefined;
                out.push({ plugin, id, shown, label: String(it.label ?? it.id), icon, danger: it.color === "danger", disabled: !!it.disabled, phoenixAction, ...runAs(owner, rowOf, undefined, it) });
            }
        }
        if (navId.startsWith("cinder-open:")) {
            const stock = new Set(), added = [];
            if (!current(open)) return "[]";   // switched off since it opened
            runAs(open.owner, collect, undefined, open.tree, stock, added);
            append("Cinder", open.owner, added);
            return JSON.stringify(out);
        }
        const base = globalThis.__cinder.navMenuProps?.(navId, a, b) ?? {};
        for (const p of plugins) {
            if (!p.started) continue;
            const entries = [...(menuPatches.get(navId) ?? [])].filter(e => e.plugin === p.name);
            const own = handlerOf(p, "contextMenus", navId);
            if (own) entries.push({ plugin: p.name, fn: own });
            if (!entries.length) continue;
            // Stand-ins for the stock items plugins anchor on (Vencord's ids), not shown.
            const anchors = NAV_ANCHORS[navId]?.(base) ?? [];
            const children = anchors.length ? [el("MenuGroup", { children: anchors.map(id => ({ ...el("MenuItem", { id }), $stock: true })) })] : [];
            const props = { ...base, navId };
            const stock = new Set(), added = [];
            try {   // (what a menu item says is the plugin's code too)
                runAs(p.name, () => {
                    for (const e of entries) {
                        try { e.fn(children, props); } catch (err) { report(`${p.name} context menu`, err); }
                    }
                    collect(children, stock, added);
                });
                append(p.name, p.name, added);
            } catch (e) { report(`${p.name} context menu`, e); }
        }
        return JSON.stringify(out);
    }

    function currentMenuAction(pluginName, id) {
        const a = actions.get(`${pluginName}\0${id}`);
        if (!current(a)) return;   // switched off while the menu was open
        if (a.login !== undefined && (a.login !== menuLogin() || N.changesHeld?.())) return;
        return a;
    }
    function menuAction(pluginName, id) {
        const a = currentMenuAction(pluginName, id);
        if (typeof a?.fn !== "function") return;
        try { reportAsync(runAs(a.owner, a.fn), `${pluginName} menu action ${id}`, a.owner); } catch (e) { report(`${pluginName} menu action ${id}`, e); }
    }

    // Whether a plugin (or shared module) has its own INITIAL_GUILD handler or subscriber.
    function ownsInitialGuild(name) {
        const p = byName.get(name);
        if (p?.started && handlerOf(p, "flux", "INITIAL_GUILD")) return true;
        for (const fn of fluxListeners.get("INITIAL_GUILD") ?? []) if (ownerOf(fn) === name) return true;
        return false;
    }

    // A gateway dispatch (or one a plugin made) for the stores and the plugins' flux handlers.
    function fluxIn(type, frameText) {
        let d;
        try { d = JSON.parse(frameText).d; } catch (e) { return report(`flux ${type}: bad frame`, e); }
        for (const _ of fluxSteps(type, d)) { }
    }
    // Its steps: the stores (READY in many steps: cinder/stores.js storeSteps), then each handler.
    // fed: the stores have had it already (feedEarly), with what they knew before.
    function* fluxSteps(type, d, fed) {
        // Discord's Flux sends voice changes as VOICE_STATE_UPDATES, each with the channel the
        // user was in before (oldChannelId), which the stores no longer know once they are fed.
        const voiceUid = type === "VOICE_STATE_UPDATE" ? d?.user_id ?? d?.member?.user?.id : undefined;
        const oldVoiceChannel = fed ? fed.oldVoiceChannel : voiceUid ? globalThis.__cinder.voiceChannelOf?.(voiceUid, d) : undefined;
        if (!fed) {
            const feed = globalThis.__cinder.storeSteps?.(type, d);
            if (feed) yield* feed;
        }
        yield;
        yield* runFluxSteps(type, () => fluxAction(type, d));
        // Since 2.0.101989 the guild being viewed comes as INITIAL_GUILD (before READY, which then
        // leaves its channels out), where it was a GUILD_CREATE: GUILD_CREATE handlers and
        // subscribers get it as one, unless their plugin handles INITIAL_GUILD itself.
        if (type === "INITIAL_GUILD") yield* runFluxSteps("GUILD_CREATE", () => fluxAction("GUILD_CREATE", d), ownsInitialGuild);
        if (voiceUid) runFlux("VOICE_STATE_UPDATES", () => ({
            type: "VOICE_STATE_UPDATES",
            voiceStates: [{ ...camel(d), userId: voiceUid, channelId: d.channel_id ?? undefined, oldChannelId: oldVoiceChannel ?? undefined }],
        }));
        globalThis.__cinder.uiSchedule?.(false, type, d);
        // Discord's web client dispatches CONNECTION_OPEN once READY is handled.
        if (type === "READY") yield* runFluxSteps("CONNECTION_OPEN", () => ({ type: "CONNECTION_OPEN" }));
    }

    // Gateway events whose store update a gateway rewrite ran ahead of their flux job (core/js_lock.h
    // js_feed_ahead), by the id core/js.cpp gave the job: { d, oldVoiceChannel }, or { bad } when
    // the frame did not parse (reported then).
    const fedEarly = new Map();
    function feedEarly(id, type, frameText) {
        let d;
        try { d = JSON.parse(frameText).d; } catch (e) { fedEarly.set(id, { bad: true }); return report(`flux ${type}: bad frame`, e); }
        const voiceUid = type === "VOICE_STATE_UPDATE" ? d?.user_id ?? d?.member?.user?.id : undefined;
        const fed = { d, oldVoiceChannel: voiceUid ? globalThis.__cinder.voiceChannelOf?.(voiceUid, d) : undefined };
        fedEarly.set(id, fed);
        globalThis.__cinder.storeFeed?.(type, d);
    }

    // A big gateway event handed over in slices by core/js.cpp (core/flux_slices.h): the frame comes
    // in pieces, put back together here, then fluxStep runs fluxSteps a few ms at a time. Between two
    // calls other threads may run JS (a gateway rewrite, a click): they find the stores partly fed.
    let sliced = null;   // { type, stack, root, bad, task }
    const FLUX_STEP_MS = 4;
    const defineOwn = (o, k, v) => Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
    function fluxPiece(op, key, text) {
        const s = sliced;
        if (!s || s.bad) return;
        const top = s.stack[s.stack.length - 1];
        const name = key ? (key.includes("\\") ? JSON.parse(key) : key.slice(1, -1)) : undefined;
        const add = (k, v) => Array.isArray(top) ? top.push(v) : defineOwn(top, k, v);
        try {
            switch (+op) {
                case 0: { const o = JSON.parse(text); for (const k of Object.keys(o)) add(k, o[k]); break; }   // members (as JSON.parse: a key again keeps its place, takes the later value)
                case 1: { for (const v of JSON.parse(text)) top.push(v); break; }   // elements
                case 2: case 3: {   // an object / array opens
                    const c = +op === 2 ? {} : [];
                    if (top === undefined) s.root = c; else add(name, c);
                    s.stack.push(c);
                    break;
                }
                case 4:   // it closes: the frame is complete with the outermost
                    s.stack.pop();
                    if (!s.stack.length) s.task = fluxSteps(s.type, s.root?.d);
                    break;
            }
        } catch (e) { s.bad = true; report(`flux ${s.type}: bad frame`, e); }
    }
    function fluxStep() {
        const s = sliced;
        if (!s?.task) { sliced = null; return ""; }
        const end = N.now() + FLUX_STEP_MS;
        for (;;) {
            let r;
            try { r = runAs(null, () => s.task.next()); } catch (e) { report(`flux ${s.type}`, e); r = { done: true }; }
            if (r.done) { sliced = null; return ""; }
            if (N.now() >= end) return "more";
        }
    }

    // What an http handler returns to stop a request (see __cinder.http).
    const CANCEL = Object.freeze({ cinderCancel: true });

    // ---- REST bodies, and answers that come later ------------------------
    // A handler that returns a promise is waited for:
    // - where the host can wait inside a request (feature "wait": the desktop core's runJobs and
    //   waitIO), right there, for up to 5 s, as MessageEvents and GifProviderSwitcher always did;
    // - on a host that answers later (host.full() and __native.httpDone), the answer is
    //   {"pending": n}, and __native.httpDone(n, answer) follows once with "", a new body or
    //   CANCEL. The handlers after it run when it is done. If that takes longer than LATER_MS, the
    //   answer is what the handlers that finished made of it (below), and what comes later is
    //   dropped. A handler whose plugin is switched off meanwhile is left out; the others go on.
    // - anywhere else the promise is left out (logged once).
    // A timeout or a failing handler only undoes that handler's own changes: every handler works on
    // its own copy of the body, which counts only once it finished (and its plugin is still on), and
    // the answer is the body after the last one that finished (MessageEvents also after each of its
    // listeners: info.progress). Only a failure in Cinder itself before any handler finished
    // answers Discord's original. A cancel that finished stands. Plugins that protect something
    // (definePlugin({ protects: "file names" }): AnonymiseFileNames, SilentTyping, NoTrack) run
    // first, before slow ones such as Translate; when one of them fails or runs out of time, the
    // request is never sent without it where the host can stop it (CANCEL, with a toast: the
    // message stays in the box), and on a host that can't (the desktop core) it is sent as today,
    // and logged.
    // Answers of one queue go to the host in the order the requests came, so a message sent after a
    // slow one is never sent before it: one that is ready waits for those before it. Sends and edits
    // are one queue; every other route is its own.
    const LATER_MS = 4500;
    const laterQueues = new Map();   // queue -> [{ n, done, answer, timer }], oldest first
    let laterSeq = 0;
    const MESSAGE_KEYS = new Set(["req:POST /channels/:id/messages", "req:PATCH /channels/:id/messages/:id"]);
    const queueOf = key => MESSAGE_KEYS.has(key) ? "messages" : key;
    // What a user wrote that a protecting plugin checks besides (MessageEvents, #408): a forum post
    // (its first message comes with it) and a slash command (its text options).
    const THREAD_KEY = "req:POST /channels/:id/threads", COMMAND_KEY = "req:POST /interactions";
    const STOPPABLE = new Set([...MESSAGE_KEYS, THREAD_KEY, COMMAND_KEY]);
    const isThenable = v => v != null && (typeof v === "object" || typeof v === "function") && typeof v.then === "function";
    const LATER = Symbol("later");
    const laterTold = new Set();
    // What a plugin protects (definePlugin({ protects })), as the text people read, or "" for one that protects nothing:
    // a list of words, the same as on phones, or a text of its own. Anything else is a mistake of the plugin (told when
    // it is defined), but it meant to protect something, so it counts.
    const PROTECTS = { "file names": "file names", "message text": "message text", typing: "that you are typing",
        tracking: "your activity from Discord's analytics", activities: "what you play or listen to" };
    // A user plugin's own words in one of Cinder's notes: no signs that can't be seen or that turn the text around, no towers
    // of accents, and not so long that they push the note's own text away (as core/plugin_notes.h does on the pages).
    // Three accents on a letter, also with joiners between them. In Burmese more than three signs on one are ordinary writing,
    // so there it is eight, together with the accents.
    const MARK = "(?!\\ufe0f)\\p{M}(?:\\u200c|\\u200d|\\ufe0f)*", ONE_MARK = new RegExp(MARK, "gu"), TOWER = new RegExp(`(?:${MARK})+`, "gu");
    const lower = tower => {
        let accents = 0, all = 0;
        return tower.replace(ONE_MARK, m => (!/^[\u1000-\u109f\ua9e0-\ua9ff\uaa60-\uaa7f]/.test(m) && ++accents > 3) || ++all > 8 ? "" : m);
    };
    const shownName = name => {
        const clean = [...String(name).replace(/[\s\p{Cc}\u2800]+/gu, " ").replace(/(?!\u200c|\u200d|\ufe0f)[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
            .replace(/((?:\u200c|\u200d|\ufe0f){2})(?:\u200c|\u200d|\ufe0f)+/g, "$1").replace(TOWER, lower).trim()];
        return clean.length > 60 ? clean.slice(0, 60).join("").trimEnd() + "..." : clean.join("") || "?";
    };
    const shownNames = ps => ps.slice(0, 5).map(p => shownName(p.name)).join(", ") + (ps.length > 5 ? ` and ${ps.length - 5} more` : "");
    const protectText = v => {   // (as many of them as there are known words)
        if (v === undefined || v === null || v === false) return "";
        const words = (Array.isArray(v) ? v : [v]).filter(w => typeof w === "string" && w), most = Object.keys(PROTECTS).length;
        return words.slice(0, most).map(w => Object.hasOwn(PROTECTS, w) ? PROTECTS[w] : shownName(w)).join(", ")
            + (words.length > most ? ` and ${words.length - most} more` : "") || "something";
    };
    const protects = o => { try { return o ? protectText(byName.get(o)?.protects) : ""; } catch { return "something"; } };
    function checkProtects({ name, protects: v }) {   // (the log says what is wrong, not what the plugin wrote)
        const known = Object.keys(PROTECTS).map(w => `"${w}"`).join(", ");
        const wrong = !protectText(v) ? "" : !Array.isArray(v) ? typeof v !== "string" ? "is neither a list nor a text" : v ? "" : "is an empty text"
            : !v.length ? "is an empty list" : v.every(w => typeof w === "string" && Object.hasOwn(PROTECTS, w)) ? "" : "has something in its list that isn't known";
        if (wrong) console.error(`plugin ${name}: protects ${wrong}. It takes a list with some of ${known}, or a text of its own`);
    }
    // Whether a handler [who, fn, self, owner] protects something: its plugin does, or (a shared
    // module's interceptor: MessageEvents' guard for the protecting pre-send listeners) fn says so.
    const guards = f => !!(protects(f[3]) || (typeof f[1]?.cinderProtects === "function" && f[1].cinderProtects()));
    // A protecting plugin's handler can say a body has nothing for it (definePlugin({ httpGuards:
    // { "POST /route"(body, req) { return false; } } }): a message without files for
    // AnonymiseFileNames). For that body it protects nothing: failing or cut off, the request isn't
    // held back for it. Anything but false (or a guard that fails) counts as something to protect.
    function light(p, route, body, info) {
        try {
            const g = p?.httpGuards?.[route];
            return typeof g === "function" && runAs(p.name, g, p, body, info) === false;
        } catch (e) { report(`${p.name} httpGuards ${route}`, e); return false; }
    }
    // Handler f protects something in this body (f[6]: its plugin's guard said no).
    const due = f => guards(f) && !f[6];
    // A protecting plugin that is switched on but not running: its turn to start hasn't come yet,
    // or its start failed or was cut off by the time budget (afterInterrupt), so it has no
    // handlers now. Where it has one for this route
    // (field: httpRequest / httpBlock), the request is held back as if it had failed on it: none of
    // it goes unchecked. Its name, or null. A pre-send or pre-edit listener given as a plugin field
    // (onBeforeMessageSend / onBeforeMessageEdit) counts for its message route the same way; one a
    // plugin adds in its start() (addMessagePreSendListener) can't be known while it isn't running.
    // (a send listener checks forum posts and slash commands too: MessageEvents)
    const LISTENS = { "POST /channels/:id/messages": "onBeforeMessageSend", "PATCH /channels/:id/messages/:id": "onBeforeMessageEdit",
        "POST /channels/:id/threads": "onBeforeMessageSend", "POST /interactions": "onBeforeMessageSend" };
    const listens = (p, route) => { try { return typeof p[LISTENS[route]] === "function"; } catch { return true; } };
    // (a listener's route counts only for a body its checks look at: MessageEvents' cinderChecks; a
    // button, a bot's form or a thread without a message isn't held back for it)
    const listenerChecks = (route, body) => {
        const fns = [...(httpInterceptors.get("req:" + route) ?? [])].filter(fn => typeof fn?.cinderChecks === "function");
        return !fns.length || fns.some(fn => { try { return fn.cinderChecks(body); } catch { return true; } });
    };
    function down(route, field, body, info) {
        for (const p of plugins)
            if (!p.started && protects(p.name) && isEnabled(p)
                && (handlerOf(p, field, `${field === "httpBlock" ? "block" : "req"}:${route}`) || (field === "httpRequest" && listens(p, route) && listenerChecks(route, body)))
                && !(field === "httpRequest" && light(p, route, body, info))) return p.name;
        return null;
    }
    // Every protecting handler before every ordinary one, of both kinds (stable). Before all of them
    // a shared module's handler that must come first (MessageEvents' enterSend: what the listeners
    // at Enter changed, the body as if Phoenix had sent it so).
    const first = f => f[1]?.cinderFirst === true;
    const protectFirst = fns => [...fns.filter(first), ...fns.filter(f => !first(f) && guards(f)), ...fns.filter(f => !first(f) && !guards(f))];
    // At the time limit: the protecting plugin, still on, that hasn't finished on this request (at
    // work, or not even started), or null. It counts as failed. One switched off meanwhile doesn't
    // count, neither to hold the request nor to be named. For the handler at work: MessageEvents'
    // guard says which of its listeners are left (info.guardsLeft); one switched off and on again
    // while it worked is still to finish (its work from before counts for nothing).
    function unguarded(job) {
        for (let i = job.i; i < job.fns.length; i++) {
            const f = job.fns[i];
            if (f[3] && !startOf(f[3])) continue;   // off: doesn't count
            if (i === job.i && job.guardsLeft) { const o = job.guardsLeft(); if (o) return o; continue; }
            if (protects(f[3])) { if (!f[6]) return f[3]; continue; }
            const g = typeof f[1]?.cinderProtects === "function" && f[1].cinderProtects();
            if (g) return typeof g === "string" ? g : f[0];
        }
        return owed(job);
    }
    // A protecting plugin that was on for this request, is on now and hasn't finished on it in its
    // current start: switched off and on again after its turn had passed. The request isn't sent
    // without it (where the host can stop it), so it is named here at the end, as at the time limit.
    function owed(job) {
        for (const o of job.guarded) if (startOf(o) > 0 && job.doneBy.get(o) !== startOf(o)) return o;
        return null;
    }
    // o failed on a host that can't stop the request (protectFailed said so, logged): its turn is
    // over, it isn't owed.
    const settled = (job, o) => { if (o) job.doneBy.set(o, startOf(o)); };
    const DOWN = "isn't running (its start failed or was cut off)", SWITCH_OFF = "Switch it off to send this.";
    // A protecting plugin failed or ran out of time on a request. True when the request must not be
    // sent (a host that can stop it: the message stays where the user typed it); else it is logged
    // and the request goes on without that plugin's changes, as before.
    // then: what the note tells the user to do.
    function protectFailed(o, key, why, then) {
        // (trying again is no use then)
        if ((why === "failed" || why === DOWN) && (unread.has(o) || unreadHeld.has(o))) { why = "can't be read"; then = SWITCH_OFF; }
        const what = protects(o) || "something";
        if (hostFull() && !key.startsWith("res:")) {
            console.warn(`[${o}] http ${key}: ${why}; not sent, as ${o} protects ${what}`);
            // A toast for what the user wrote only (a message stays in the box, to send again); a
            // typing or tracking request that is dropped says nothing on screen.
            if (STOPPABLE.has(key)) stopToast(key, `${shownName(o)} (protects ${what}) ${why}`, then);
            return true;
        }
        if (refusable(key)) {
            console.warn(`[${o}] http ${key}: ${why}; refused, as ${o} protects ${what}`);
            stopToast(key, `${shownName(o)} (protects ${what}) ${why}`, then);
            return true;
        }
        console.warn(`[${o}] http ${key}: ${why}; this host can't stop a request yet, so it goes out without ${o}, which protects ${what}`);
        return false;
    }
    // A host that can't stop a request (the desktop core) still replaces its body: a message that
    // must not go is answered with "{}". On Windows the core then lets Phoenix's own encoding fail, so
    // no request is made (core/http_refuse.h). Where it can't, "{}" goes out, as the rest of this says:
    // Discord answers it with an error (400, "Cannot send an
    // empty message"), so Phoenix shows it as failed, and nothing of it leaves: no text, no reply,
    // no stickers, no files of it (they are uploaded before, but no message shows them). An edit
    // sent as "{}" changes nothing (Discord answers 200 with the message as it was): the toast says
    // it wasn't saved. A forum post and a slash command the same way: without a title, or a type,
    // Discord turns "{}" down (400), so no post is made and no bot is asked. Only these routes, and
    // those a protecting plugin names in its `httpRefusable` (NoTrack: /science, /metrics/v2, whose
    // answer nobody waits for): "{}" means something else everywhere else.
    const refusable = key => !hostFull() && (STOPPABLE.has(key) || refusedFor(key));
    // A route a protecting plugin that is on (running or not) lets be sent as "{}" when it can't do
    // its work on it: failing, cut off, or not running. Quietly: no note, nobody sent it by hand.
    const refusedFor = key => key.startsWith("req:") && plugins.some(p => protects(p.name) && refusables(p).includes(key) && (p.started || isEnabled(p)));
    const REFUSED = "{}";
    // What the host gets for a request that must not go: "CANCEL" where it can stop it, else REFUSED.
    const stopped = () => hostFull() ? "CANCEL" : REFUSED;
    function stopToast(key, text, then = "Try again.") {
        if (!STOPPABLE.has(key) && refusedFor(key)) return;
        const what = key === "req:PATCH /channels/:id/messages/:id" ? "Edit not saved"
            : key === THREAD_KEY ? "Post not made" : key === COMMAND_KEY ? "Command not sent" : "Not sent";
        try {
            if (realFn("toast")) N.toast(`${what}: ${text}. ${then}`, "failure");
        } catch { }
    }

    function httpBody(key, path, status, text, asked, requestId) {
        if (key !== PAGE_KEY) return httpAnswer(key, path, status, text, asked, requestId, null);
        takeCut();
        const page = atPage = { path, status, text, asked, job: null, sent: "", running: false, steps: 0, generation: globalThis.__cinder.accountGeneration?.() };
        const out = httpAnswer(key, path, status, text, asked, requestId, page);
        atPage = null;
        return out;
    }
    function httpAnswer(key, path, status, text, asked, requestId, page) {
        const res = key.startsWith("res:");
        const route = key.slice(4);
        let fns = [];
        for (const p of plugins) {
            const fn = p.started && handlerOf(p, res ? "httpResponse" : "httpRequest", key);
            if (fn) fns.push([p.name, fn, p, p.name, 0]);   // (its start: when it is called)
        }
        for (const fn of httpInterceptors.get(key) ?? []) fns.push(["interceptor", fn, undefined, ownerOf(fn), 0]);
        fns = protectFirst(fns);
        const queued = laterQueues.get(queueOf(key))?.length > 0;
        const downs = !res && plugins.some(p => !p.started && protects(p.name) && isEnabled(p) && (listens(p, route) || handlerOf(p, "httpRequest", key)));
        if (!fns.length && !queued && !downs) return "";
        let body = text, json = false;
        try { body = JSON.parse(text); json = true; } catch { }
        const info = { method: route.slice(0, route.indexOf(" ")), path, route: route.slice(route.indexOf(" ") + 1), status: +status, askedPath: asked || path };
        // A deferred send still belongs to the account that started it.
        const sendGeneration = key === "req:POST /channels/:id/messages" && hostFull() && !hostHas("wait") ? globalThis.__cinder.accountGeneration?.() : undefined;
        if (key === SLOT_KEY) Object.defineProperty(info, "sendGeneration", { value: globalThis.__cinder.accountGeneration?.() });
        if (requestId) {
            if (route === "POST /channels/:id/attachments") info.uploadId = requestId;
            else if (route === "POST /invites/:code" || route === "POST /invites/:id" || route === "PUT /guilds/:id/members/@me") info.joinId = requestId;
        }
        // (each protecting plugin's guard on its own copy: it can't change what the next one sees)
        for (const f of fns) if (f[2] && protects(f[3]) && light(f[2], route, json ? JSON.parse(text) : text, info)) f[6] = true;
        // (cut off before any handler ran: never the body as it came while a protecting one is due;
        // until here the core's own default holds, core/http_guard.h)
        const guardedRoute = fns.some(due), fb = guardedRoute ? dueFallback(key, text) : null;
        if (fb !== null) fallback(fb);
        else if (guardedKeys.has(key)) fallback("");   // (nothing to protect in it: not the core's default)
        if (downs) {
            const o = down(route, "httpRequest", json ? JSON.parse(text) : text, info);
            if (o) { const s = failSafe({ key, first: text }, o, DOWN); if (s !== null) return s; }
        }
        // snap: the body after the last handler that finished, as sent; first: the same before any.
        // (an answer: as it came, see commit())
        const first = json && !res ? JSON.stringify(body) : text;
        // guarded: the protecting plugins on for it (MessageEvents' guard: its listeners' plugins);
        // doneBy: who finished on it, in which start.
        const guarded = new Set();
        for (const f of fns) {
            if (protects(f[3]) && !f[6]) guarded.add(f[3]);
            // (the guard says whose listeners are due for this body: none when it leaves it alone)
            for (const o of (typeof f[1]?.cinderGuards === "function" && f[1].cinderGuards(json ? body : null)) || []) guarded.add(o);
        }
        const job = { key, res, clean: res && json ? body : null, shared: false, canon: null, done: 0, until: Infinity, fns, info, sendGeneration, body, json, snap: first, first, changed: false, partial: null, running: null, guardedRoute, fb,
            guardsLeft: null, guarded, doneBy: new Map(), i: 0, resumed: false, wait: null, over: false };
        // For a handler that works on after it returned (MessageEvents): true once the host has its
        // answer (the time ran out), so it starts nothing more.
        info.isAnswered = () => job.over || (job.deferred === true && staleSend(job));
        // MessageEvents: the body after each of its listeners that finished (what a timeout sends),
        // and the plugin whose listener runs now (who failed, when the time runs out).
        info.progress = v => { if (!job.over) job.partial = serial(job, v); };
        // (with its start: one switched off meanwhile is never named, see gone())
        info.running = o => { if (!job.over) job.running = o ? [o, startOf(o)] : null; };
        // MessageEvents' guard: which of its protecting listeners is still to finish (unguarded).
        info.guardsLeft = fn => { if (!job.over) job.guardsLeft = typeof fn === "function" ? fn : null; };
        // ... and each of its listeners that finished (its plugin's start: owed()).
        info.finished = o => { if (!job.over && o) job.doneBy.set(o, startOf(o)); };
        // ... and the plugin of a listener that cancelled it (named in the note: httpStep).
        info.cancelledBy = o => { if (!job.over && o) job.cancelledBy = o; };
        // Every handler gets this one info: what it says can't be changed by one for the next (a path
        // MessageEvents and AnonymiseFileNames read the channel from, the callbacks above).
        for (const k of Object.keys(info)) Object.defineProperty(info, k, { value: info[k], writable: false, enumerable: true, configurable: false });
        if (page) page.job = job;
        const out = runHttp(job);
        noteGuarded();
        if (out === LATER || queued) return later(job, out);
        job.over = true;   // answered: a promise left out starts nothing more
        return out;
    }
    const serial = (job, v) => typeof v === "string" && !job.json ? v : JSON.stringify(v);
    // The answer from what finished: the last snapshot ("" when nothing changed).
    const sofar = job => {
        const t = job.partial ?? job.snap;
        return t === job.first ? "" : t;
    };
    // Handler job.i finished with r on its copy work: it counts (its plugin is still on).
    function commit(job, r, work) {
        const v = r !== undefined ? r : work;
        const f = job.fns[job.i];
        if (f?.[3]) job.doneBy.set(f[3], f[4]);
        idle(job);
        if (job.res && job.json) {
            if (f[1].cinderReads === true) { job.done = job.i + 1; return; }
            if (r === undefined && saysChanges(f)) { job.clean = work; job.shared = true; job.done = job.i + 1; return; }
            let t = JSON.stringify(v);
            // Discord writes the same JSON in another way than JSON.stringify does (é as \u00e9): what nobody changed goes on as it came.
            job.canon ??= JSON.stringify(JSON.parse(job.first));
            if (t === job.canon) t = job.first;
            if (t !== job.snap) { job.clean = null; job.snap = t; job.changed = t !== job.first; }
            job.done = job.i + 1;
            return;
        }
        const t = serial(job, v);
        if (t === job.snap) return;
        job.body = v; job.snap = t; job.changed = t !== job.first;
    }
    // Its own copy of the body for the next handler: what it changes counts only once it finished.
    // A page of messages is 100 KB and more, and eight plugins may look at it: a copy for each, made text again after each,
    // took most of the 150 ms that an answer has (core/js_lock.h). So for an answer, Cinder's own plugins share one copy
    // (job.clean) as long as they change nothing. They return what they changed (test/page_test.mjs checks each), so the next
    // one gets a new copy after a change, and after one that failed, as it may have changed half. The user's own plugins
    // and the shared modules, which may keep or change what they get without a word, still have a copy each.
    const saysChanges = f => f[0] !== "interceptor" && !fromUser.has(f[3]);
    function copyFor(job) {
        if (!job.json) return job.body;
        if (!job.res) return JSON.parse(job.snap);
        const mine = saysChanges(job.fns[job.i]);
        if (!mine && (job.shared || job.fns.some((f, i) => i > job.i && saysChanges(f)))) return JSON.parse(job.snap);
        const work = job.clean ?? JSON.parse(job.snap);
        job.clean = null;   // (commit() gives it back)
        job.shared = mine;
        return work;
    }
    // A plugin switched off while its handler (or, inside MessageEvents, its listener: job.running)
    // was at work. One rule however that handler ends, finished or failed: it is left out (the
    // user's choice), its changes are dropped, it neither cancels nor counts as a protection that
    // failed; what finished before it stays (job.snap, and MessageEvents' finished listeners).
    // Switched on again before it ended: it runs once more, under its new start (again()), so a
    // protecting plugin that is on never lets the request out without its work.
    // Handler f (a job.fns entry, f[4] the start it was called under) is no longer the one that
    // was called: its plugin is off, or was switched off and on again.
    const switchedOff = f => !!f[3] && startOf(f[3]) !== f[4];
    // The same for job.running ([name, start]), MessageEvents' listener at work.
    const gone = r => !!r && startOf(r[0]) !== r[1];
    // MessageEvents' listeners that finished before the one that failed or was left out.
    function keepFinished(job) {
        if (job.partial !== null) { job.snap = job.partial; job.body = JSON.parse(job.snap); job.changed = job.snap !== job.first; }
        idle(job);
    }
    const idle = job => { job.partial = job.running = job.guardsLeft = null; };
    // Handler job.i was left out: its plugin was switched off while it worked. Switched on again:
    // true, it runs again under its new start (for an interceptor: the one the plugin added anew);
    // still off: false, the next one runs.
    // Once per handler: switched off and on again a second time, it is owed (owed(): a protecting
    // one stops the request at the end).
    function again(job) {
        const f = job.fns[job.i];
        if (!startOf(f[3]) || f[5]) return false;
        if (f[0] !== "interceptor") { f[5] = 1; return true; }
        const fn = (httpInterceptors.get(job.key) ?? []).find(x => ownerOf(x) === f[3] && !job.fns.some(g => g[1] === x));
        if (!fn) return false;
        job.fns[job.i] = ["interceptor", fn, undefined, f[3], 0, 1];
        return true;
    }

    // Runs job.fns from job.i. Returns the answer, or LATER with job.wait the promise of handler job.i.
    function runHttp(job) {
        for (; job.i < job.fns.length && job.i < job.until; job.i++) {
            if (job.over) return sofar(job);
            holdFallback(job);
            const f = job.fns[job.i];
            const [who, fn, self, o] = f;
            if (o && !startOf(o)) continue;   // switched off meanwhile
            f[4] = startOf(o);                // the start it runs under
            idle(job);
            const work = copyFor(job);
            job.work = work;
            let r;
            try { r = runAs(o, fn, self, work, job.info); } catch (e) {
                report(`${who} http ${job.key}`, e);
                if (protects(o) && !f[6]) { const s = failSafe(job, o, "failed"); if (s !== null) return s; }
                settled(job, o);
                continue;
            }
            if (isThenable(r)) {
                if (hostHas("wait")) {
                    const page = atPage;   // (while it waits, another page may come)
                    atPage = null;
                    const got = settleHere(r, `${who} http ${job.key}`, o);
                    atPage = page;
                    // switched off while it worked: left out however it ended; on again: once more
                    if (switchedOff(f)) { idle(job); if (again(job)) job.i--; continue; }
                    if (!got.done || got.failed) {
                        const by = job.running && !gone(job.running) ? job.running[0] : o;
                        if (protects(by) && !(by === o && f[6])) { const s = failSafe(job, by, got.failed ? "failed" : "took too long"); if (s !== null) return s; }
                        settled(job, by);
                        keepFinished(job);   // MessageEvents: its listeners that finished still count (info.progress)
                        continue;
                    }
                    r = got.value;
                } else if (hostFull() && realFn("httpDone")) {
                    job.wait = r;
                    return LATER;
                } else {
                    if (!laterTold.has(who)) {
                        laterTold.add(who);
                        console.warn(`[${who}] http ${job.key}: an answer that comes later needs a host that waits or answers later; left out`);
                    }
                    idle(job);
                    continue;
                }
            }
            const step = httpStep(job, who, r, work);
            if (step !== undefined) return step;
        }
        if (job.over || job.i < job.fns.length) return sofar(job);
        // each one owed: stops it (a host that can stop it), else logged, once
        for (let o; (o = owed(job));) {
            const s = failSafe(job, o, "was switched off and on while it was sent");
            if (s !== null) return s;
            settled(job, o);
        }
        return sofar(job);
    }
    // A protecting plugin o failed (or ran out of time, or is owed) on a request: the answer that
    // keeps it safe, or null to go on without it (logged; nothing safe is known for this route).
    // Stopped where the host can; else a message refused, an upload slot with neutral names.
    function failSafe(job, o, why) {
        if (protectFailed(o, job.key, why)) return stopped();
        const s = hostFull() ? "" : dueFallback(job.key, job.first);
        if (!s) return null;
        console.warn(`[${o}] http ${job.key}: sent with neutral file names instead`);
        return s;
    }
    // One handler's answer r: "CANCEL" when it stops the request (the end), else undefined.
    function httpStep(job, who, r, work) {
        if (r === CANCEL && job.key.startsWith("res:")) {
            console.warn(`[${who}] http ${job.key}: a response can't be cancelled; left as it is`);
            idle(job);
            return undefined;
        }
        if (r === CANCEL) {
            if (hostFull()) return "CANCEL";
            // A message (or an edit) that a plugin cancelled: refused, as in Vencord it isn't sent.
            // The plugin that cancelled is named (MessageEvents: its listener's, info.cancelledBy); a
            // protecting one that failed has said so already (protectFailed).
            if (refusable(job.key)) {
                const by = job.cancelledBy ?? job.fns[job.i]?.[3] ?? null;
                console.warn(`[${by ?? who}] http ${job.key}: cancelled; refused`);
                if (by) stopToast(job.key, `${shownName(by)} cancelled it`);
                idle(job);
                return REFUSED;
            }
            // What the handlers before it did stays: the protecting ones ran first, and a cancel the
            // host can't carry out must not send what they kept out (only the canceller's own
            // unfinished changes are dropped).
            // (an upload slot cancelled before a protecting plugin had its turn: neutral names)
            if (job.fns.slice(job.i + 1).some(f => !(f[3] && !startOf(f[3])) && due(f)) || owed(job)) {
                const s = dueFallback(job.key, job.first);
                if (s) { console.warn(`[${who}] http ${job.key}: cancelled before the protecting plugins were through; sent with neutral file names`); idle(job); return s; }
            }
            console.warn(`[${who}] http ${job.key}: cancelled, but this host can't stop a request yet; sent with the changes made before the cancel`);
            // the protecting plugins it still owes (switched off and on while it was sent): logged, as
            // at the end of runHttp
            for (let o; (o = owed(job));) { protectFailed(o, job.key, "was switched off and on while it was sent"); settled(job, o); }
            return sofar(job);
        }
        commit(job, r, work);
        return undefined;
    }

    // What the desktop core sends when this call is cut off (its time budget: JavaScript was busy) or
    // Cinder fails in it, instead of the body as it came (__native.httpFallback; core/js.cpp
    // cinder_js_http). While a protecting plugin is still to finish on it: refused, where the route
    // can be (else the body as it came: nothing better is known). Once they are all through: what
    // they left, so a body a protecting plugin changed never goes back to the original (the handlers
    // after them only lose their own changes, as when one fails). Set before each handler.
    // An upload slot request (the files' names, before their message) is never refused: there the
    // names go neutral, "file" and the ending (and the spoiler mark), so the upload goes on and no
    // name gets out. A route with no protecting handler sets none.
    const fallback = t => { if (!hostFull() && realFn("httpFallback")) N.httpFallback(t); };
    const SLOT_KEY = "req:POST /channels/:id/attachments";
    // (the ending as AnonymiseFileNames keeps it: cinder/fileTypes, by cinder/fallbackNames; without
    // it, none)
    const endingOf = n => { try { const f = globalThis.__cinder.fileEndingOf; const e = typeof f === "function" ? f(n) : ""; return typeof e === "string" ? e : ""; } catch { return ""; } };
    const neutral = n => { const sp = n.startsWith("SPOILER_") ? "SPOILER_" : ""; return sp + "file" + endingOf(n.slice(sp.length)); };
    function dueFallback(key, text) {
        if (refusable(key)) return REFUSED;
        if (key !== SLOT_KEY) return "";
        try {
            const b = JSON.parse(text);
            if (!Array.isArray(b?.files)) return "";
            return JSON.stringify({ ...b, files: b.files.map(f => typeof f?.filename === "string" ? { ...f, filename: neutral(f.filename) } : f) });
        } catch { return ""; }
    }
    // The core's own default, before any JavaScript of a call runs (a cut that early): for each
    // request route a protecting handler is on for, "refuse" or "names" (__native.httpGuarded;
    // core/js.cpp cinder_js_http), or "block" for a request it may block. Told again when it changes:
    // after a plugin starts, stops or fails to, and after each request (a listener added later).
    let guardedSent = null, guardedKeys = new Set();
    function noteGuarded() {
        if (hostFull() || !realFn("httpGuarded")) return;
        const out = {};
        // (a protecting plugin's httpGuards can't be asked there: a message without files is refused
        // too in that moment, the rare cut before the first line of JavaScript)
        const mark = key => { out[key] = key.startsWith("block:") ? "block" : !key.startsWith("req:") ? "none" : refusable(key) ? "refuse" : key === SLOT_KEY ? "names" : "none"; };
        for (const p of plugins) if (protects(p.name) && (p.started || isEnabled(p))) {
            for (const key of [...keysOf(p, "httpRequest"), ...keysOf(p, "httpBlock")]) mark(key);
            for (const r of Object.keys(LISTENS)) if (listens(p, r)) mark("req:" + r);
        }
        for (const [key, list] of httpInterceptors) for (const fn of list) if (typeof fn?.cinderProtects === "function" && fn.cinderProtects()) mark(key);
        for (const k of Object.keys(out)) if (out[k] === "none") delete out[k];
        const t = JSON.stringify(out);
        if (t === guardedSent) return;
        guardedSent = t;
        guardedKeys = new Set(Object.keys(out));
        try { N.httpGuarded(t); } catch (e) { report("httpGuarded", e); }
    }
    function holdFallback(job) {
        if (!(job.guardedRoute || job.res) || hostFull() || !realFn("httpFallback")) return;
        const left = job.fns.slice(job.i).some(f => !(f[3] && !startOf(f[3])) && due(f)) || !!owed(job);
        // (while due, on the body as it came: what a protecting handler did is still unchecked)
        const t = left ? dueFallback(job.key, job.first) : sofar(job);
        if (t !== job.fb) { job.fb = t; fallback(t); }
    }

    // ---- a page of messages whose call was cut off ------------------------------------------------
    // Discord then has the page with what the handlers made of it that had finished (holdFallback), and doesn't ask for it
    // again: without the rest, messages would stay as they came until Discord is restarted, and the stores wouldn't know
    // them. So the core calls httpRest until it is through: one handler in each call, with the time limit of a request for it
    // alone. Then the messages that came out different are changed on screen.
    const PAGE_KEY = "res:GET /channels/:id/messages";
    const PAGE_SHOW_MS = 400;      // Discord has put the page in by then
    const MAX_CUT_PAGES = 10;
    let atPage = null;             // the page whose handlers run now; still there afterwards: cut off
    const cutPages = [];
    // True: a page was cut off. The handler at work then may only have been the last of many: it gets a second try, with the
    // whole limit for itself, and is the slow one when it is cut off again.
    function takeCut() {
        const page = atPage;
        atPage = null;
        if (!page) return false;
        const job = page.job;
        if (job) {
            page.sent = job.fb ?? "";
            job.clean = null;
            if (job.done > job.i) job.i = job.done;
        }
        if (cutPages.length >= MAX_CUT_PAGES) cutPages.shift();
        cutPages.push(page);
        return true;
    }
    function leaveOut(job) {
        console.warn(`[${job.fns[job.i][0]}] http ${job.key}: took too long; left out`);
        job.i++;
        job.clean = null;
    }
    function restOfPage() {
        takeCut();
        const page = cutPages[0];
        if (!page) return "";
        // (never for ever, whatever fails; and never for another account)
        if (++page.steps > 100 || page.generation !== globalThis.__cinder.accountGeneration?.()) cutPages.shift();
        else if (!page.job) {   // cut off before the first handler: all of them now
            if (page.running) cutPages.shift();
            else {
                page.running = true;
                const { path, status, text, asked } = page;
                httpAnswer(PAGE_KEY, path, status, text, asked, undefined, { set job(job) { job.until = 0; page.job = job; } });
                page.running = false;
                if (!page.job) cutPages.shift();   // (nobody listens any more)
            }
        } else {
            const job = page.job;
            job.over = false;
            if (page.running) { if (job.done > job.i) job.i = job.done; else leaveOut(job); }   // (the last call was cut off in it)
            page.running = true;
            const at = job.i;
            job.until = at + 1;
            if (at < job.fns.length) runHttp(job);
            if (job.i <= at) job.i = at + 1;
            page.running = false;
            if (job.i >= job.fns.length) {
                cutPages.shift();
                job.over = true;
                showRest(page, page.sent || page.text, sofar(job) || page.text);
            }
        }
        return cutPages.length ? "more" : "";
    }
    // The messages of the page that Discord has: it gets no more than it asked for (core/http.cpp).
    function shownOf(page, list) {
        const number = (path, name) => Number(new RegExp(`[?&]${name}=(\\d+)`).exec(path ?? "")?.[1] ?? 0);
        const asked = page.asked || page.path, limit = number(asked, "limit");
        if (!limit || limit >= number(page.path, "limit")) return list;
        return number(asked, "after") ? list.slice(-limit) : list.slice(0, limit);
    }
    function showRest(page, before, after) {
        globalThis.__cinder.uiSchedule?.(true);   // what plugins draw under messages: the stores have them now
        if (before === after || !realFn("inject")) return;
        addTimer(() => {
            const C = globalThis.__cinder;
            if (page.generation !== C.accountGeneration?.() || C.accountCertain?.() === false) return;
            const had = JSON.parse(before), now = JSON.parse(after);
            if (!Array.isArray(had) || !Array.isArray(now)) return;
            const left = new Map(now.map(m => [m?.id, m]));
            // To Discord alone: to the plugins and the stores nothing happened to these messages (one that is taken out
            // wasn't deleted).
            const tell = (t, d) => N.inject(JSON.stringify({ t, op: 0, d }));
            for (const m of shownOf(page, had)) {
                if (!m?.id || !m.channel_id) continue;
                const to = left.get(m.id);
                if (!to) { tell("MESSAGE_DELETE", { id: m.id, channel_id: m.channel_id, guild_id: m.guild_id }); continue; }
                if (JSON.stringify(m) === JSON.stringify(to)) continue;
                const kept = C.findMessage?.(m.id);   // edited or deleted meanwhile: that is newer
                if (kept && (kept.deleted || (kept.edited_timestamp ?? null) !== (to.edited_timestamp ?? null))) continue;
                delete to.reactions;   // (as in Discord's own updates)
                tell("MESSAGE_UPDATE", to);
            }
        }, PAGE_SHOW_MS, false, [], null);
    }

    // A promise waited for inside the request (the desktop core): its jobs, network callbacks and
    // the timers of o, the handler's plugin, run here (waitHere). { done, value }; not done after 5 s.
    // Not yet: answers for other plugins that arrive during this wait (waitIO) run here too, on this
    // request's time budget, so a slow one of them can cut this request off (it then goes as
    // dueFallback says, never unchecked).
    function settleHere(v, where, o) {
        const got = waitHere(v, 5000, [o]);
        if (got.done && !got.ok) report(where, got.error);
        if (!got.done) console.warn(`${where}: no answer within 5 s; left out`);
        return { done: got.done, value: got.value, failed: got.done && !got.ok };
    }

    function staleSend(job) {
        return job.sendGeneration !== undefined && job.sendGeneration !== globalThis.__cinder.accountGeneration?.();
    }
    // {"pending": n} for the host; httpDone(n, ...) follows once, in the order of its queue.
    function later(job, out) {
        job.deferred = true;
        const n = ++laterSeq;
        const q = queueOf(job.key);
        if (!laterQueues.has(q)) laterQueues.set(q, []);
        const entry = { n, done: false, answer: "", timer: 0, sendGeneration: job.sendGeneration };
        laterQueues.get(q).push(entry);
        const finish = answer => {
            if (entry.done) return;
            entry.done = job.over = true;
            entry.answer = answer;
            timerApi.clear(entry.timer);
            flushLater(q);
        };
        entry.timer = timerApi.setTimeout(() => {
            if (entry.done) return;
            // The one at work now loses its changes; what finished before it stays. A protecting one
            // that hasn't finished (at work, or not even started) counts as failed.
            const o = unguarded(job);
            if (o && protectFailed(o, job.key, "took too long")) return finish("CANCEL");
            console.warn(`http ${job.key}: no answer within ${LATER_MS / 1000} s; sent with the changes that were done`);
            finish(sofar(job));
        }, LATER_MS);
        if (out === LATER) waitLater(job, entry, finish); else finish(out);
        return JSON.stringify({ pending: n });
    }
    function waitLater(job, entry, finish) {
        const p = job.wait;
        job.wait = null;
        const f = job.fns[job.i];
        const who = f[0];
        const work = job.work;
        const go = (r, failed) => {
            if (entry.done) return;   // too late: the host has its answer
            if (staleSend(job)) return finish("CANCEL");
            job.resumed = true;
            let out;
            if (failed) report(`${who} http ${job.key}`, r);
            // Switched off while it worked: left out, finished or failed (switched on again: it runs
            // once more, under its new start). What finished before it stays.
            if (switchedOff(f)) { idle(job); if (again(job)) job.i--; }
            else if (failed) {
                const by = job.running && !gone(job.running) ? job.running[0] : f[3];
                if (protects(by) && protectFailed(by, job.key, "failed")) out = "CANCEL";
                else { settled(job, by); keepFinished(job); }   // MessageEvents: the listeners that finished count
            } else out = httpStep(job, who, r, work);
            if (out === undefined) {
                job.i++;
                try { out = runHttp(job); } catch (e) { report(`http ${job.key}`, e); out = sofar(job); }
            }
            if (out === LATER) waitLater(job, entry, finish); else finish(out);
        };
        // Promise.resolve: never before http() has returned {"pending": n} to the host (it learns n
        // from that), not even for a thenable that calls back at once.
        Promise.resolve(p).then(r => go(r, false), e => go(e, true));
    }
    function flushLater(q) {
        const list = laterQueues.get(q);
        if (!list) return;
        while (list.length && list[0].done) {
            const e = list.shift();
            // A completed send can still be queued behind a slower one.
            if (staleSend(e)) {
                e.answer = "CANCEL";
                try { if (realFn("toast")) N.toast("Message not sent because the account changed. Check the account and try again.", "failure"); } catch { }
            }
            try { N.httpDone(e.n, e.answer); } catch (err) { report("httpDone", err); }
        }
        if (!list.length) laterQueues.delete(q);
    }

    // ---- entry points used by core/js.cpp ------------------------------------------------------
    globalThis.__cinder = {
        // A Flux action Cinder makes itself (CHANNEL_SELECT from the chat pane), to plugins' flux
        // handlers and FluxDispatcher subscribers.
        dispatchFlux: (type, action) => {
            if (type === "CHANNEL_SELECT" && pendingKeyCmds && pendingKeyCmds.channelId !== (action?.channelId ?? null))
                dropKeyCmds("the channel changed");
            return runFlux(type, () => ({ type, ...action }));
        },
        plugins, OptionType, definePlugin, definePluginSettings, Menu, h, Fragment, iconOf, parseColor, themeColor,
        withHooks, dropHookScope, useState, useReducer, useRef, useMemo, useCallback, useEffect,
        refreshHidden, defaultOf, optionFits, addContextMenuPatch, removeContextMenuPatch, fluxListeners, messageClickListeners, gatewayInterceptors, httpInterceptors, pluginHooks, GatewayOpcodes, sendKey, report, isEnabled, onByDefault, saysOf, listenerOf,
        // Owners (see "owners" above), for the shared modules: a registry claim()s a callback when
        // it is added and runs it with callOwned(); unowned() marks a shared module's own function.
        // A saved value as its plugin's own store reads it (Settings.plugins.<Plugin>.<key>).
        redrawPluginRows,
        readSetting: (plugin, key, value) => readable(plugin, key, byName.get(plugin)?.settings?.def?.[key], value),
        isOptionStub: name => inactiveOptions.has(name),
        isOf, removed, registrationSource, registeredBy,
        runAs, claim, unowned, ownerOf, callOwned, currentOwner: () => owner, timers: timerApi, noticeId, noticeOff,
        // What the host is and can do (see "the host" above; cinder/host for plugins).
        host, openUrl, primaryIsCmd, CANCEL,
        // Plugins that protect something (definePlugin({ protects })), for MessageEvents: what one
        // protects, and what to do when it failed or ran out of time (true: don't send).
        protects, protectFailed, startOf, lifeOf, shownName,
        // A wait inside a request or at Enter that lets the timers of the plugins waited for run.
        waitHere,
        // The host's answer to hostInfo() changed (a part of Discord loaded, or was not found): read
        // it again, give functions that are gone a stand-in, and start or stop the plugins whose
        // switch that changed.
        hostChanged() {
            readHost();
            addStandIns();
            globalThis.__cinder.sync();
        },
        // The desktop core's hooks went in (or not), before the first sync: what the Plugins page says about each plugin
        // that lacks something, [{ name, on, user, off, part, note }]. off: it can't do anything here, so it has no
        // switch (on Linux, or in core/broken.h's list). Else note: a line for each part that doesn't work, and part: one for them all, for its card.
        hostReady() {
            readHost();
            const out = [];
            if (installed) for (const p of plugins) try {
                const off = requiredOf(p) || hostUsable(p) ? undefined : offLine(p) ?? absentLine(p), lines = off ? [] : lackLines(p);
                if (!off && !lines.length) continue;
                out.push({ name: p.name, on: !!savedOn(p) || requiredOf(p), user: fromUser.has(p.name), off: off ?? "", part: lines.length ? partLine(p, lines) : "", note: lines.join("\n") });
            } catch (e) { report(`${p.name}: what it lacks here`, e); }
            return JSON.stringify(out);
        },

        // The same without starting or stopping anything: for a core that reads hostInfo again
        // just before it starts the plugins itself (Windows ARM64, once its hooks are in).
        hostReread() {
            readHost();
            addStandIns();
        },

        // The page can include saved settings for plugins that have not run yet.
        // Keep the built-in's callbacks away from the saved fields shown on that card.
        optionStubs(names) {
            const before = inactiveOptions;
            inactiveOptions = new Set(JSON.parse(names));
            for (const name of inactiveOptions) {
                clearOptionState(name);
                if (!before.has(name)) globalThis.__cinder.refreshSettingComponents?.(name);
            }
            for (const name of before) if (!inactiveOptions.has(name)) {
                refreshPageOptions(name);
                globalThis.__cinder.refreshSettingComponents?.(name);
            }
        },

        // A plugin option was changed on the native settings page (ui/native_page.cpp): run its
        // onChange as Vencord does for every change, then update which options hidden() hides.
        settingChanged(name, key) {
            if (inactiveOptions.has(name)) return;
            const s = byName.get(name)?.settings;
            const d = s?.def?.[key];
            if (!d) return;
            try { if (d.onChange) runAs(settingsOwner(name), d.onChange, d, s.store[key]); } catch (e) { report(`${name} setting ${key} onChange`, e); }
            refreshHidden(s);
            redrawPluginRows(name);
        },

        // Metadata for the native plugin registry and settings page. Where the host lacks something
        // a plugin uses, also notes (its settings page shows them, one line each) and, when it can't
        // run here at all, unusable: true (its switch is off and can't be used). Neither is there
        // when nothing is missing. off: why this version of Discord has the plugin off (core/broken.h), or
        // that it can do nothing here (absentLine).
        // The types are the ones core/js.cpp reads, whatever the plugin has there. One plugin can't spoil
        // the list for the others: each becomes text by itself. One that can't be described at all is still
        // listed, so it can be switched off, but not started: its hooks aren't known.
        describe() {
            // A BigInt (Vencord's OptionType.BIGINT), or a value that contains itself, isn't JSON.
            const plain = v => { if (typeof v === "bigint") return String(v); try { JSON.stringify(v); return v ?? null; } catch { return null; } };
            // Half an emoji ("text".slice(0, 100)) stands alone as \ud83d in JSON: the core's parser refuses the whole list for it.
            // A short text of the plugin's own for a setting. Anything else there counts as nothing.
            const words = v => typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, 100) : undefined;
            const text = v => JSON.stringify(v).replace(/\\(?:u(d[89a-f][0-9a-f]{2})|.)/g, (all, half) => half ? "\\ufffd" : all);
            // A setting whose type isn't one of OptionType has no row. Said once: whoever writes the plugin looks for it.
            const shown = (p, key, type) => {
                if (Object.values(OptionType).includes(type)) return type;
                const name = `${p.name}.${key}`;
                if (!oddTypes.has(name)) { oddTypes.add(name); console.warn(`[Cinder] plugin ${p.name}: its setting ${key} isn't shown, its type isn't one of OptionType`); }
                return -1;
            };
            // Vencord's webpack patches: a plugin made for Discord's web app can have them, and nothing here applies them.
            const patchesWeb = p => { try { return Array.isArray(p.patches) && p.patches.length > 0; } catch { return false; } };
            const describeOne = p => ({
                ...(() => {
                    const notes = hostNotes(p);
                    return { ...(notes.length ? { notes } : {}), ...(hostUsable(p) ? {} : { unusable: true }) };
                })(),
                ...(offLine(p) ?? absentLine(p) ? { off: offLine(p) ?? absentLine(p) } : {}),
                // Only for a host that draws the settings itself: which of Discord's rows it can hide.
                ...(hostFull() && hidden.get(p.name).length ? { hides: hidden.get(p.name) } : {}),
                name: p.name,
                description: String(p.description ?? ""),
                ...authorsOf(p),
                ...saysOf(p),
                enabledByDefault: wantsOn(p) && !fromUser.has(p.name),
                ...(fromUser.has(p.name) && patchesWeb(p) ? { patches: true } : {}),
                required: requiredOf(p),
                hidden: !!p.hidden && !fromUser.has(p.name),
                protects: !!protects(p.name),
                ...(protects(p.name) ? { protected: protects(p.name) } : {}),   // for Cinder's question about a file that replaces it
                ...(typeof p.version === "string" ? { version: p.version } : {}),
                menus: Object.keys(p.contextMenus ?? {}),
                flux: Object.keys(p.flux ?? {}),
                gateway: [...Object.keys(p.gateway ?? {}), ...Object.keys(p.gatewaySend ?? {}).map(sendKey),
                    ...Object.keys(p.httpRequest ?? {}).map(k => "req:" + k), ...Object.keys(p.httpResponse ?? {}).map(k => "res:" + k),
                    ...Object.keys(p.httpBlock ?? {}).map(k => "block:" + k), ...Object.keys(p.httpUrl ?? {}).map(k => "url:" + k)]
                    .filter(k => k !== "send:undefined"),
                options: Object.entries(p.settings?.def ?? {})
                    .filter(([, d]) => d && typeof d === "object" && (!d.hidden || typeof d.hidden === "function"))
                    .map(([key, d]) => ({
                        key, type: shown(p, key, d.type), description: String(d.description ?? ""), default: plain(defaultOf(d)),
                        ...("ifUnreadable" in d ? { ifUnreadable: plain(d.ifUnreadable) } : {}),
                        options: d.type === OptionType.SELECT ? (d.options ?? []).map(o => ({ label: String(o.label), value: plain(o.value) })) : undefined,
                        title: words(d.displayName), placeholder: words(d.placeholder),
                        multiline: d.type === OptionType.STRING ? !!d.multiline : undefined,
                        min: d.type === OptionType.NUMBER && Number.isFinite(d.min) ? d.min : undefined,
                        max: d.type === OptionType.NUMBER && Number.isFinite(d.max) ? d.max : undefined,
                        // SLIDER: the -/+ buttons step between these points (Vencord's markers).
                        markers: d.type === OptionType.SLIDER && Array.isArray(d.markers)
                            ? d.markers.filter(m => typeof m === "number" && isFinite(m)).sort((a, b) => a - b) : undefined,
                        // Keep the marker buttons, but also accept a typed value when the slider allows it.
                        fineInput: d.type === OptionType.SLIDER && d.stickToMarkers === false ? true : undefined,
                        // Its page says why it can't be used, and shows what somebody has saved. Its default would look as if it was on.
                        ...(d.unavailable ? { unavailable: true, description: `${String(d.description ?? "").trim().replace(/([^.!?)])$/, "$1.")} ${d.unavailable}`.trim(),
                            ...(d.type === OptionType.BOOLEAN ? { default: false } : {}) } : {}),
                    })),
            });
            // (the names as they were registered)
            return `[${[...byName].map(([name, p]) => {
                try { refreshHidden(p.settings); } catch (e) { report(`${name}: which settings it hides`, e); }
                try { const t = text(describeOne(p)); unread.delete(name); return t; } catch (e) {
                    unread.add(name);
                    report(`${name}: can't be described, not started`, e);
                    const flag = k => says(() => p[k]), guards = !!protects(name);
                    return text({
                        name, description: "Cinder can't read what this plugin has, so it doesn't run. The log says why.", authors: [],
                        privacy: [], security: fromUser.has(name) ? [USER_SECURITY] : [],
                        enabledByDefault: !fromUser.has(name) && (flag("enabledByDefault") || flag("required")), required: requiredOf(p), protects: guards, hidden: false, menus: [], flux: [], options: [],
                        // (it doesn't run, but what it protects still comes here and is held back while it is on: down(), guardsSend)
                        gateway: guards ? Object.keys(FIELD_KEYS).flatMap(f => keysOf(p, f)) : [],
                    });
                }
            }).join(",")}]`;
        },

        // A plugin module evaluated again (core/js.cpp, CINDER_JS_DIR): between these two calls a
        // definePlugin() replaces the plugin of its name. endReload returns the names defined.
        beginReload() { reloading = []; },
        // What the core writes into the log of an error that nobody caught.
        errorText: (e, loading) => clean(isError(e) ? errorWords(e, loading) : fmt(e, true)),
        endReload() { const names = reloading ?? []; reloading = null; return JSON.stringify(names); },

        // A file of the user plugins folder is run between these two calls (core/js.cpp). endUser returns
        // what describe() says about the plugins it defined.
        // may: { name: version } of Cinder's own plugins that it replaces (the version decides nothing). before: [name] of what it defined with its files
        // from before, which runs until endUser("1"). After endUser("") it goes on as if nothing had been.
        beginUser(may, before, names) {
            declaredNative = new Set(JSON.parse(names || "[]"));
            usersOnly = true; defining = []; replaces = new Map(Object.entries(JSON.parse(may || "{}")));
            olds = new Set(JSON.parse(before || "[]"));
            // A first load can also fail after definePlugin, even after naming a
            // built-in to replace. Commit all definitions together at endUser.
            staged = [];
            nativeLoad++;
            nativeOfFile = null;
            loadingFile = { fns: [], timers: [], load: nativeLoad };
            ending = null;
        },
        // The stop() of a plugin from before can use up the time for this. Called again then, it goes on from there.
        endUser(ok = "1", pending = "") {
            ending ??= { file: loadingFile ?? { fns: [], timers: [] }, next: staged, gone: [...olds] };
            const { file: { fns, timers: ids, load }, next, gone } = ending;
            loadingFile = null;
            staged = null;
            // An empty staged list is a valid result only when evaluation has finished. Decide before
            // replacing the old version, so a failed load uses the same cleanup as an exception.
            const commit = ending.commit ??= ok === "1" && !(pending === "1" && next?.length === 0);
            if (next && commit) {
                for (; gone.length; gone.shift()) if (next.some(([p]) => p.name === gone[0])) forget(gone[0], true); else removeUser(gone[0]);
                for (; next.length; next.shift()) {
                    const [p, hides] = next[0], known = olds.has(p.name);
                    place(p, hides, !known && byName.has(p.name));
                    if (known) defining.push(p.name);
                }
            }
            const names = new Set(defining ?? []);
            const file = { fns: new WeakSet(fns), timers: ids, load };
            for (const name of names) {
                fileOf.set(name, file);
                if (nativeOfFile) nativeSides.set(name, nativeOfFile); else nativeSides.delete(name);
            }
            nativeOfFile = null;
            if (next && !commit) {   // nothing of it stays
                const nobody = "\x01";   // (no plugin can have this name)
                fileOf.set(nobody, file);
                forget(nobody);
            }
            defining = ending = null;
            declaredNative.clear();
            replaces.clear();
            return JSON.stringify(JSON.parse(globalThis.__cinder.describe()).filter(p => names.has(p.name)));
        },
        userNative(exports) { nativeOfFile = exports; },
        // The same for a plugin in runtime/plugins (tools/build_plugins.mjs).
        ourNative(name, exports, load) {
            if (!load) { nativeSides.set(name, exports); return; }
            const previous = nativeSides.get(name);
            nativeSides.set(name, exports);
            let actual;
            try {
                actual = load()?.name;
                if (typeof actual !== "string" || !actual) throw new Error("Missing plugin name for native helpers.");
            } finally {
                if (actual !== name) {
                    if (previous) nativeSides.set(name, previous); else nativeSides.delete(name);
                }
            }
            if (actual !== name) nativeSides.set(actual, exports);
        },
        removeUsers(names) { for (const name of JSON.parse(names)) removeUser(name); },

        // Starts/stops plugins to match their enabled settings.
        sync() {
            for (const p of plugins) globalThis.__cinder.syncOne(p.name);
        },
        // One plugin; core/js.cpp calls this per plugin, each with its own time budget.
        syncOne(name) {
            owner = null;   // as in tick()
            const p = byName.get(name);
            if (!p) return;
            const life = lifeOf(p);
            if (life.state === "cut" || isBusy(p)) return;   // (cutOff's timer comes here again)
            // Its hooks aren't known and its fields may throw: nothing of it runs, not even stop(). (One that runs already can be
            // switched off.)
            if (unread.has(name) && !p.started) {
                if (!isEnabled(p)) downCleared(p);
                else if (!p.cinderDown) downNotice(p, "can't be read", "It needs an update. Switch it off to go on without it.");
                return noteGuarded();
            }
            // A backup restore or an external edit has no individual onChange event.
            if (optionGenerations.has(name) && optionGenerations.get(name) !== N.settingsGen?.()) refreshPageOptions(name);
            if (!isEnabled(p)) { downCleared(p); if (!p.started) noteGuarded(); return stopPlugin(p); }
            if (life.offs !== offsOf(name)) stopPlugin(p);   // off and on again since the last look
            startPlugin(p);
        },

        // Also called from plugin code (FluxDispatcher.dispatch): the stores' part runs unowned,
        // each handler and listener under its own owner.
        // id (core/js.cpp's gateway events): the stores may have had it already (feedEarly).
        flux(type, frameText, id) {
            const fed = id ? fedEarly.get(id) : undefined;
            if (!fed) return runAs(null, fluxIn, undefined, type, frameText);
            fedEarly.delete(id);
            if (!fed.bad) runAs(null, () => { for (const _ of fluxSteps(type, fed.d, fed)) { } });
        },
        // From a gateway rewrite: the store update of a gateway event queued ahead of it.
        feedEarly(id, type, frameText) { runAs(null, feedEarly, undefined, id, type, frameText); },
        // A big gateway event in slices (core/js.cpp, core/flux_slices.h): fluxBegin, the pieces of
        // its frame, then fluxStep until it returns "" (each a call of its own). fluxAbort: the frame
        // did not cut; native hands it over whole (flux).
        fluxBegin(type) { sliced = { type, stack: [], root: undefined, bad: false, task: null }; },
        fluxPiece,
        fluxAbort() { sliced = null; },
        fluxStep,

        // Incoming gateway dispatches, before Phoenix sees them. Plugin `gateway: { TYPE(d) {} }`
        // handlers and addGatewayInterceptor() functions get the raw payload `d`; returning an
        // object replaces it, returning null (or false) drops the event, returning undefined keeps it.
        // Returns the new frame text, "DROP", or "" when nothing changed.
        // Outgoing commands arrive as type "send:<op>" (plugin `gatewaySend: { PRESENCE_UPDATE(d) {} }`);
        // those can be changed but not dropped. Plugins never see the account token: in an outgoing
        // payload that has one (IDENTIFY, RESUME) d.token is TOKEN_HIDDEN, and a changed frame goes
        // out with the real token in its place, whatever token the handlers returned.
        // parts: the caller takes "PARTS" (partsText) in place of a big frame's whole text. without: this plugin isn't asked.
        intercept(type, frameText, parts = false, without = undefined) {
            cutHandler = wholeAnswer = null;
            const fns = [];
            const outgoing = type.startsWith("send:");
            for (const p of plugins) {
                if (!p.started || p.name === without) continue;
                const fn = handlerOf(p, outgoing ? "gatewaySend" : "gateway", type);
                if (fn) fns.push([p.name, fn, p, p.name]);
            }
            for (const fn of gatewayInterceptors.get(type) ?? []) if (!without || ownerOf(fn) !== without) fns.push(["interceptor", fn, undefined, ownerOf(fn)]);
            // What others see of you (IDENTIFY's presence, a presence update): when a plugin that protects it is on but hasn't
            // started, or fails, the core leaves the activities out (core/presence_guard.h). "HOLD" says so.
            let held = PRESENCE_SENDS.has(type) && plugins.some(p => guardsSend(p, type) && !p.started);
            if (!fns.length) return held ? "HOLD" : "";
            let frame;
            try { frame = JSON.parse(frameText); } catch (e) { report(`intercept ${type}: bad frame`, e); return held ? "HOLD" : ""; }
            // Taken out before any handler runs, and only here: what handlers get, also after a failure, is
            // always made from own, never again from frameText.
            let token, own = null;
            if (outgoing && frame.d && typeof frame.d === "object" && typeof frame.d.token === "string") {
                token = frame.d.token;
                frame.d.token = TOKEN_HIDDEN;
                own = JSON.stringify(frame.d);
            }
            // What a handler that fails had changed so far goes: the next one gets the payload as it was before.
            // In a big frame (READY with all servers) that would cost a copy after each handler, so there the
            // changes of the ones before go too, and Discord's own frame is what is left.
            let changed = false, good = null, by;   // by: whose answer it is now
            let places = [];   // what changed, null when that isn't known
            const keeps = frameText.length <= BIG_FRAME, guarded = PRESENCE_SENDS.has(type) && fns.some(f => protects(f[3]));
            const asCame = () => own ?? (own = JSON.stringify(JSON.parse(frameText).d));
            const undo = (who, o, e) => {
                report(`${who} gateway ${type}`, e);
                if (guarded && protects(o)) held = true;   // (another one's failure goes back to good, which has what was hidden)
                changed = good !== null;
                places = changed ? null : [];
                frame.d = changed ? JSON.parse(good) : own !== null ? JSON.parse(own) : JSON.parse(frameText).d;
            };
            for (const [i, [who, fn, self, o]] of fns.entries()) {
                let r;
                try { r = runAs(o, fn, self, frame.d); } catch (e) { undo(who, o, e); continue; }
                const only = r && typeof r === "object" ? changesOf.get(r) : undefined;
                if (only) r = frame.d;
                if (guarded && protects(o)) {
                    // Only an answer that can be read, or none, is a pass; anything else holds. What it saw is what goes
                    // on from here, also what it or one before it only changed in place: never the frame as it came.
                    try {
                        const text = sendable(r === undefined ? frame.d : r), d = JSON.parse(text);
                        if (typeof r?.then === "function" || !readablePresence(type, d, asCame())) throw new TypeError("no payload");
                        frame.d = d;
                        if (!changed && text === asCame()) continue;
                        good = text;
                        changed = true;
                        by = [who, o];
                    } catch (e) { undo(who, o, e); }
                    continue;
                }
                if (r === null || r === false) { if (outgoing) continue; return "DROP"; }
                if (r === undefined) continue;
                if (/^(function|symbol|bigint)$/.test(typeof r)) { undo(who, o, new TypeError("no payload")); continue; }
                if (keeps && i < fns.length - 1) try { good = sendable(r); } catch (e) { undo(who, o, e); continue; }
                places = only && places ? places.concat(only) : null;
                frame.d = r;
                changed = true;
                by = [who, o];
            }
            if (!changed) return held ? "HOLD" : "";   // native sends the frame it had, byte for byte
            // The last one's answer, or what one after it changed in place, may be nothing that can be sent.
            const whole = () => {
                const d = sendable(token !== undefined && frame.d && typeof frame.d === "object" ? { ...frame.d, token } : frame.d);
                return `{${Object.keys(frame).map(k => `${JSON.stringify(k)}:${k === "d" ? d : JSON.stringify(frame[k])}`).join(",")}}`;
            };
            const answer = few => {
                try { return few && partsText(frame.d, places) || whole(); } catch (e) { undo(...by, e); return changed ? whole() : ""; }
            };
            const out = answer(parts && !keeps && !outgoing && places);
            if (out.startsWith("PARTS")) wholeAnswer = answer;
            return held ? "HOLD" + out : out;
        },
        interceptParts(type, frameText) { return globalThis.__cinder.intercept(type, frameText, true); },
        // What the core did with a "PARTS" answer: put into Discord's text ("1"), or not, as one of the places isn't in it ("").
        // Then it gets the whole text of that answer; no handler runs again.
        partsDone(put) {
            const answer = wholeAnswer;
            wholeAnswer = null;   // (it holds all of READY)
            return put ? "" : answer?.() ?? "";
        },
        // interceptParts was cut off by its time budget (core/js.cpp, for READY): again without the plugin that ran then, so
        // that the others' changes aren't lost for the whole session. "" when no plugin did.
        interceptAgain(type, frameText) {
            const slow = cutHandler;
            if (!slow) return "";
            console.warn(`${type}: ${slow} took too long, it goes on without that plugin's changes`);
            return globalThis.__cinder.intercept(type, frameText, true, slow);
        },
        onlyChanged,
        // A presence went out as it came (core/js.cpp): the hook wasn't in yet, or couldn't change it.
        presenceUnchecked() {
            const who = plugins.filter(p => guardsSend(p, "send:3") || guardsSend(p, "send:2")), names = who.map(p => p.name).join(", ");
            if (!names) return;
            console.warn(`presence: sent before ${names} could check it`);
            try { if (realFn("toast")) N.toast(`${shownNames(who)} couldn't check your activity this time, so others may see it. It is checked again with your next change of status or activity.`, "failure"); } catch { }
        },
        // The core left the activities out of a presence (see "HOLD"). Said once. They come with the next presence that is
        // checked; Cinder can't send one by itself yet.
        presenceHeld() {
            const who = plugins.filter(p => guardsSend(p, "send:3") || guardsSend(p, "send:2"));
            const late = who.filter(p => !p.started);
            const said = late.length ? late : who, names = said.map(p => p.name).join(", ");
            console.warn(`presence: ${names} ${late.length ? "hadn't started" : "failed or took too long"}; the activities were left out`);
            if (heldTold || !names) return;
            heldTold = true;
            try { if (realFn("toast")) N.toast(`Others see no activity of yours yet: ${shownNames(said)} wasn't ready to check it. It shows with your next change of status or activity.`, "failure"); } catch { }
        },

        // REST bodies (and "block:" / "url:" keys: blocked() and rewriteUrl() above).
        // key is "req:METHOD /route" or "res:METHOD /route" (snowflakes as :id). Plugin
        // `httpRequest: { "POST /channels/:id/messages"(body, req) {} }` / `httpResponse: {...}` handlers
        // and addHttpInterceptor() functions get the body (parsed JSON, or the raw string) and
        // { method, path, route, status, askedPath }; returning a value replaces the body, undefined
        // keeps it. path is the URL that was sent; askedPath the one Phoenix built (asked, from
        // core/http.cpp: set when an httpUrl handler replaced it), else the same as path.
        // A handler that returns CANCEL (__cinder.CANCEL; MessageEvents' { cancel: true }) stops a
        // request: the handlers after it aren't asked, and to a
        // host that can stop a request (host.full()) the answer is "CANCEL". The desktop core can't
        // (core/http.cpp only replaces the body): there a message or an edit is refused ("{}",
        // httpStep), and any other request goes with the changes made
        // before the cancel, which is logged. Never the body as it came once a protecting plugin
        // changed it, also when the call is cut off (holdFallback).
        // A handler may also return a promise (an answer from the network): see httpBody.
        // The core refused a request whose call was cut off (its time budget) while a protecting plugin
        // was still due (holdFallback): the note says why.
        httpCutOff(key) {
            if (!refusable(key)) return "";
            console.warn(`http ${key}: the plugins took too long to check it; refused`);
            stopToast(key, "the plugins took too long to check it");
            return "";
        },
        // The page of messages whose call was cut off: what is left of it, a part in each call. "more": call again.
        httpRest: () => restOfPage(),
        http(key, path, status, text, asked, requestId) {
            if (key.startsWith("block:")) return blocked(key, path) ? "BLOCK" : "";
            if (key.startsWith("url:")) return rewriteUrl(key, path);
            return httpBody(key, path, status, text, asked, requestId);
        },

        // A link Phoenix is about to open. Plugin `onOpenLink(url)` returns another URL to open
        // instead, false to not open it, or nothing to leave it. Returns "", "CANCEL" or a URL.
        openLink(url) {
            let cur = url;
            for (const p of plugins) {
                if (!can(p, "onOpenLink")) continue;
                let r;
                try { r = runAs(p.name, p.onOpenLink, p, cur); } catch (e) { report(`${p.name} onOpenLink`, e); continue; }
                if (r === false) return "CANCEL";
                if (typeof r === "string" && r) cur = r;
            }
            return cur === url ? "" : cur;
        },

        // A click on a message (from Phoenix's message row, see ui/click_actions.cpp). Runs every
        // plugin's onMessageClick(msg, channel, event), as Vencord's MessageEventsAPI does. Commands
        // that only Phoenix can run in that moment (start editing, start a reply) are queued by the
        // MessageActions / FluxDispatcher stand-ins and returned to the native side, which runs them
        // before the click goes on. Returns JSON { cmds, prevented, channel } or "" (nothing to do).
        // A name colour Phoenix would draw in its theme colour (voice user list, ...): the first
        // started plugin's userColor(kind, { guildId, userId, name }) answer, "#rrggbb" or a number.
        // "mention" (a "@Name" in chat or the message box) gives only the name Phoenix shows.
        // null: not known yet, ask again. Discord paints meanwhile, so a plugin only looks the answer up.
        // Returns the colour as a decimal 0xRRGGBB, "" to keep Phoenix's, or "?" for not known yet.
        // channelId only for "author"; colored (Phoenix has a role colour for the name) also for "memberList".
        userColor(kind, guildId, userId, name, colored, channelId) {
            let unknown = false;
            for (const p of colorPlugins) {
                if (!p.started) continue;
                try {
                    const c = runAs(p.name, p.userColor, p, kind, { guildId: guildId || undefined, userId: userId || undefined, name, colored, channelId });
                    const n = typeof c === "number" ? c : typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? parseInt(c.slice(1), 16) : -1;
                    if (n > 0 && n <= 0xffffff) return String(n);
                    if (c === null) unknown = true;
                } catch (e) { report(`${p.name} userColor`, e); }
            }
            return unknown ? "?" : "";
        },

        // userColor("voice", ..) where Discord's row only has the voice channel's id. A call outside a server has no role colours.
        voiceColor(channelId, userId) {
            const guildId = globalThis.__cinder.channelGuild?.(channelId);
            return guildId ? this.userColor("voice", guildId, userId, "", false, channelId) : "";
        },

        // Which painted texts are worth a userColor call, asked by the native side once a second:
        // "" (no plugin colours names), or JSON { headers }: the only names wanted as "roleHeader"
        // (plugins' roleHeaderNames()), null when some plugin doesn't say, so every short grey text is
        // asked about.
        userColorTexts() {
            const ps = plugins.filter(p => p.started && typeof p.userColor === "function");
            if (!ps.length) return "";
            const names = new Set();
            for (const p of ps) {
                if (typeof p.roleHeaderNames !== "function") return '{"headers":null}';
                try { for (const n of runAs(p.name, p.roleHeaderNames, p) ?? []) names.add(String(n)); }
                catch (e) { report(`${p.name} roleHeaderNames`, e); }
            }
            return JSON.stringify({ headers: [...names] });
        },

        // "/name ..." sent from the message box: true when a Cinder command ran (see @api/Commands,
        // which replaces this when a plugin uses it).
        runCommand() { return false; },
        hasCommand() { return false; },

        // Any text sent from the message box (ui/composer.cpp), before commands: a plugin's
        // refuseSend(channelId, text) returning true keeps it from being sent (the box is kept as it was).
        // Enter in the message box (ui/composer.cpp, the desktop core): the pre-send listeners that
        // can run on what was typed (@api/MessageEvents preSend). "CANCEL" keeps it from being sent,
        // the box as it was, as does "HOLD" (a protecting listener is still checking); "" sends it.
        // files: "1" when the message has files, "0" when it has none, else the core can't tell.
        preSend(text, channelId, files) {
            try { return typeof this.preSendAtEnter === "function" ? this.preSendAtEnter(text, channelId, files) : ""; }
            catch (e) { report("preSend", e); return ""; }
        },
        // preSend was cut off (over its time): "true" keeps the message in the box, when a plugin
        // that protects something has a pre-send listener (with a note to the user).
        preSendStuck() {
            try { return typeof this.preSendAtEnterStuck === "function" && this.preSendAtEnterStuck() ? "true" : "false"; }
            catch (e) { report("preSendStuck", e); return "false"; }
        },
        refuseSend(text, channelId) {
            for (const p of plugins) {
                if (!p.started) continue;
                let own;
                try { own = p.refuseSend; } catch (e) {
                    tellUnread(p, "refuseSend", e);
                    if (!protects(p.name)) continue;
                    stopToast("req:POST /channels/:id/messages", `${shownName(p.name)} (protects ${protects(p.name)}) can't be read`, SWITCH_OFF);
                    return true;
                }
                if (typeof own !== "function") continue;
                try {
                    if (runAs(p.name, own, p, channelId, text) === true) return true;
                } catch (e) { report(`${p.name} refuseSend`, e); }
            }
            return false;
        },

        // A click on a channel in a server's channel list (ui/channel_click.cpp): plugins'
        // onChannelClick(channel, event). True when one called event.preventDefault().
        channelClick(channelId, clicks) {
            if (!plugins.some(p => can(p, "onChannelClick"))) return false;
            const channel = globalThis.__cinder.channelById?.(channelId) ?? { id: channelId };   // not known yet: no type
            let prevented = false;
            const event = { detail: Number(clicks), button: 0, preventDefault() { prevented = true; }, stopPropagation() { } };
            for (const p of plugins) {
                if (!can(p, "onChannelClick")) continue;
                try { runAs(p.name, p.onChannelClick, p, channel, event); } catch (e) { report(`${p.name} onChannelClick`, e); }
            }
            return prevented;
        },

        // A sticker picked in the sticker picker that Phoenix would send at once (ui/composer_sticker.cpp):
        // a plugin's stickerToDraft(channelId) returning true puts it in the message box instead.
        stickerToDraft(channelId) {
            for (const p of plugins) {
                if (!can(p, "stickerToDraft")) continue;
                try {
                    if (runAs(p.name, p.stickerToDraft, p, channelId) === true) return true;
                } catch (e) { report(`${p.name} stickerToDraft`, e); }
            }
            return false;
        },

        messageClick(messageJson, clicks, keys) {
            let raw = JSON.parse(messageJson);
            if (raw.author === undefined) raw = globalThis.__cinder.findMessage?.(raw.id) ?? raw;
            if (!raw?.author?.id) return "";   // author unknown: never guess own vs. someone else's
            const msg = Object.assign(Object.create({ hasFlag(f) { return ((this.flags ?? 0) & f) === f; } }), raw, {
                interactionMetadata: raw.interactionMetadata ?? raw.interaction_metadata,
                deleted: raw.deleted === true,
            });
            // The channel as the stores know it: its permission overwrites decide whether you can reply.
            const channel = globalThis.__cinder.channelById?.(msg.channel_id)
                ?? { id: msg.channel_id, guild_id: msg.guild_id ?? globalThis.__cinder.channelGuild?.(msg.channel_id) ?? null };
            const k = JSON.parse(keys || "{}");
            let prevented = false;
            const event = {
                detail: Number(clicks), button: 0, shiftKey: !!k.shift, ctrlKey: !!k.ctrl, altKey: !!k.alt, metaKey: !!k.meta,
                cinderKeys: { backspace: !!k.backspace },
                preventDefault() { prevented = true; }, stopPropagation() { },
            };
            const cmds = [];
            uiQueue = cmds;
            try {
                for (const p of plugins) {
                    if (!can(p, "onMessageClick")) continue;
                    try { runAs(p.name, p.onMessageClick, p, msg, channel, event); } catch (e) { report(`${p.name} onMessageClick`, e); }
                }
                for (const fn of messageClickListeners) {
                    try { callOwned(fn, undefined, msg, channel, event); } catch (e) { report("message click listener", e); }
                }
            } finally {
                uiQueue = null;
            }
            return cmds.length || prevented ? JSON.stringify({ cmds, prevented, channel: msg.channel_id }) : "";
        },
        // MessageActions.jumpToMessage during a keybind: its reply/edit runs once the view moved.
        noteNavigate() { if (uiQueue) uiNavigated = true; },
        queueUiCommand(c) {
            if (!uiQueue || !c?.id) return false;
            uiQueue.push(c);
            return true;
        },

        decorationsFactories,
        memberListDecorators,
        decorates,
        // Text after the name in a server member list row: every member list decorator, joined.
        // "" = none. Called while Phoenix draws the row (ui/member_row.cpp).
        memberDecoration(guildId, userId, isOwner) {
            const user = globalThis.__cinder.userById?.(userId) ?? { id: userId };
            return decorate({ type: "guild", user, guildId, isOwner: isOwner === "1" });
        },
        // Text after the name in a DM list row (ui/dm_row.cpp): decorators with props.type "dm".
        dmDecoration(channelId, userId) {
            const channel = globalThis.__cinder.channelById?.(channelId) ?? { id: channelId };
            const uid = userId || dmUser(channel);
            if (!uid) return "";
            const user = globalThis.__cinder.userById?.(uid) ?? { id: uid };
            return decorate({ type: "dm", user, channel, isOwner: false });
        },
        // The name in those two rows: the first started plugin's listUserName(user, name, { guildId, channelId }) answer.
        // "" keeps Discord's name, as in a group, which is not one user's.
        rowName(guildId, channelId, userId, name) {
            if (!plugins.some(p => can(p, "listUserName"))) return "";
            const C = globalThis.__cinder, channel = channelId ? C.channelById?.(channelId) : undefined;
            if (channelId && channel?.type !== 1) return "";
            const id = userId || dmUser(channel);
            if (!id) return "";
            const user = C.userById?.(id) ?? { id }, where = guildId ? { guildId } : { channelId };
            for (const p of plugins) {
                if (!can(p, "listUserName")) continue;
                try {
                    const r = runAs(p.name, p.listUserName, p, user, name, where);
                    if (typeof r === "string" && r && r !== name) return r.slice(0, 200);
                } catch (e) { report(`${p.name} listUserName`, e); }
            }
            return "";
        },
        // Text shown after the time in a message's header: every decoration (addMessageDecoration and
        // plugins' renderMessageDecoration), joined. "" = none. Called while Phoenix draws the header.
        // The author name in a message header (ui/message_header.cpp): the first started plugin's
        // messageAuthorName(message, name) answer. "" keeps Phoenix's name, "\x01" = not known yet.
        messageAuthorName(messageJson, name) {
            if (!plugins.some(p => can(p, "messageAuthorName"))) return "";
            let raw = JSON.parse(messageJson);
            if (raw.author === undefined) raw = globalThis.__cinder.findMessage?.(raw.id) ?? raw;
            if (!raw?.author?.id) { globalThis.__cinder.wantMessage?.(raw?.id); return "\x01"; }
            raw.guild_id ??= globalThis.__cinder.channelGuild?.(raw.channel_id) ?? undefined;
            for (const p of plugins) {
                if (!can(p, "messageAuthorName")) continue;
                try {
                    const r = runAs(p.name, p.messageAuthorName, p, raw, name);
                    if (typeof r === "string" && r && r !== name) return r.slice(0, 200);
                } catch (e) { report(`${p.name} messageAuthorName`, e); }
            }
            return "";
        },

        // The name above a reply: the first started plugin's messageReplyName(answered, name, reply) answer.
        // answered: { id, channel_id, guild_id, author: { id } }, reply: { id, timestamp }. "" keeps Discord's name. without:
        // a plugin whose part the host does itself (the time, on a PC).
        messageReplyName(answeredJson, name, replyJson, without) {
            if (!plugins.some(p => p.name !== without && can(p, "messageReplyName"))) return "";
            let answered = JSON.parse(answeredJson);
            const reply = JSON.parse(replyJson), C = globalThis.__cinder;
            if (!answered.channel_id) answered = { ...C.findMessage?.(answered.id), ...answered };
            const user = answered.author?.id && !answered.author.username ? C.userById?.(answered.author.id) : undefined;
            if (user) answered.author = { ...user, ...answered.author };
            if (answered.channel_id) answered.guild_id ??= C.channelGuild?.(answered.channel_id) ?? undefined;
            for (const p of plugins) {
                if (p.name === without || !can(p, "messageReplyName")) continue;
                try {
                    const r = runAs(p.name, p.messageReplyName, p, answered, name, reply);
                    if (typeof r === "string" && r && r !== name) return r.slice(0, 200);
                } catch (e) { report(`${p.name} messageReplyName`, e); }
            }
            return "";
        },

        // The colour of that name (ui/message_header.cpp): plugins' userColor("author", ..). As userColor's
        // answer, or "\x01" = author not known yet.
        authorColor(messageJson, name, colored) {
            if (!plugins.some(p => can(p, "userColor"))) return "";
            let raw = JSON.parse(messageJson);
            if (raw.author === undefined) raw = globalThis.__cinder.findMessage?.(raw.id) ?? raw;
            if (!raw?.author?.id) { globalThis.__cinder.wantMessage?.(raw?.id); return "\x01"; }
            return this.userColor("author", raw.guild_id ?? globalThis.__cinder.channelGuild?.(raw.channel_id), raw.author.id, name, colored === "1", raw.channel_id);
        },

        // The colour of a name in a member list row (ui/member_row.cpp): plugins' userColor("memberList", ..).
        rowColor(guildId, userId, name, colored) {
            return plugins.some(p => can(p, "userColor")) ? this.userColor("memberList", guildId, userId, name, colored === "1") : "";
        },

        // ForceOwnerCrown: the guild's owner id, "" when the guild isn't known.
        guildOwner(id) {
            return String(globalThis.__cinder.guildOwnerId?.(id) ?? "");
        },

        // CallTimer: ms since this account joined its voice channel, -1 when unknown.
        voiceElapsed() {
            return String(globalThis.__cinder.myVoiceElapsed?.() ?? -1);
        },

        // The typing bar's text when more than three people type (plugins/typingTweaks/native.cpp):
        // the first started plugin's typingSeveralText() answer; "" keeps Phoenix's.
        typingSeveral() {
            for (const p of plugins) {
                if (!can(p, "typingSeveralText")) continue;
                try {
                    const t = runAs(p.name, p.typingSeveralText, p);
                    if (typeof t === "string" && t) return t.slice(0, 300);
                } catch (e) { report(`${p.name} typingSeveralText`, e); }
            }
            return "";
        },

        // Whose the two names in such a text are, for their colours: the plugin's typingSeveralNames(text) answer,
        // [{ name, color }, { name, color }] in the text's order, as "bytes,colour,bytes,colour". "" when unknown.
        typingSeveralNames(text) {
            const bytes = s => { let n = 0; for (const c of s) { const p = c.codePointAt(0); n += p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4; } return n; };
            for (const p of plugins) {
                if (!can(p, "typingSeveralNames")) continue;
                try {
                    const names = runAs(p.name, p.typingSeveralNames, p, text);
                    if (Array.isArray(names) && names.length === 2)
                        return names.map(n => `${bytes(String(n.name))},${/^#[0-9a-f]{6}$/i.test(n.color) ? parseInt(n.color.slice(1), 16) : -1}`).join(",");
                } catch (e) { report(`${p.name} typingSeveralNames`, e); }
            }
            return "";
        },

        // A string of the typing bar with avatars before the names (plugins/typingTweaks/native.cpp):
        // the first started plugin's typingDecorate(text) answer; "" keeps Phoenix's.
        typingDecorate(text) {
            for (const p of plugins) {
                if (!can(p, "typingDecorate")) continue;
                try {
                    const t = runAs(p.name, p.typingDecorate, p, text);
                    if (typeof t === "string" && t) return t.slice(0, 1000);
                } catch (e) { report(`${p.name} typingDecorate`, e); }
            }
            return "";
        },

        // ShowAllMessageButtons: the hover bar's extra button kinds for the selected channel ("0,1,3,...").
        messageExtraKinds() {
            return globalThis.__cinder.messageExtraKinds?.() ?? "";
        },

        // Favourite emoji for the native autocomplete sort (FavoriteEmojiFirst): ids / unicode, one per line.
        favoriteEmojis() {
            return (globalThis.__cinder.favoriteEmojiList?.() ?? []).join("\n");
        },

        // The name of a server channel list row (ui/channel_list.cpp): plugins' channelListName(channel,
        // name). "" keeps Phoenix's name.
        channelListName(channelId, name) {
            if (!plugins.some(p => can(p, "channelListName"))) return "";
            const channel = globalThis.__cinder.channelById?.(channelId);
            if (!channel?.guild_id) return "";
            for (const p of plugins) {
                if (!can(p, "channelListName")) continue;
                try {
                    // A string, or elements: their text, with <svg> drawn inline as in decorators.
                    const t = runAs(p.name, () => { const r = p.channelListName(channel, name); return typeof r === "string" ? r : r == null ? "" : textOf(r); });
                    if (t && t !== name) return t.slice(0, 400);
                } catch (e) { report(`${p.name} channelListName`, e); }
            }
            return "";
        },

        messageDecoration(messageJson, hoverReady) {
            if (!decorationsFactories.size && !plugins.some(p => can(p, "renderMessageDecoration"))) return "";
            let raw = JSON.parse(messageJson);
            if (raw.author === undefined) raw = globalThis.__cinder.findMessage?.(raw.id) ?? raw;
            if (!raw?.author?.id) { globalThis.__cinder.wantMessage?.(raw?.id); return "\x01"; }   // not known yet: load it, ask again later
            const message = Object.assign(Object.create({ hasFlag(f) { return ((this.flags ?? 0) & f) === f; } }), raw);
            const channel = { id: raw.channel_id, guild_id: raw.guild_id ?? globalThis.__cinder.channelGuild?.(raw.channel_id) ?? null };
            const props = { message, channel, compact: false, author: { nick: raw.member?.nick ?? raw.author.global_name ?? raw.author.username }, decorations: { 0: null, 1: [] } };
            const parts = [];
            const add = (who, fn, o) => {
                try { const t = runAs(o, () => trimText(textOf(fn(props)))); if (t) parts.push(t); } catch (e) { report(`${who} message decoration`, e); }
            };
            // Tooltips in the decorations go after U+001E: Phoenix shows them under the full date in
            // the time's own tooltip (ui/message_header.cpp).
            // (Discord's Tooltip adds its text to __cinder.tipSink while it is set: @webpack/common.)
            const tips = globalThis.__cinder.tipSink = [];
            try {
                for (const [key, fn] of decorationsFactories) {
                    const o = ownerOf(fn);
                    if (key === "platform-indicator" && o === "PlatformIndicators" && hostPlatform() === "windows") {
                        // Keep the timestamp fallback until the host has handled a mouse move.
                        tips.iconStart = hoverReady === "1" ? tips.length : -1;
                        wideIcons = true;
                        try { add(key, fn, o); } finally { tips.iconStart = undefined; wideIcons = false; }
                    } else add(key, fn, o);
                }
                for (const p of plugins) if (can(p, "renderMessageDecoration")) add(p.name, q => p.renderMessageDecoration(q), p.name);
            } finally { globalThis.__cinder.tipSink = null; }
            const text = parts.join("  ·  ");
            return text && tips.length ? `${text}\x1e${tips.join("\n")}` : text;
        },

        messageMenu, messageMenus, messageMenusRest, menuAction, navMenu, openContextMenu, mayHideRow, hidesRows: name => hidden.get(name) ?? [], iconSvg,
        menuActionCurrent: (pluginName, id) => !!currentMenuAction(pluginName, id),
        fetchDone: (...a) => globalThis.__cinderFetchDone(...a),
        fileDone: (...a) => globalThis.__cinderFileDone?.(...a),
        fileSaved: (...a) => globalThis.__cinderFileSaved?.(...a),
        // A file of a plugin's own (cinder/native): "" or why it isn't written.
        writeData: (plugin, name, data) => new Promise(done => {
            const id = String(++dataTurn);
            dataWaits.set(id, done);
            if (!N.pluginData("write", plugin, name, data, id)) dataWaits.delete(id), done("the file could not be written");
        }),
        dataWritten(id, problem) { const done = dataWaits.get(id); dataWaits.delete(id); done?.(problem); },
        keyDown,
        dropLoginKeys: () => dropKeyCmds("the login changed"),
        restDone: (...a) => globalThis.__cinderRestDone?.(...a),
        themeChanged,
        accountsChanged() { },   // one or two accounts are connected (cinder/accounts.js)

        // core/js.cpp calls this first thing in its next call into JS after one was cut off by its
        // time budget. QuickJS's interrupt can't be caught, so no finally of the call ran: the owner
        // it set, the plugins in the middle of their start or stop and currentPlugin are stale.
        // At an entry from native code nothing runs yet, so none of them applies. A wait inside a
        // request (waitHere) that was cut off never got to its finally either: without this every
        // later wait would return at once, as if nested.
        // Nothing here switches one of Cinder's plugins off. A start or a stop that was cut off is undone from the JS thread's
        // next turn (cutOff). Until a protecting plugin runs again, its routes are held back (down()).
        afterInterrupt() {
            const slow = cutHandler = owner;   // the finally that puts it back didn't run
            owner = null;
            if (!takeCut()) wentWrong(slow, "It took too long, so Cinder stopped it.");
            waitDepth = 0;
            globalThis.__cinder.currentPlugin = undefined;
            for (const p of [...plugins]) if (isBusy(p)) cutOff(p);
        },

        // Runs due timers; returns ms until the next one (-1: none).
        // A timer's callback runs under the timer's owner.
        tick() {
            // Each call into plugin code sets its owner and puts the previous one back; a call cut
            // off by the time budget (uncatchable) may not have. Nothing runs under an owner here.
            owner = null;
            const next = runTimers(() => true);
            owner = null;
            return next;
        },
    };
})();

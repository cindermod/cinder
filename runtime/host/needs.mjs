// What a plugin needs from a host, found from the plugin file itself (docs/host-contract.md, "What a plugin needs").
// Its author writes none of this down.
//   needsOf(plugin, code, host, cpp, instead) -> { needs, also }
//     plugin   the definePlugin object
//     code     its file, bundled by esbuild as a CommonJS module, so without what it doesn't use
//     host     { fields(plugin), menus, startsItself(plugin) } of js/cinder.js, and features and choices of contract.json
//              guarding: the features with which it protects something (build.mjs)
//     cpp      whether C++ files lie next to it. They run on desktop only
//     instead  the features that do here what those do, { id, functions }: helpers in features/
//   needs   what it doesn't work without. A list inside it: one of those is enough
//   also    what else it uses. It works without, and its settings say what is missing

// What an import stands for. "*Store" is every name that ends like that, "A.b" only the b of A. A new function in js/ that needs something
// of the host gets its place here; test/needs_test.mjs says when one is missing.
export const IMPORTS = {
    "@webpack/common": {
        "Toasts showToast": "toast", "Clipboard ClipboardUtils": "clipboard", "NavigationRouter": "navigate",
        "MessageActions.jumpToMessage": "navigate",
        "MessageActions.deleteMessage MessageActions.sendGreetMessage MessageActions._sendMessage": "rest", "RestAPI UserUtils": "rest", "openModal openModalLazy Modal": "modal", "ContextMenuApi": "menu.element",
        "FluxDispatcher.subscribe": "gateway.events", "FluxDispatcher.dispatch": "gateway.inject", "DraftStore": "composer.text", "*Store": "gateway.events",
    },
    "cinder/stores": { "*Store accountGeneration": "gateway.events" },
    "cinder/rest": { "RestAPI": "rest" },
    "cinder/canvas": { "decodeImage loadImage": "image.decode" },
    "cinder/ui": { "addElementContextMenu": "menu.element" },
    "@utils/clipboard": { "copyToClipboard": "clipboard", "copyWithToast": "clipboard toast" },
    "@utils/discord": {
        "getCurrentChannel getCurrentGuild": "gateway.events", "copyWithToast": "clipboard toast", "openPrivateChannel openUserProfile": "navigate",
        "openInviteModal": "links", "insertTextIntoChatInputBox": "composer.text", "openImageModal": "modal", "sendMessage": "rest",
    },
    "@utils/misc": { "openUrl": "links", "requestRedraw": "redraw" },
    "@utils/modal": { "openModal openModalLazy ModalAPI": "modal" },
    "@components/Button": { "LinkButton": "links" },
    "@components/Link": { "Link": "links" },
    "@api/Assets": { "addAssetOverride": "assets" },
    "@api/Badges": { "addProfileBadge": "http.response" },
    "@api/ChatButtons": { "addChatBarButton": "slot.chatbar" },
    "@api/Commands": { "registerCommand": "commands", "sendBotMessage": "answer" },
    "@api/Gateway": { "addGatewayInterceptor": "gateway.rewrite", "addGatewaySendInterceptor": "gateway.send", "watchGatewayDispatch": "gateway.events" },
    "@api/LoadingQuotes": { "setLoadingQuotes": "loading.quotes" },
    "@api/MemberListDecorators": { "addMemberListDecorator": "text.memberRow text.dmRow" },
    "@api/MessageAccessories": { "addMessageAccessory": "slot.message" },
    "@api/MessageDecorations": { "addMessageDecoration": "text.messageHeader" },
    "@api/MessageEvents": { "addMessagePreSendListener addMessagePreEditListener": "message.send", "addMessageClickListener": "message.click" },
    "@api/MessageUpdater": { "updateMessage": "gateway.inject" },
    "@api/Notices": { "showNotice": "notice" },
    "@api/Notifications": { "showNotification": "notify" },
    "@api/ServerList": { "addServerListElement": "slot.serverList" },
    "@api/Upload": { "openFile": "files.pick", "uploadFiles sendFiles fetchMessage addFilesToMessage": "rest" },
};
const COMPONENT = 6;   // OptionType in js/cinder.js

function imported(module, name) {
    for (const [names, features] of Object.entries(IMPORTS[module] ?? {}))
        if (names.split(" ").some(n => n[0] === "*" ? name.endsWith(n.slice(1)) : n === name)) return features.split(" ");
    return [];
}

// The code without what stands in its texts and regular expressions: "try fetch()" isn't a call. For code that esbuild
// has written, so with every template turned into texts and without comments.
export const bare = code => code.replace(/(?<=^|[=(,:!&|?{};\n>[]|\breturn)(\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])*\/[a-z]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m, space) => space === undefined ? '""' : `${space}/ /`);

export function needsOf(plugin, code, { fields, menus, startsItself, guarding = [], features, choices }, cpp, instead = []) {
    const uses = new Set();
    // It ends a reply that the message box ends by itself: that goes no further than the runtime (js/@webpack/common.js).
    code = code.replace(/\w+\.FluxDispatcher\.dispatch\(\{\s*type: "DELETE_PENDING_REPLY"/g, "({ type: 0");
    // esbuild: var import_common = require("@webpack/common"); ... (0, import_common.showToast)("...")
    for (const [, variable, module] of code.matchAll(/\bvar (\w+) = (?:__toESM\()?require\("([^"]+)"\)/g)) {
        for (const [, name, part] of code.matchAll(new RegExp(`\\b${variable}\\.(\\w+)(?:\\.(\\w+))?`, "g"))) for (const f of [...imported(module, name), ...part ? imported(module, `${name}.${part}`) : []]) uses.add(f);
        const text = [...code.matchAll(new RegExp(`\\b${variable}\\.\\w+\\)?\\(\\s*"([^"]+)"`, "g"))].map(m => m[1]);
        if (module === "@api/Http") for (const kind of text) uses.add(`http.${kind}`);
        if (module === "@api/ContextMenu") for (const id of text) if (menus[id]) uses.add(menus[id]);
    }
    const plain = bare(code);
    if (/(?<![.\w])fetch\(/.test(plain)) uses.add("fetch");
    if (/(?<![.\w])(?:window\.|globalThis\.)?open\(/.test(plain)) uses.add("links");
    for (const f of features) if (f.id !== "core" && f.functions.some(n => new RegExp(`(?:\\bN|__native)\\)?\\??\\.${n}\\b`).test(plain))) uses.add(f.id);
    // What it asks about itself, it has another way for.
    const asks = new Set([...code.matchAll(/\bhost(?:Has|State)\)?\("([^"]+)"\)/g)].map(m => m[1]));
    if (Object.values(plugin.settings?.def ?? {}).some(d => d?.type === COMPONENT)) uses.add("settings.component");

    // What can start it, besides its own start(). A choice works where the place in Discord is that reads it.
    const ways = fields(plugin), hooks = [...new Set([...instead.map(i => i.id), ...Object.keys(plugin.choices ?? {}).map(c => `hook.${choices[c].hook}`)])];
    ways.delete("choices");
    if (ways.has("activity.hide") || ways.has("activity.own")) ways.delete("gateway.send");   // phones do the same another way
    for (const h of hooks) ways.add(h);

    const needs = [...plugin.requires ?? []];
    const one = list => { if (list.length && !list.some(f => needs.includes(f))) needs.push(list.length > 1 ? list : list[0]); };
    // One that protects something needs all of what it does that with.
    needs.push(...guarding.filter(f => !needs.includes(f)));
    // C++ runs on desktop only, and a plugin that calls its own can't do without it, unless a feature does that here.
    // A choice takes its place too. Its start() is for the C++, so here that starts nothing.
    const own = /\b(\w+) = VencordNative\.pluginHelpers/.exec(code)?.[1];   // Native?.x() and Native.x?.() ask first
    const helps = new Set(instead.flatMap(i => i.functions)), calls = own ? [...plain.matchAll(new RegExp(`\\b${own}\\.(\\w+)\\(`, "g"))].map(m => m[1]) : [];
    // One that looks for a function first (if (!Native.x) return) knows that it may be missing. test/phone_plugins_test.mjs sees whether
    // it really calls none that isn't there.
    const looks = own && new RegExp(`\\b${own}\\.\\w+\\b(?!\\s*(?:\\?\\.)?\\()`).test(plain);
    if (cpp && !ways.size && !needs.length || !looks && calls.some(f => !helps.has(f))) needs.push("cpp");
    if (cpp) one(hooks);
    if (cpp || !startsItself(plugin)) one([...ways]);
    const known = new Set(needs.flat());
    return { needs, also: [...new Set([...ways, ...uses])].filter(f => !known.has(f) && !asks.has(f)) };
}

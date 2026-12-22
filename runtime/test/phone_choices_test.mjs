// What plugins want Discord to decide differently (docs/host-contract.md, "Choices"): the ten plugins that
// use it, from their normal files, against the places in Discord's React Native client that read a choice
// (runtime/host/react-native/hook.*.js). Those are written anew after Discord 359.0, as deep as Cinder looks.
import { startPhone } from "./phone.mjs";
import { makeBox } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { React, jsxRuntime, mount } from "./phone_react.mjs";
import { check, done, ok } from "./harness.mjs";

const { jsx, jsxs } = jsxRuntime;
const memo = type => ({ $$typeof: Symbol.for("react.memo"), type });
const SHARED = "../discord_common/js/shared/shared-constants/", GIF = "modules/gif_picker/native/";
const P = { emoji: "utils/AutocompleteUtils.tsx", emojiStore: "modules/emojis/EmojiStore.tsx", links: "stores/MaskedLinkStore.tsx", markup: "modules/messages/native/renderer/MarkupParsers.tsx", dots: "design/void/Ellipsis/native/Ellipsis.tsx", forum: "modules/forums/ForumChannelStore.tsx",
    counter: "modules/chat_input/native/accessories/ChatInputCharCounter.tsx", max: "modules/messages/useMessageMaxLength.tsx", picker: `${GIF}GIFPicker.tsx`, start: `${GIF}GIFPickerCategoriesPage.tsx`, tabs: "modules/expression_picker/native/ExpressionPicker.tsx" };

function makePlaces() {
    const x = { log: [], favorites: [{ src: "https://gif/1", url: "https://gif/1", id: "1" }], sheet: { expandActionSheet() { x.log.push("expanded"); } } };
    const lazy = make => [make, [], "lazy"];
    x.files = {
        "npm:moment": () => {
            let round = Math.round;
            const moment = years => ({ fromNow: () => `${round(years)} years ago` });
            return Object.assign(moment, { relativeTimeThreshold() { }, locale() { }, relativeTimeRounding: f => f === undefined ? round : (round = f, true) });
        },
        [`${SHARED}ForumLayout.tsx`]: () => ({ ForumLayout: { DEFAULT: 0, LIST: 1, GRID: 2 } }),
        [`${SHARED}ThreadSortOrder.tsx`]: () => ({ ThreadSortOrder: { LATEST_ACTIVITY: 0, CREATION_DATE: 1 } }),
        [P.emojiStore]: lazy(() => ({ default: { getDisambiguatedEmojiContext: guild => (x.log.push(["context", guild]), { isFavoriteEmojiWithoutFetchingLatest: e => x.liked.includes(e.name) }) } })),
        // Discord's search: the best first, then cut. 0: all of them.
        [P.emoji]: lazy(() => ({ default: { queryEmojiResults({ query, maxCount = 10 }) {
            const found = x.emoji.filter(e => e.name.includes(query)), cut = l => maxCount > 0 ? l.slice(0, maxCount) : l;
            return { emojis: { unlocked: cut(found.filter(e => !e.locked)), locked: found.filter(e => e.locked) }, more: 1 };
        } } })),
        [P.links]: lazy(() => { class MaskedLinkStore { isTrustedDomain(url) { return new URL(url).hostname === "discord.com"; } isTrustedProtocol() { return false; } } return { default: new MaskedLinkStore() }; }),
        [P.markup]: lazy(() => {
            const kept = new Map();
            return { parseMessageMarkup(message, content, hideLink, inline) {
                if (!kept.has(message)) kept.set(message, { inline, made: x.log.push("parsed"), content: hideLink && message.embeds.length === 1 && content.content === message.embeds[0].url ? [] : [content.content] });
                return kept.get(message);
            } };
        }),
        [P.dots]: lazy(() => ({ default: memo(({ dotStyle }) => { React.useState(0); return jsx("Moving", { style: dotStyle }); }) })),
        [P.forum]: lazy(() => {
            // zustand: a state is a copy of the one before with what was set
            let state;
            const api = Object.assign(() => state, { getState: () => state });
            const channels = x.channels = { 7: { defaultForumLayout: 1, defaultSortOrder: 1, getDefaultLayout() { return this.defaultForumLayout; }, getDefaultSortOrder() { return this.defaultSortOrder; } } };
            const first = {
                channelStates: {},
                getChannelState(id) { if (id === null) return { layoutType: 1, sortOrder: 1 }; const c = channels[id]; return state.channelStates[id] ?? { layoutType: c.getDefaultLayout(), sortOrder: c.getDefaultSortOrder(), tagSetting: 1 }; },
                setChannelState(id, more) { const now = first.getChannelState(id); state = Object.assign({}, state, { channelStates: { ...state.channelStates, [id]: { ...now, ...more } } }); },
            };
            state = first;
            return { useForumChannelStoreApi: () => api, useForumChannelStore: id => api().getChannelState(id) };
        }),
        [P.max]: lazy(() => ({ default: () => 2000, getMaxMessageLength: () => 2000 })),
        [P.counter]: lazy(() => ({ default: memo(({ ref, style }) => {
            const [n, set] = React.useState(0);
            React.useImperativeHandle(ref, () => ({ onMessageLengthChanged: set }), []);
            return n - 2000 >= -200 ? jsx("Left", { style, children: String(2000 - n) }) : null;
        }) })),
        [P.start]: lazy(() => ({ default: memo(({ favoritesCategory, onSelectCategory }) => jsx("Tiles", { favorites: favoritesCategory, onSelectCategory })) })),
        [P.picker]: lazy(r => ({ default: memo(({ bottomSheetRef, initialQuery, onPressGIF, hideFavorites }) => {
            const [type, setType] = React.useState(null), items = type === "FAVORITES" ? x.favorites : [];
            const favoritesCategory = x.favorites.length && !hideFavorites ? { type: "FAVORITES", name: "Favorites" } : undefined;
            const select = t => { setType(t); bottomSheetRef.current?.expandActionSheet(); };
            const [query, setQuery] = React.useState(initialQuery);
            if (query) return jsx("Results", { query, clear: () => setQuery("") });
            return items.length ? jsx("Favorites", { back: () => setType(null), press: () => onPressGIF(items[0]) }) : jsx(r(P.start).default, { favoritesCategory, onSelectCategory: select });
        }) })),
        [P.tabs]: lazy(r => ({ default: memo(props => jsx(r(P.picker).default, { bottomSheetRef: props.bottomSheetRef, onPressGIF: props.onPressGIF, initialQuery: props.initialGifQuery, hideFavorites: props.hideGifFavorites })) })),
    };
    // What a tap on a link does: utils/MaskedLinkUtils.tsx and lib/getOnClick.tsx, in Discord's order.
    x.tapLink = (p, url) => {
        if (/\.exe$/.test(url)) return "dangerous file";
        if (/blocked/.test(url)) return "blocked site";
        const store = p.discord.r(P.links).default, scheme = new URL(url).protocol;
        if (!/^https?:$/.test(scheme)) return store.isTrustedProtocol(url) ? "opened" : "other scheme";
        return store.isTrustedDomain(url) ? "opened" : "leaving Discord";
    };
    // The box above the keyboard with emoji, GIFs and stickers.
    x.openTabs = (p, more = {}) => mount(jsx(p.discord.r(P.tabs).default, { bottomSheetRef: { current: x.sheet }, channel: { id: "1" }, inPortalKeyboard: true, onPressGIF(g) { x.log.push(["sent", g.url]); }, ...more }));
    return x;
}
const start = async (plugins, options = {}) => {
    const x = makePlaces(), box = makeBox();
    const p = await startPhone({ plugins, system: others(), ...options, discord: { ...makeDiscord().files, ...box.files, ...x.files, ...options.files } });
    for (const path of Object.values(P)) p.discord.r(path);   // Discord has used all of it
    p.next = async () => { p.tick(60); await p.settle(); };
    await p.settle();
    return { x, p, box };
};
const bad = p => [p.failed, p.reports.filter(r => r !== "running" && r !== "messages"), p.log.filter(l => l.startsWith("error"))];
const HOOKS = ["emojiAutocomplete", "linkTrust", "relativeTime", "imageLink", "typingDots", "forumDefaults", "charCounter", "gifPicker"].map(h => `hook.${h}`);

{   // ---- without a plugin everything is Discord's ----
    const { x, p } = await start([]);
    check("every place is found", HOOKS.map(p.state), HOOKS.map(() => "yes"));
    check("links", ["https://discord.com/a", "https://x.org", "https://x.org/a.exe", "https://blocked.org", "steam://x"].map(u => x.tapLink(p, u)), ["opened", "leaving Discord", "dangerous file", "blocked site", "other scheme"]);
    check("times", p.discord.r("npm:moment")(7.6).fromNow(), "8 years ago");
    check("dots", mount(jsx(p.discord.r(P.dots).default, {})).all("Moving").length, 1);
    check("a forum", p.discord.r(P.forum).useForumChannelStore("7"), { layoutType: 1, sortOrder: 1, tagSetting: 1 });
    const root = x.openTabs(p);
    ok("the GIF picker opens on its start page, with the sheet it was given", root.all("Tiles").length === 1);
    root.all("Tiles")[0].props.onSelectCategory("FAVORITES");
    root.all("Favorites")[0].props.press();
    check("a tap sends", x.log, ["expanded", ["sent", "https://gif/1"]]);
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- AlwaysTrust: only "leaving Discord" ----
    const { x, p } = await start(["alwaysTrust"]);
    check("links", ["https://discord.com/a", "https://x.org", "https://x.org/a.exe", "https://blocked.org", "steam://x"].map(u => x.tapLink(p, u)), ["opened", "opened", "dangerous file", "blocked site", "other scheme"]);
    check("its page says what stays", p.status("AlwaysTrust").notes.length === 1 && /still warns about files/.test(p.status("AlwaysTrust").notes[0]), true);
    globalThis.__link.native.settingSet("AlwaysTrust", "domain", "false");
    p.host.from(0, "settings.component", "changed", JSON.stringify(["AlwaysTrust", "domain"]));
    await p.next();
    check("its option", x.tapLink(p, "https://x.org"), "leaving Discord");
}
{   // ---- DontRoundMyTimestamps, NoTypingAnimation: on, off ----
    const { p } = await start(["dontRoundMyTimestamps", "noTypingAnimation"]);
    const years = () => p.discord.r("npm:moment")(7.6).fromNow(), dots = () => mount(jsx(p.discord.r(P.dots).default, { dotStyle: "own" }));
    check("round down", years(), "7 years ago");
    check("three still dots, in the style they were given", [dots().all("Moving").length, dots().all("View").length, dots().all("View")[1].props.style[1]], [0, 4, "own"]);
    p.setPlugin("DontRoundMyTimestamps", false); p.setPlugin("NoTypingAnimation", false);
    await p.next();
    check("switched off", [years(), dots().all("Moving").length], ["8 years ago", 1]);
}
{   // ---- ImageLink ----
    const { x, p } = await start(["imageLink"]);
    const parse = p.discord.r(P.markup).parseMessageMarkup, link = "https://x/a.png", m = { content: link, embeds: [{ url: link }] };
    check("the link stays", parse(m, m, true, false).content, [link]);
    parse(m, m, true, false);
    check("made once", x.log, ["parsed"]);
    check("Discord's other uses are as before", [parse(m, m, false, false).content, parse({ ...m }, m, false, true).inline], [[link], true]);
    p.setPlugin("ImageLink", false);
    await p.next();
    const n = { ...m };
    check("switched off, also for a message seen before", [parse(n, n, true).content, x.log.length], [[], 4]);
}
{   // ---- OverrideForumDefaults: how a forum opens, and nothing that Discord saves ----
    const { x, p } = await start(["overrideForumDefaults"], { settings: { OverrideForumDefaults: { defaultLayout: 2, defaultSortOrder: 0 } } });
    const { useForumChannelStore: use, useForumChannelStoreApi: api } = p.discord.r(P.forum);
    check("gallery, recently active", use("7"), { layoutType: 2, sortOrder: 0, tagSetting: 1 });
    check("what Discord's settings page would send back to the server", [x.channels[7].getDefaultSortOrder(), x.channels[7].defaultForumLayout], [1, 1]);
    api().getState().setChannelState("7", { layoutType: 1 });
    check("a change of the user counts, and the rest stays as it was on screen", use("7"), { layoutType: 1, sortOrder: 0, tagSetting: 1 });
    check("no forum", use(null), { layoutType: 1, sortOrder: 1 });
}
{   // ---- FavoriteEmojiFirst, NoServerEmojis: the list while typing ":" ----
    const run = async (plugins, shown) => {
        const { x, p } = await start(plugins, { settings: { NoServerEmojis: shown ? { shownEmojis: shown } : {} } });
        x.liked = ["catz", "cat9"];
        x.emoji = [...Array.from({ length: 12 }, (_, i) => ({ name: `cat${i}` })), { name: "catz", id: "1", guildId: "2" }, { name: "cato", id: "2", guildId: "3" }, { name: "catp", id: "3" }, { name: "catl", id: "4", guildId: "3", locked: true }];
        const ask = more => { const r = p.discord.r(P.emoji).default.queryEmojiResults({ query: "cat", channel: { getGuildId: () => "2" }, maxCount: 4, ...more }); return [r.emojis.unlocked.map(e => e.name).join(" "), r.emojis.locked.length, r.more]; };
        return { x, p, ask };
    };
    check("without them", (await run([])).ask(), ["cat0 cat1 cat2 cat3", 1, 1]);
    let r = await run(["favoriteEmojiFirst"]);
    check("favorites first, also one that didn't make Discord's cut; the list is as long as before", r.ask(), ["cat9 catz cat0 cat1", 1, 1]);
    check("what Discord locks stays locked", (r.x.liked = ["catl"], r.ask()), ["cat0 cat1 cat2 cat3", 1, 1]);
    r.x.liked = ["catz"];
    check("the bar that suggests emoji for words is left alone", r.ask({ matchComparator() { } }), ["cat0 cat1 cat2 cat3", 1, 1]);
    r = await run(["noServerEmojis"]);
    check("no emoji of servers; a pack isn't one", r.ask({ maxCount: 0 }), ["cat0 cat1 cat2 cat3 cat4 cat5 cat6 cat7 cat8 cat9 cat10 cat11 catp", 0, 1]);
    r = await run(["noServerEmojis", "favoriteEmojiFirst"], "currentServer");
    check("those of the server that is typed in, together with favorites", r.ask({ maxCount: 0 })[0].split(" ").filter(n => !/\d/.test(n) || n === "cat9"), ["cat9", "catz", "catp"]);
    check("in another server, without asking the plugin again", r.ask({ maxCount: 0, channel: { getGuildId: () => "3" } })[0].includes("cato"), true);
    check("in a private chat", r.ask({ maxCount: 0, channel: { getGuildId: () => null } })[0].split(" ").filter(n => n === "catz" || n === "cato"), []);
    r = await run(["noServerEmojis"], "all");
    check("everything: Discord's list", r.ask()[0], "cat0 cat1 cat2 cat3");
    r = await run(["favoriteEmojiFirst"]);
    r.x.liked = undefined;
    check("an error: Discord's list", [r.ask()[0], r.p.reports.includes("emoji")], ["cat0 cat1 cat2 cat3", true]);
}
{   // ---- CharacterCounter ----
    const { p } = await start(["characterCounter"]);
    const ref = { current: null }, root = mount(jsx(p.discord.r(P.counter).default, { ref, style: "place" }));
    root.tree();
    const type = n => { ref.current.onMessageLengthChanged(n); return [root.all("Text").map(t => t.children.join("")), root.all("Left").map(t => t.children.join(""))]; };
    check("nothing typed: nothing", type(0), [[], []]);
    check("always, in Discord's place", [type(123), root.all("Text")[0].props.style], [[["123/2000"], []], "place"]);
    check("close to the limit it is Discord's", [type(1799), type(1800), type(2100)], [[["1799/2000"], []], [[], ["200"]], [[], ["-100"]]]);
    const { p: q } = await start(["characterCounter"], { files: { [P.max]: () => ({ default: () => 2000, getMaxMessageLength() { throw Error("no"); } }) } });
    const other = { current: null }, box = mount(jsx(q.discord.r(P.counter).default, { ref: other }));
    box.tree();
    other.current.onMessageLengthChanged(1900);
    check("Discord's limit can't be read: its own counter stays", [box.all("Text").length, box.all("Left").length], [0, 1]);
}
{   // ---- BetterGifPicker, GifPaste ----
    const { x, p, box } = await start(["betterGifPicker", "gifPaste"]);
    const chat = box.open(p, "1");
    let root = x.openTabs(p);
    root.tree();
    check("it opens on the favorites, and stays as low as it was", [root.all("Favorites").length, x.log], [1, []]);
    root.all("Favorites")[0].props.press();
    check("a tap puts the link into the box, and sends nothing", [chat.text(), x.log, box.sent], ["https://gif/1 ", [], []]);
    chat.type("look");
    root.all("Favorites")[0].props.press();
    check("after a space", chat.text(), "look https://gif/1 ");
    root.all("Favorites")[0].props.back();
    check("back shows the start page, and it stays", [root.all("Tiles").length, root.all("Favorites").length], [1, 0]);
    root.all("Tiles")[0].props.onSelectCategory("FAVORITES");
    check("picking a category works as before", [root.all("Favorites").length, x.log.splice(0)], [1, ["expanded"]]);
    check("a search keeps its results", x.openTabs(p, { initialGifQuery: "cat" }).all("Results").length, 1);
    root = x.openTabs(p, { initialGifQuery: "cat" });
    root.tree();
    root.all("Results")[0].props.clear();
    check("and clearing it shows the start page, not the favorites", [root.all("Tiles").length, root.all("Favorites").length], [1, 0]);
    root = x.openTabs(p, { channel: { id: "2" } });
    root.all("Favorites")[0].props.press();
    check("the box on screen belongs to another chat: Discord's way", [x.log.splice(0), chat.text()], [[["sent", "https://gif/1"]], "look https://gif/1 "]);
    x.openTabs(p, { inPortalKeyboard: undefined }).all("Favorites")[0].props.press();
    check("a picker that isn't a chat's sends as before", x.log.splice(0), [["sent", "https://gif/1"]]);
    x.favorites = [];
    check("no favorites yet: the start page", x.openTabs(p).all("Tiles").length, 1);
    check("nothing failed", bad(p), [[], [], []]);
}
{   // ---- the rules ----
    const { x, p } = await start([]);
    const add = (name, choices) => p.C.plugins.push({ name, started: true, choices });
    const got = () => p.host.from && JSON.parse(JSON.stringify(sent.at(-1) ?? {}));
    const sent = [], send = globalThis.__link.send;
    globalThis.__link.send = (session, feature, name, args) => { if (feature === "choices") sent.push(JSON.parse(args)[0]); return send(session, feature, name, args); };
    const change = async () => { globalThis.__native.requestRedraw(); await p.next(); };
    let calls = 0;
    add("zeta", { "forums.layout": "list", "gifs.tap": () => { calls++; return "insert"; } });
    add("Alpha", { "forums.layout": "gallery", "typing.dots": () => null, "links.trusted": false });
    add("Mid", { "gifs.tap": "eval", "no.such": "x", "toString": "x", "composer.counter": () => { throw Error("the user typed this"); }, "forums.order": { a: 1 } });
    await change();
    check("the first by name decides, whatever loaded first; what is no opinion isn't sent", got(), { "forums.layout": "gallery", "gifs.tap": "insert" });
    check("only values go over, once", [sent.length, typeof sent[0]["gifs.tap"]], [1, "string"]);
    const errors = () => p.log.filter(l => l.startsWith("error"));
    check("each mistake is one line, without what is in it", errors().map(l => l.replace(/^.*choices: /, "")).sort(), ["Mid: composer.counter failed: Error", "Mid: forums.order can't be that", "Mid: gifs.tap can't be that", "Mid: there is no choice no.such", "Mid: there is no choice toString"]);
    const n = calls;
    await change(); await change();
    check("not again for the same", [errors().length, sent.length], [5, 1]);
    p.discord.r(P.forum).useForumChannelStore("7"); x.openTabs(p); x.tapLink(p, "https://x.org");
    check("nothing is asked where Discord decides", calls, n + 2);

    // The client checks again.
    globalThis.__link.send(p.discord.session, "choices", "set", JSON.stringify([{ "links.trusted": "yes", "typing.dots": "still", "__proto__x": 1 }]));
    await p.settle();
    check("a wrong value or name from the other side", [x.tapLink(p, "https://x.org"), mount(jsx(p.discord.r(P.dots).default, {})).all("Moving").length, p.reports.filter(r => r === "choice").length], ["leaving Discord", 0, 2]);
    p.discord = p.startDiscord({ ...makeDiscord().files, ...x.files });
    p.discord.r(P.forum);
    await p.next();
    check("Discord starts again: it gets them again", p.discord.r(P.forum).useForumChannelStore("7").layoutType, 2);
}
{   // ---- numbers ----
    const { p } = await start([]);
    let value;
    const sent = [], send = globalThis.__link.send;
    globalThis.__link.send = (session, feature, name, args) => { if (feature === "choices") sent.push(JSON.parse(args)[0]); return send(session, feature, name, args); };
    p.C.plugins.push({ name: "T", started: true, choices: { "sounds.volume": () => value, "calls.maxVolume": () => value } });
    const go = async v => { value = v; sent.length = 0; globalThis.__native.requestRedraw(); await p.next(); return sent.at(-1); };
    check("inside the range, to the nearest step", [await go(2), await go(2.3), await go(33.4)], [{ "sounds.volume": 2, "calls.maxVolume": 2 }, { "sounds.volume": 2, "calls.maxVolume": 2.5 }, { "sounds.volume": 33, "calls.maxVolume": 5 }]);
    check("outside: the nearest end; 0 is a value", [await go(0), await go(-7), await go(1e9)], [{ "sounds.volume": 0, "calls.maxVolume": 1 }, undefined, { "sounds.volume": 100, "calls.maxVolume": 5 }]);
    check("no number: refused", [await go(NaN), await go("50"), await go(Infinity), await go([5])], [{}, undefined, undefined, undefined]);
    check("one line for each", p.log.filter(l => l.startsWith("error")).length, 2);
    const { checked } = await import("../host/features/lib/choose.js"), range = { range: { min: 1, max: 5, step: 0.5 } };
    check("on the client's side the same", [NaN, null, "2", -1, 1.26, 9, 4.74].map(v => checked(range, v) ?? null), [null, null, null, 1, 1.5, 5, 4.5]);
    check("steps without a rest", checked({ range: { min: 0, max: 1, step: 0.1 } }, 0.3), 0.3);
}
{   // ---- what the settings say when two disagree ----
    const { p } = await start(["overrideForumDefaults", "gifPaste"], { settings: { OverrideForumDefaults: { defaultLayout: 2 } } });
    p.C.plugins.push({ name: "AForumPlugin", started: true, choices: { "forums.layout": "list", "gifs.tap": "insert" } });
    check("the page of the one that lost", [p.status("OverrideForumDefaults").notes, p.status("GifPaste").notes], [["AForumPlugin decides here: the layout of forums"], []]);
}
{   // ---- a Discord that is different: only that plugin is off ----
    const odd = { [P.emoji]: () => ({ default: {} }), [P.links]: () => ({ default: { isTrustedDomain: 5 } }), [P.markup]: () => ({}), [P.dots]: () => ({}), [P.forum]: () => ({ useForumChannelStoreApi: () => ({ getState: () => ({ getChannelState() { } }) }) }), [P.counter]: () => ({}), [P.picker]: () => ({}) };
    for (const [path, make] of Object.entries(odd)) {
        const { p } = await start(["favoriteEmojiFirst", "alwaysTrust", "imageLink", "noTypingAnimation", "overrideForumDefaults", "characterCounter", "gifPaste", "dontRoundMyTimestamps"], { files: { [path]: make } });
        const off = p.info.plugins.filter(d => p.status(d.name).state === "no").map(d => d.name);
        check(`${path.split("/").at(-1)}: one plugin is off`, [off.length, HOOKS.filter(h => p.state(h) === "missing").length, p.failed], [1, 1, []]);
    }
}
done();

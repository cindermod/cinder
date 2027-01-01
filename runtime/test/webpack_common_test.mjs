// What of @webpack/common is made from what Cinder knows, and only when a plugin asks: a server's channels in order, folders,
// language and theme, a store of one's own, an activity of one's own in the presence that Discord sends, and small helpers.
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, FOR_PLUGINS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

let now = 1000, current = "midnight", running = true, draft = "hello", held = false;
const went = [], asked = [], wants = new Map(), warned = [];
const count = (type, by) => wants.set(type, (wants.get(type) ?? 0) + by);
const C = bootCinder({
    now: () => now, pluginEnabled: name => running && name !== "FavoriteEmojiFirst", pluginSettings: () => undefined, log: (level, text) => { if (level === "warn") warned.push(text); },
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : undefined,
    navigate: path => { went.push(path); return true; }, themeTokens: () => JSON.stringify(current ? { current } : {}), changesHeld: () => held,
    rest: (id, method, url, body) => { asked.push({ id, method, url, body }); return true; },
    fluxWant: type => count(type, 1), fluxUnwant: type => count(type, -1), gatewayWant: type => count(type, 1), gatewayUnwant: type => count(type, -1),
    draftText: () => draft, appendDraftText: text => { draft += text; return true; }, replaceDraftText: (old, text) => { if (old === draft) draft = text; return true; },
});
const [common, { findStore }, { PermissionsBits }, { findGroupChildrenByChildId }] = await bundle(["@webpack/common", "@webpack", "cinder/stores", "@api/ContextMenu"], { imports: BOOT_IMPORTS, user: true });
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const later = async (ms = 0) => { now += ms; C.tick(); for (let i = 0; i < 20; i++) await Promise.resolve(); };
const answer = async (body, status = 200) => { const r = asked.shift(); globalThis.__cinderRestDone(r.id, status, JSON.stringify(body)); await later(); return `${r.method} ${r.url}`; };

// ---- made-up settings, packed as Discord packs them
const varint = n => { const out = []; for (n = BigInt(n); n > 127n; n >>= 7n) out.push(Number(n & 127n) | 128); return [...out, Number(n)]; };
const bytes = (field, ...inside) => { const b = inside.flat(Infinity); return [...varint(field << 3 | 2), ...varint(b.length), ...b]; };
const number = (field, n) => [field << 3, ...varint(n)], text = (field, t) => bytes(field, ...Buffer.from(t));
const fixed = id => [...new Uint8Array(new BigUint64Array([BigInt(id)]).buffer)];
const folder = (ids, id, name, color) => bytes(1, bytes(1, ids.map(fixed)), id ? bytes(2, number(1, id)) : [], name ? bytes(3, text(1, name)) : [], color ? bytes(4, number(1, color)) : []);
const base64 = (...groups) => Buffer.from(groups.flat(Infinity)).toString("base64");
const status = bytes(11, bytes(3, number(1, 1))), language = l => bytes(12, bytes(1, text(1, l))), theme = n => bytes(13, number(1, n));
const ready = (proto, more = {}) => flux("READY", {
    user: { id: "1", username: "me" }, session_id: "s", users: [], user_settings_proto: proto,
    private_channels: [{ id: "50", type: 1, recipient_ids: ["60"], last_message_id: "900" }, { id: "51", type: 3, recipient_ids: [], last_message_id: "1000" }, { id: "52", type: 1, recipient_ids: ["61"], last_message_id: null }],
    guilds: [
        { id: "10", owner_id: "2", joined_at: "2024-01-01T00:00:00Z", members: [{ user: { id: "1", username: "me" }, roles: [] }],
            roles: [{ id: "10", permissions: String(PermissionsBits.VIEW_CHANNEL) }, { id: "15", permissions: "0" }],
            stickers: [{ id: "70", name: "wave" }],
            channels: [
                { id: "28", type: 4, name: "shut", position: 3, permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(PermissionsBits.VIEW_CHANNEL) }, { id: "1", type: 1, allow: String(1n << 54n), deny: "8" }] },
                { id: "29", type: 0, parent_id: "28", position: 0, permission_overwrites: [{ id: "10", type: 0, allow: "0", deny: String(PermissionsBits.VIEW_CHANNEL) }] },
                { id: "25", type: 2, parent_id: "20", position: 0 }, { id: "24", type: 0, parent_id: "20", position: 7, nsfw: true, rate_limit_per_user: 5, last_message_id: "800" },
                { id: "22", type: 0, parent_id: "20", position: 7 }, { id: "20", type: 4, name: "talk", position: 1 }, { id: "21", type: 15, position: 9 },
                { id: "27", type: 4, name: "first", position: 0 }, { id: "26", type: 5, parent_id: "27", position: 1 },
            ],
            threads: [{ id: "30", type: 11, parent_id: "24", owner_id: "1", thread_metadata: { archived: false, locked: true, auto_archive_duration: 60 } }] },
        { id: "11", owner_id: "1", joined_at: "2025-01-01T00:00:00Z", roles: [], channels: [{ id: "40", type: 0, permission_overwrites: [] }], members: [] },
        { id: "12", owner_id: "1", joined_at: "2026-01-01T00:00:00Z", roles: [], channels: [], members: [] },
        { id: "13", owner_id: "1", joined_at: "2023-01-01T00:00:00Z", roles: [], channels: [], members: [] },
    ], ...more,
});
const { SortedGuildStore, LocaleStore, ThemeStore, GuildChannelStore, PrivateChannelSortStore, ChannelStore, StickersStore } = common;

// ---- who pays for it: only who has a plugin of their early
const early = new Set([...BOOT_IMPORTS, "@webpack", "@webpack/common"]);
for (const id of early) for (const [, next] of (fs.existsSync(path.join(R, "js", `${id}.js`)) ? fs.readFileSync(path.join(R, "js", `${id}.js`), "utf8") : "").matchAll(/^(?:import|export|\}) ?(?:[^"\n]* from )?"([^"]+)";/gm)) early.add(next);
ok("the modules that load at every start are found", early.size > 30 && early.has("cinder/rest"), [...early].join());
check("... and none of them is for people's plugins only", [...Object.values(FOR_PLUGINS), "cinder/moreStores", "cinder/commonHelpers", "cinder/commonComponents"].filter(id => early.has(id)), []);

// ---- before anybody signed in
check("nothing is known yet, and nothing is asked", [SortedGuildStore.getGuildFolders(), LocaleStore.locale, GuildChannelStore.getChannels("10").SELECTABLE, PrivateChannelSortStore.getPrivateChannelIds(), asked.length], [[], "en-US", [], [], 0]);

// ---- folders, language and theme
ready(base64(status, language("de"), theme(3), bytes(14, folder(["13"]), folder(["11", "404", "10"], 4000000000, "Gärten & Co", 0xff8800))));
check("the servers as in the bar: a new one first, one that you left is out", SortedGuildStore.getGuildFolders().map(f => [f.folderId, f.folderName, f.folderColor, f.guildIds]),
    [[undefined, undefined, undefined, ["12"]], [undefined, undefined, undefined, ["13"]], [4000000000, "Gärten & Co", 0xff8800, ["11", "10"]]]);
check("one folder, by its id as a number or a text", [SortedGuildStore.getGuildFolderById(4000000000)?.guildIds, SortedGuildStore.getGuildFolderById("4000000000")?.folderName, SortedGuildStore.getGuildFolderById(undefined), SortedGuildStore.getGuildFolderById(5)],
    [["11", "10"], "Gärten & Co", undefined, undefined]);
check("in one list", SortedGuildStore.getFlattenedGuildIds(), ["12", "13", "11", "10"]);
check("the language, and the theme as it is drawn", [LocaleStore.locale, ThemeStore.theme, asked.length], ["de", "midnight", 0]);
current = ""; now += 3000;
check("the theme from the settings where Discord's drawing can't be asked", ThemeStore.theme, "darker");
check("findStore finds them", ["SortedGuildStore", "GuildChannelStore", "LocaleStore", "ThemeStore", "PrivateChannelSortStore"].map(n => findStore(n) === common[n]), [true, true, true, true, true]);

const before = new Map(wants), told = [], hear = name => () => told.push(name);
const onFolders = hear("folders"), onLanguage = hear("language"), onChannels = hear("channels"), onDMs = hear("dms");
check("the events are only asked for while somebody listens", [...wants].filter(([t, n]) => n !== (before.get(t) ?? 0)), []);
SortedGuildStore.addChangeListener(onFolders); LocaleStore.addChangeListener(onLanguage); GuildChannelStore.addChangeListener(onChannels); PrivateChannelSortStore.addChangeListener(onDMs);
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 1, proto: base64(bytes(14, folder(["10", "13"], 7))) }, partial: true });
check("an update with one group changes that group", [SortedGuildStore.getFlattenedGuildIds(), LocaleStore.locale, told.splice(0)], [["12", "11", "10", "13"], "de", ["folders", "language"]]);
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 2, proto: base64(language("fr")) }, partial: true });
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 1, proto: "%%%" }, partial: true });
check("other settings, and ones that can't be read, change nothing", [LocaleStore.locale, SortedGuildStore.getFlattenedGuildIds()], ["de", ["12", "11", "10", "13"]]);
told.length = 0;
flux("CHANNEL_UPDATE", { id: "22", type: 0, guild_id: "10", parent_id: "20", position: 8 });
flux("MESSAGE_CREATE", { id: "1100", channel_id: "50", author: { id: "60", username: "a" }, content: "" });
flux("MESSAGE_CREATE", { id: "1101", channel_id: "22", guild_id: "10", author: { id: "60", username: "a" }, content: "" });
flux("GUILD_MEMBER_UPDATE", { guild_id: "10", user: { id: "60", username: "a" }, roles: [] });
check("who is told of what", told.splice(0), ["channels", "dms"]);
check("the DM with the newest message first", PrivateChannelSortStore.getPrivateChannelIds(), ["50", "51", "52"]);
SortedGuildStore.removeChangeListener(onFolders); LocaleStore.removeChangeListener(onLanguage); GuildChannelStore.removeChangeListener(onChannels); PrivateChannelSortStore.removeChangeListener(onDMs);
check("... and no longer afterwards", [...wants].filter(([t, n]) => n !== (before.get(t) ?? 0)), []);

// ---- a server's channels
const shape = list => list.map(c => c.channel.id);
const all = GuildChannelStore.getChannels("10");
check("only what you can see, in the list's order", [shape(all[4]), shape(all.SELECTABLE), shape(all.VOCAL), all.id, all.count], [["null", "27", "20"], ["21", "26", "24", "22"], ["25"], "10", 8]);
ok("the places tell the order", [...all.SELECTABLE, ...all.VOCAL].every((c, i, l) => !i || c.comparator > l[i - 1].comparator));
check("some of them", [GuildChannelStore.getDefaultChannel("10").id, GuildChannelStore.getSelectableChannelIds("10"), GuildChannelStore.getVocalChannelIds("10"), GuildChannelStore.hasSelectableChannel("10", "29"), GuildChannelStore.getFirstChannelOfType("10", 5).id,
    GuildChannelStore.getFirstChannel("10", c => c.nsfw).id, GuildChannelStore.hasCategories("10"), GuildChannelStore.hasCategories("11"), GuildChannelStore.getDefaultChannel("12"), GuildChannelStore.getDefaultChannel("404")],
    ["21", ["21", "26", "24", "22"], ["25"], false, "26", "24", true, false, null, null]);
check("all servers", Object.entries(GuildChannelStore.getAllGuilds()).map(([id, g]) => [id, g.SELECTABLE.length]), [["10", 4], ["11", 1], ["12", 0], ["13", 0]]);
check("the owner sees all", shape(GuildChannelStore.getChannels("11").SELECTABLE), ["40"]);

// ---- what a channel can say of itself
const secret = ChannelStore.getChannel("28"), thread = ChannelStore.getChannel("30"), slow = ChannelStore.getChannel("24");
check("who may do what, by id", Object.values(secret.permissionOverwrites).map(o => [o.id, o.type, typeof o.allow, String(o.allow), String(o.deny)]), [["1", 1, "bigint", String(1n << 54n), "8"], ["10", 0, "bigint", "0", String(PermissionsBits.VIEW_CHANNEL)]]);
check("a channel without any", ChannelStore.getChannel("40").permissionOverwrites, {});
check("the web client's names", [slow.parentId, slow.rateLimitPerUser, slow.lastMessageId, thread.ownerId, thread.threadMetadata.locked, thread.threadMetadata.autoArchiveDuration, slow.threadMetadata], ["20", 5, "800", "1", true, 60, undefined]);
check("what it is", [secret.isCategory(), slow.isNSFW(), thread.isNSFW(), thread.isLockedThread(), thread.isArchivedThread(), thread.isOwner("1"), ChannelStore.getChannel("25").isGuildVocal(), ChannelStore.getChannel("21").isForumLikeChannel(), ChannelStore.getChannel("51").isMultiUserDM(), slow.isGuildVocal()],
    [true, true, true, true, false, true, true, true, true, false]);
check("none of it is in the channel itself", [Object.keys(slow).filter(k => ["parentId", "permissionOverwrites", "isCategory"].includes(k)), (() => { const k = []; for (const n in slow) k.push(n); return k.includes("parentId"); })()], [[], false]);
slow.ownerId = "9";
check("a plugin can still set one", [slow.ownerId, secret.ownerId], ["9", undefined]);
check("stickers of a server", [StickersStore.getStickersByGuildId("10"), StickersStore.getStickersByGuildId("404"), StickersStore.getAllGuildStickers().get("11")], [[{ id: "70", name: "wave", guild_id: "10" }], undefined, []]);

// ---- settings that READY leaves out
ready(undefined);
check("the same account again without them: they are still right", [LocaleStore.locale, asked.length], ["de", 0]);
ready(undefined, { user: { id: "2", username: "other" } });
check("another account: nothing of the one before, and Discord is asked once", [LocaleStore.locale, SortedGuildStore.getFlattenedGuildIds(), LocaleStore.locale, asked.map(a => `${a.method} ${a.url}`)], ["en-US", ["12", "11", "10", "13"], "en-US", ["GET /users/@me/settings-proto/1"]]);
LocaleStore.addChangeListener(onLanguage);
await answer({ settings: base64(language("pt-BR"), bytes(14, folder(["13"]), folder(["12"]), folder(["11"]), folder(["10"]))) });
check("then it is known, and told", [LocaleStore.locale, SortedGuildStore.getFlattenedGuildIds(), told.splice(0), asked.length], ["pt-BR", ["13", "12", "11", "10"], ["language"], 0]);
LocaleStore.removeChangeListener(onLanguage);
ready(undefined, { user: { id: "3", username: "third" } });
void LocaleStore.locale;
await answer({ message: "no" }, 500);
void LocaleStore.locale;
check("after a failure not at once", asked.length, 0);
now += 61_000; held = true;
void LocaleStore.locale;
check("and not while it isn't certain whose it would be", asked.length, 0);
held = false;
void LocaleStore.locale;
check("a minute later again", asked.length, 1);
const late = asked.shift();
ready(base64(language("sv")), { user: { id: "1", username: "me" } });
globalThis.__cinderRestDone(late.id, 200, JSON.stringify({ settings: base64(language("it")) }));
await later();
check("an answer for the account before is dropped", LocaleStore.locale, "sv");

// ---- a store of a plugin's own
const own = { heard: [], changes: 0 };
C.definePlugin({ name: "Counter", description: "", authors: [], start() {
    class CountStore extends common.Flux.Store {
        constructor(...args) { super(...args); this.n = 0; }
        get count() { return this.n; }
    }
    own.store = new CountStore(common.FluxDispatcher, { TEST_COUNT(e) { this.n += e.by; }, TEST_QUIET() { return false; } });
    own.store.addChangeListener(() => { own.changes++; own.owner = C.currentOwner(); });
    own.store.addConditionalChangeListener(() => { own.heard.push(own.store.count); return own.heard.length < 2; });
} });
C.sync();
for (const by of [1, 2, 3]) common.FluxDispatcher.dispatch({ type: "TEST_COUNT", by });
common.FluxDispatcher.dispatch({ type: "TEST_QUIET" });
check("Flux.Store: its handlers, who is told and as whose", [own.store.count, own.changes, own.owner, own.heard, own.store.getName()], [6, 3, "Counter", [1, 3], "CountStore"]);

// ---- ways to a channel
common.ChannelRouter.transitionToChannel("22"); common.ChannelRouter.transitionToChannel("50"); common.ChannelRouter.transitionToThread(ChannelStore.getChannel("30"), "31"); common.ChannelRouter.transitionToChannel(undefined);
check("ChannelRouter", went.splice(0), ["/channels/10/22", "/channels/@me/50", "/channels/10/30/31"]);
const { ChannelActionCreators: actions } = common;
check("a DM that is there", [await actions.getOrEnsurePrivateChannel("60"), await actions.openPrivateChannel({ recipientIds: ["61"] }), await actions.openPrivateChannel({ recipientIds: ["60"], navigateToChannel: false }), went.splice(0), asked.length], ["50", "52", "50", ["/channels/@me/52"], 0]);
const fresh = actions.openPrivateChannel("62");
await later();
check("one that Discord makes", [asked[0].body, await answer({ id: "53", type: 1 }), await fresh, went.splice(0)], ['{"recipients":["62"]}', "POST /users/@me/channels", "53", ["/channels/@me/53"]]);
check("no groups", await actions.openPrivateChannel(["60", "61"]).catch(e => e.message), "openPrivateChannel: one person, groups can't be made here");

// ---- addresses
const { Endpoints, UserFlags } = common.Constants;
check("Constants", [Endpoints.MESSAGES("1"), Endpoints.MESSAGE("1", "2"), Endpoints.REACTIONS("1", "2", "👍"), Endpoints.REACTIONS("1", "2", "a%3A3"), Endpoints.GUILD_CHANNELS("3"), Endpoints.GUILD_EMOJI("3", "4"), Endpoints.SEARCH_TABS_DMS, UserFlags.STAFF, UserFlags.ACTIVE_DEVELOPER],
    ["/channels/1/messages", "/channels/1/messages/2", "/channels/1/messages/2/reactions/%F0%9F%91%8D", "/channels/1/messages/2/reactions/a%3A3", "/guilds/3/channels", "/guilds/3/emojis/4", "/users/@me/messages/search/tabs", 1, 1 << 22]);

// ---- the message box
common.ComponentDispatch.dispatchToLastSubscribed("INSERT_TEXT", { rawText: " you", plainText: " you" });
const signals = [], onSignal = d => signals.push(d);
common.ComponentDispatch.subscribe("CLEAR_TEXT", onSignal);
const filled = draft;
common.ComponentDispatch.dispatch("CLEAR_TEXT", 1); common.ComponentDispatch.unsubscribe("CLEAR_TEXT", onSignal); common.ComponentDispatch.dispatch("CLEAR_TEXT", 2);
check("ComponentDispatch", [filled, draft, signals], ["hello you", "", [1]]);

// ---- dates
const { DateUtils } = common, day = new Date(2026, 11, 4, 15, 5, 9), at = (days, h = 9) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, 30); };
check("a date as text", ["LT", "L", "LL", "LLLL", "YYYY-MM-DD[T]HH:mm:ss", "ddd Do MMM", "[at] h a"].map(f => DateUtils.dateFormat(day, f)), ["3:05 PM", "12/04/2026", "December 4, 2026", "Friday, December 4, 2026 3:05 PM", "2026-12-04T15:05:09", "Fri 4th Dec", "at 3 pm"]);
check("near days by their name", [0, -1, 1].map(n => DateUtils.calendarFormat(at(n))), ["Today at 9:30 AM", "Yesterday at 9:30 AM", "Tomorrow at 9:30 AM"]);
check("other days by their date", [DateUtils.calendarFormat(new Date(2020, 0, 2, 0, 5)), DateUtils.calendarFormat("no date")], ["01/02/2020 12:05 AM", "Invalid date"]);
check("days compared", [DateUtils.isSameDay(at(0, 1), at(0, 23)), DateUtils.isSameDay(at(0), at(1)), DateUtils.diffAsUnits(0, 90_061_000)], [true, false, { days: 1, hours: 1, minutes: 1, seconds: 1 }]);

// ---- lodash
const { lodash: _ } = common;
check("lists", [_.chunk([1, 2, 3], 2), _.xor([1, 2], [2, 3]), _.partition([1, 2, 3], n => n > 1), _.sortBy([{ a: 2, b: 1 }, { a: 1, b: 2 }, { a: 1, b: 1 }], ["a", "b"]), _.findLastIndex([1, 2, 1], n => n === 1), _.mapValues({ a: { n: 1 } }, "n"), _.clamp(9, 1, 5), _.clamp(-1, 0, 5)],
    [[[1, 2], [3]], [1, 3], [[2, 3], [1]], [{ a: 1, b: 1 }, { a: 1, b: 2 }, { a: 2, b: 1 }], 2, { a: 1 }, 5, 0]);
// (the answers of lodash 4.17.21)
const names = ["x", null, "b", undefined, NaN, "a"].map(a => ({ a }));
check("what has no name comes last", [_.sortBy(names, "a").map(n => String(n.a)), _.sortBy([3, undefined, 1, null, 2]), _.sortBy(names.slice(0, 4), ["a"]).map(n => String(n.a))], [["a", "b", "x", "null", "undefined", "NaN"], [1, 2, 3, null, undefined], ["b", "x", "null", "undefined"]]);
const people = [{ id: 1, at: { name: "a", tags: [1, 2] } }, { id: 2, at: { name: "b", tags: [] } }];
check("the short ways to ask", [_.partition(people, ["at.name", "b"])[0][0].id, _.findLastIndex(people, ["id", 1]), _.partition(people, { at: { tags: [2] } })[0].length, _.partition(people, "at.tags[1]")[0].length, _.partition(people, ["at", {}])[0].length, _.sortBy(people, [["at", "tags", "length"]])[0].id, _.partition(people, ["no", undefined])[0].length], [2, 0, 1, 1, 2, 2, 0]);
check("the same? what isn't a plain object", [_.isEqual(new ArrayBuffer(1), new ArrayBuffer(2)), _.isEqual(new Uint8Array([1, 2]).buffer, new Uint8Array([1, 2]).buffer), _.isEqual(new Uint8Array([1, 2]).buffer, new Uint8Array([1, 3]).buffer), _.isEqual(new Error("a"), new Error("b")), _.isEqual(new Error("a"), new Error("a")), _.isEqual(new Error("a"), new TypeError("a")), _.isEqual(Object(1), Object(2)), _.isEqual(Object.create(null), {}), _.isEqual(Promise.resolve(1), Promise.resolve(1)), _.isEqual(/a/g, /a/i)],
    [false, true, false, false, true, false, false, true, false, false]);
const ring = { a: [1] }; ring.self = ring; const ring2 = { a: [1] }; ring2.self = ring2;
check("the same?", [_.isEqual({ a: [1, { b: NaN }] }, { a: [1, { b: NaN }] }), _.isEqual({ a: 1 }, { a: 1, b: undefined }), _.isEqual([1], { 0: 1 }), _.isEqual(new Map([[1, { a: 1 }]]), new Map([[1, { a: 1 }]])), _.isEqual(new Set([1]), new Set([2])), _.isEqual(new Date(5), new Date(5)), _.isEqual(ring, ring2), _.isEqual(null, {}), _.isEqual([1, 2], [1])],
    [true, false, false, true, false, true, true, false, false]);
const clock = Date.now, calls = [];
Date.now = () => now;
const thrown = _.throttle(v => calls.push(v), 100), wait = async ms => { for (; ms > 0; ms -= 10) await later(10); };
thrown(1); thrown(2); thrown(3); const first = [...calls]; await wait(150); thrown(4); await wait(250);
check("throttle: at once, then the last one at the end of each time", [first, calls.splice(0)], [[1], [1, 3, 4]]);
const often = _.throttle(v => calls.push([now, v]), 100), began = now;
often(1); await wait(40); often(2); await wait(90); often(3); await wait(80); often(4); await wait(400);
check("... never two waits long", calls.splice(0).map(([at, v]) => [at - began, v]), [[0, 1], [100, 2], [210, 4]]);
const slowly = _.debounce(v => calls.push(v), 50);
slowly(1); await wait(30); slowly(2); await wait(30); const quiet = calls.length; await wait(40); slowly(3); slowly.cancel(); await wait(100); slowly(4); slowly.flush();
check("debounce: once it is quiet", [quiet, calls], [0, [2, 4]]);
Date.now = clock;

// ---- an activity of a plugin's own
const presence = (status = "online", activities = []) => { const r = C.intercept("send:3", JSON.stringify({ op: 3, d: { status, since: 0, afk: false, activities } })); return r ? JSON.parse(r).d.activities : "as it was"; };
const song = { type: 2, name: "Song", details: "by nobody" };
C.definePlugin({ name: "Radio", description: "", authors: [], start() { }, stop() { } });
C.sync();
const tell = (activity, socketId = "Radio") => C.runAs("Radio", () => common.FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", activity, socketId }));
ready(base64(status));
check("none, and nobody looks at the presence", [presence(), wants.get("send:3") ?? 0], ["as it was", before.get("send:3") ?? 0]);
await tell(song); await later();
check("whether it may be shown isn't known: not yet", [presence(), asked.map(a => `${a.method} ${a.url}`)], ["as it was", ["GET /users/@me/settings-proto/1"]]);
await answer({ settings: base64(status) });
check("it goes with what Discord sends, after its own", presence("online", [{ name: "Game", type: 0 }]), [{ name: "Game", type: 0 }, song]);
check("not while invisible", presence("invisible"), "as it was");
await tell({ ...song, name: "Next" });
check("a new one takes its place", presence().map(a => a.name), ["Next"]);
await tell({ name: "More" }, "Radio two");
check("two of them, and what has no kind is a game", presence(), [{ ...song, name: "Next" }, { type: 0, name: "More" }]);
await tell({ type: 0 }, "nameless");
ok("one without a name isn't taken, and the log says so", presence().length === 2 && warned.some(w => w.includes("without a name")));
running = false; C.sync();
check("nothing of a plugin that is off", presence(), "as it was");
running = true; C.sync();
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 1, proto: base64(bytes(11, bytes(3))) }, partial: true });
check("activity sharing was switched off", presence(), "as it was");
flux("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 1, proto: base64(status) }, partial: true });
check("... and on", presence().length, 2);
await tell(null); await tell(null, "Radio two"); await later();
check("taken away: nobody looks any more", [presence(), wants.get("send:3") ?? 0, wants.get("RESUMED")], ["as it was", before.get("send:3") ?? 0, before.get("RESUMED")]);

// ---- its pictures
const { ApplicationAssetUtils: assets } = common;
const pictures = assets.fetchAssetIds("80", ["https://example.com/a.png", "logo", "nowhere", ""]);
await later();
check("links and names are looked up", await Promise.all([answer([{ url: "https://example.com/a.png", external_asset_path: "external/x/a.png" }]), answer([{ id: "90", name: "logo" }]), answer([{ id: "90", name: "logo" }])]), ["POST /applications/80/external-assets", "GET /oauth2/applications/80/assets", "GET /oauth2/applications/80/assets"]);
while (asked.length) await answer([{ id: "90", name: "logo" }]);
check("what the activity needs", await pictures, ["mp:external/x/a.png", "90", undefined, undefined]);
check("a link is asked for once", [await assets.fetchAssetIds("80", ["https://example.com/a.png"]), asked.length], [["mp:external/x/a.png"], 0]);
check("where a picture is", [assets.getAssetImage("80", "mp:external/x/a.png"), assets.getAssetImage("80", "90", 64), assets.getAssetImage("80", "spotify:abc"), assets.getAssetImage("80", undefined)],
    ["https://media.discordapp.net/external/x/a.png", "https://cdn.discordapp.com/app-assets/80/90.png?size=64", "https://i.scdn.co/image/abc", undefined]);

// ---- a message, with Vencord's order of arguments
const sent = common.MessageActions.sendMessage("20", { content: "Good morning" }, true, { stickerIds: ["70"] });
const { method, url } = asked[0], body = JSON.parse(asked[0].body);
check("sends", [method, url, body.content, body.sticker_ids], ["POST", "/channels/20/messages", "Good morning", ["70"]]);
await answer({ id: "500" });
check("... and gives the answer", (await sent).body, { id: "500" });

// ---- message 0: a channel's first one
went.length = 0;
common.NavigationRouter.transitionTo("/channels/10/21/0"); common.NavigationRouter.transitionToGuild(null, "50", "0"); common.NavigationRouter.transitionTo("/channels/10/21/900"); common.NavigationRouter.transitionTo("/channels/10/0");
common.ChannelRouter.transitionToThread("21", "0"); common.MessageActions.jumpToMessage({ channelId: "21", messageId: "0" }); common.MessageActions.jumpToMessage({ channelId: "21", messageId: "900" });
check("message 0 is the channel's first", went, ["/channels/10/21/21", "/channels/@me/50/50", "/channels/10/21/900", "/channels/10/0", "/channels/10/21/21", "/channels/10/21/21", "/channels/10/21/900"]);

// ---- a menu's groups, found by the entries that Vencord's menus have there
const places = [];
C.beginUser();
C.definePlugin({ name: "MenuPlaces", authors: [], contextMenus: Object.fromEntries(["channel-context", "guild-context"].map(menu => [menu, (children, { channel, guild }) => {
    const group = findGroupChildrenByChildId(["edit-channel", "edit-category", "privacy"], children);
    places.push([channel?.id ?? guild?.id, group?.some(i => i?.props?.id === "edit-category")]);
    group?.splice(group.length - 1, 0, common.React.createElement(common.Menu.MenuItem, { id: "ours", label: "Ours" }));
}])) });
C.endUser(); C.sync();
const shown = (menu, id) => JSON.parse(C.navMenu(menu, id, "10")).filter(i => i.plugin === "MenuPlaces").map(i => i.label);
check("an item beside an entry of a category, a channel and a server", [shown("channel-context", "28"), shown("channel-context", "29"), shown("guild-context", "10")], [["Ours"], ["Ours"], ["Ours"]]);
check("... and a category has its own", places, [["28", true], ["29", false], ["10", false]]);

// ---- what Cinder's own plugins get under the same name (last: it is a second copy of everything)
const ours = await bundle("@webpack/common");
check("all of Cinder's @webpack/common is in theirs", Object.keys(ours).filter(n => !(n in common)), []);
ok("... which has more", !("lodash" in ours) && "lodash" in common);

done();

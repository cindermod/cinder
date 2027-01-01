// How a person looks, by id (js/cinder/userLook.js), the parts drawn from it (@components/UserLook) and the
// window of a credit on Cinder's page (js/cinder/credits.js). Everybody in here is made up.
// Run: node runtime/test/userlook_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const FRIEND = "100000000000000001", SHARED = "100000000000000002", STRANGER = "100000000000000003", GONE = "100000000000000004",
    PLAIN = "100000000000000005", REFUSED = "100000000000000006", DELETED = "100000000000000007", OFFLINE = "100000000000000008", BLACK = "100000000000000009";
const five = [0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0xff00ff];
const everything = (id, name) => ({
    id, username: name.toLowerCase(), global_name: name, discriminator: "0", avatar: "a_1111", public_flags: 0,
    avatar_decoration_data: { asset: "a_2222", sku_id: "200000000000000001", expires_at: null },
    collectibles: { nameplate: { asset: "nameplates/nameplates/leaves/", label: "Leaves", palette: "forest", sku_id: "200000000000000002" } },
    display_name_styles: { font_id: 16, effect_id: 7, colors: five }, banner: "3333", banner_color: "#102030", accent_color: 0x102030,
    primary_guild: { tag: "ABCD", badge: "4444", identity_enabled: true, identity_guild_id: "300000000000000001" },
});
const nothing = { avatar: null, avatar_decoration_data: null, collectibles: null, display_name_styles: null, banner: null, accent_color: null, primary_guild: null };
const people = {
    [FRIEND]: everything(FRIEND, "Alice"), [SHARED]: everything(SHARED, "Bob"), [STRANGER]: everything(STRANGER, "Carol"),
    [PLAIN]: { id: PLAIN, username: "dave", global_name: null, discriminator: "0", ...nothing },
    [DELETED]: { id: DELETED, username: "deleted_user_0a1b2c", global_name: null, discriminator: "0", ...nothing },
    [BLACK]: { id: BLACK, username: "erin", global_name: "Erin 🙂", discriminator: "0", ...nothing, display_name_styles: { font_id: 11, effect_id: 1, colors: [0] } },
};
const profile = { user_profile: { pronouns: "they/them", bio: "Hi", theme_colors: [1, 2], accent_color: 5, profile_effect: { id: "400000000000000001", expires_at: null } }, badges: [{ id: "b", description: "Badge", icon: "5555" }], premium_type: 2, premium_since: "2026-01-02T03:04:05.000Z" };

const asked = [], slots = new Map(), loaded = new Set(), wanted = new Set(), logged = [];
let holdProfile, releaseProfile;
let online = true, now = 1_800_000_000_000;
Date.now = () => now;
const picture = (url, w, h, r) => `${url} ${w}x${h} r${r}`;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true, log: (_level, text) => logged.push(text),
    uiSet: (slot, json) => json ? slots.set(slot, JSON.parse(json)) : slots.delete(slot),
    imageMarker: (...a) => { wanted.add(picture(...a)); return `[${picture(...a)}]`; },
    imageReady: (...a) => loaded.has(picture(...a)),
    rest: (id, method, url) => {
        asked.push(`${method} ${url.split("?")[0]}`);
        const [, , who, sub] = url.split("?")[0].split("/");
        const [status, body] = !online || who === OFFLINE ? [0, ""]
            : who === REFUSED ? [403, { code: 50001, message: "Missing Access" }]
            : !people[who] ? [404, { code: 10013, message: "Unknown User" }]
            : !sub ? [200, people[who]]
            : who === FRIEND || who === SHARED ? [200, { user: people[who], ...profile }] : [403, { code: 50001, message: "Missing Access" }];
        const reply = () => globalThis.__cinderRestDone(id, String(status), body && JSON.stringify(body), status === 200 ? "" : `HTTP ${status}`);
        if (sub === "profile" && who === holdProfile) releaseProfile = reply;
        else setImmediate(reply);
        return true;
    },
});
const { fetchUserLook: look_, fetchUserProfile: profile_, UserUtils, UserStore, UserProfileStore, UserAvatar, StyledName, nameColors, renderAll, describe } = await bundle({ ts: `
    export { fetchUserLook, UserUtils, UserStore, UserProfileStore } from "@webpack/common";
    export { fetchUserProfile } from "@utils/discord";
    export { UserAvatar, StyledName, nameColors } from "@components/UserLook";
    export { renderAll, describe } from "cinder/ui";
` }, { imports: BOOT_IMPORTS });
// Time goes by while somebody is asked for: that is slowed down (cinder/lookups.js), and only for who is signed in.
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "100000000000000099", username: "me" }, guilds: [] } }));
const wait = async promise => {
    let over = false;
    promise.then(() => over = true, () => over = true);
    for (let i = 0; i < 200 && !over; i++) { await new Promise(setImmediate); now += 50; C.tick(); }
    if (!over) throw new Error("mock lookup never finished");
    return promise;
};
const fetchUserLook = (...a) => wait(look_(...a)), fetchUserProfile = (...a) => wait(profile_(...a));
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
const questions = () => asked.splice(0).filter(q => /users\/\d/.test(q));

// ---- what there is to know ----
for (const [who, id, name] of [["a friend", FRIEND, "Alice"], ["only a shared server", SHARED, "Bob"], ["a stranger", STRANGER, "Carol"]]) {
    const look = await fetchUserLook(id);
    check(`${who}: all of the look`, [look.displayName, look.username, look.avatarURL, look.animatedAvatarURL, look.avatarDecorationData.skuId, look.displayNameStyles.colors, look.nameplate.skuId, look.nameplateURL, look.primaryGuild, look.bannerURL, look.accentColor], [
        name, name.toLowerCase(), `https://cdn.discordapp.com/avatars/${id}/a_1111.webp?size=128`, `https://cdn.discordapp.com/avatars/${id}/a_1111.webp?size=128&animated=true`,
        "200000000000000001", five, "200000000000000002", "https://cdn.discordapp.com/assets/collectibles/nameplates/nameplates/leaves/static.png",
        { tag: "ABCD", badge: "4444", identityEnabled: true, identityGuildId: "300000000000000001" }, `https://cdn.discordapp.com/banners/${id}/3333.webp?size=480`, 0x102030]);
    check(`${who}: from one request, without the profile`, [questions(), look.profile], [[`GET /users/${id}`], undefined]);
}
await fetchUserLook(FRIEND);
const [a, b] = await Promise.all([fetchUserLook(PLAIN), fetchUserLook(PLAIN)]);
check("asked once, also by two at the same time", questions(), [`GET /users/${PLAIN}`]);
check("somebody with nothing", [a.displayName, a.avatarURL, a.animatedAvatarURL, a.avatarDecorationData, a.avatarDecorationURL, a.displayNameStyles, a.nameplate, a.primaryGuild, a.bannerURL, a.accentColor, a.id === b.id],
    ["dave", `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(PLAIN) >> 22n) % 6n)}.png`, null, null, null, null, null, null, null, null, true]);

check("the profile, with its look", (({ profile: p }) => [p.pronouns, p.bio, p.themeColors, p.accentColor, p.profileEffectId, p.badges.length, p.premiumType, p.premiumSince.getUTCFullYear()])(await fetchUserLook(FRIEND, { profile: true })),
    ["they/them", "Hi", [1, 2], 5, "400000000000000001", 1, 2, 2026]);
check("... and then from memory", [UserProfileStore.getUserProfile(FRIEND).pronouns, (await fetchUserProfile(FRIEND)).bio, questions()], ["they/them", "Hi", [`GET /users/${FRIEND}/profile`]]);
const refused = await fetchUserLook(STRANGER, { profile: true });
await fetchUserLook(STRANGER, { profile: true });
check("a stranger's profile is refused: the look is there, and it was asked for once", [refused.displayName, refused.profile, await fetchUserProfile(STRANGER), questions()], ["Carol", undefined, undefined, [`GET /users/${STRANGER}/profile`]]);

check("a refused profile stops nobody else", [await fetchUserLook(GONE), questions()], [undefined, [`GET /users/${GONE}`]]);
now += 601_000;
for (const [who, id] of [["nobody has the id", GONE], ["everything refused", REFUSED]]) {
    now += 301_000;
    check(`${who}: nothing, asked once`, [await fetchUserLook(id), await fetchUserLook(id), questions()], [undefined, undefined, [`GET /users/${id}`]]);
}
check("after any other refusal nobody is asked for", [await fetchUserLook(DELETED), questions()], [undefined, []]);
now += 301_000;
const offline = [await fetchUserLook(OFFLINE), await fetchUserLook(OFFLINE), questions().length];
now += 11_000;
await fetchUserLook(OFFLINE);
check("no connection: nothing, asked again only after a while", [offline, questions().length], [[undefined, undefined, 1], 1]);
check("no id: nobody is asked", [await fetchUserLook("me"), await fetchUserLook("1/../2"), await fetchUserLook(undefined), questions()], [undefined, undefined, undefined, []]);
now += 601_000;
await fetchUserLook(STRANGER);
check("after 10 minutes again", questions(), [`GET /users/${STRANGER}`]);
check("nobody of them is in the store", Object.keys(people).filter(id => UserStore.getUser(id)), []);

// Known from a message: with all of it there is no request, and what changes shows.
const says = author => C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "901", channel_id: "700", author, content: "hi", mentions: [] } }));
now += 601_000;
says({ id: SHARED, username: "bob", global_name: "Bobby" });
check("known in part: Discord is asked", [(await fetchUserLook(SHARED)).displayName, questions()], ["Bob", [`GET /users/${SHARED}`]]);
says({ ...people[SHARED], global_name: "Robert" });
check("known in full: from the store", [(await fetchUserLook(SHARED)).displayName, questions()], ["Robert", []]);
const known = UserStore.getUser(SHARED), copy = { ...known };
check("a copy of a user keeps it all", [copy.displayNameStyles.colors.length, copy.nameplate.label, copy.primaryGuild.tag, copy.getAvatarURL !== undefined], [5, "Leaves", "ABCD", true]);
says({ ...people[SHARED], ...nothing });
check("taken off again", [known.avatarDecorationData, known.displayNameStyles, known.nameplate, known.primaryGuild], [null, null, null, null]);
now += 601_000;
online = false;
says({ id: FRIEND, username: "alice", global_name: "Alice" });
check("no connection, but the store knows the name", (await fetchUserLook(FRIEND)).displayName, "Alice");
online = true;
now += 11_000;   // over: the pause after no answer
const getUser = id => wait(UserUtils.getUser(id));
questions();

// ---- what is drawn ----
const texts = n => !n ? [] : n.t === "text" ? [n.s] : (n.c ?? []).flatMap(texts);
const colors = n => !n ? [] : [...n.st?.color !== undefined ? [(n.st.color >>> 8).toString(16).padStart(6, "0")] : [], ...(n.c ?? []).flatMap(colors)];
const user = await getUser(STRANGER);
const h = C.h, name = (u, props) => describe(h(StyledName, { user: u, ...props }));
check("a name in five colours, letter by letter, from the first to the last", [texts(name(user)).join(""), colors(name(user))], ["Carol", ["ff0000", "ffff00", "00ff00", "00ffff", "ff00ff"]]);
check("... spaces stay", texts(name(user, { name: "A B" })), ["A", "\u00a0", "B"]);
check("an emoji isn't taken apart: the first colour", (n => [texts(n).join(""), colors(n)])(name(user, { name: "Carol 👩‍🚀" })), ["Carol 👩‍🚀", ["ff0000"]]);
check("neither is a long name, which has to wrap", texts(name(user, { name: "Carol of the many long names" })).length, 1);
check("without a style: plain text", (n => [texts(n), colors(n)])(name(await getUser(PLAIN))), [["dave"], []]);
ok("black on a dark window can still be read", parseInt(colors(name(await getUser(BLACK)))[0].slice(0, 2), 16) > 100);
check("colours that aren't any", [nameColors(null), nameColors({ colors: "red" }), nameColors({ colors: [1.5, -1, 0x1000000, "x", null, 7] }), nameColors({ colors: Array(500).fill(1) }).length], [[], [], [7], 16]);

const look = n => { for (; n && n.t !== "look"; n = n.c?.[0]); return n; };   // what Discord's own element gets
check("Discord's own name: the colours as they are, its font and effect, the size of the text", (({ k, name: text, colors: c, font, effect, size, line, weight, dir, c: under }) =>
    [k, text, c, font, effect, size, line, weight, dir, under.length])(look(name(user, { style: { fontSize: 18, fontWeight: 700 } }))), ["name", "Carol", five, 16, 7, 18, 22, 700, "col", 1]);
check("... every font number goes through as it is", [3, 4, 6, 7, 8, 10, 12, 13, 14, 15, 16, 17].filter(font_id => look(name({ ...user, displayNameStyles: { font_id, colors: [1, 2], effect_id: 2 } })).font !== font_id), []);
check("... under it Cinder's still one, for a build without that element", texts(look(name(user))).join(""), "Carol");
check("... without a size: 16", (n => [n.size, n.line, n.weight])(look(name(user))), [16, 20, undefined]);
check("... nobody's style, nothing of Discord's", look(name(await getUser(PLAIN))), undefined);
const odd = style => look(name({ ...user, username: "carol", displayNameStyles: style }));
check("odd styles: numbers only, and without colours or a font nothing", [odd({ colors: ["x", 5], font_id: "16", effect_id: Infinity }), odd({ colors: "red" }), odd({})].map(n => n && [n.colors, n.font, n.effect]), [[[5], 0, 0], undefined, undefined]);
const twice = describe([h(StyledName, { user }), h(StyledName, { user })], [], "a"), other = describe(h(StyledName, { user }), [], "b");
check("an id for each, short, and the same in the next drawing", [new Set([...twice.c, look(other)].map(n => n.id)).size, twice.c.every(n => n.id.length < 24), describe([h(StyledName, { user }), h(StyledName, { user })], [], "a").c.map(n => n.id)], [3, true, twice.c.map(n => n.id)]);

const avatar = props => describe(h(UserAvatar, { user, size: 40, ...props }));
wanted.clear();
check("no picture yet: the letter, and it is on its way", [texts(avatar()), [...wanted]], [["C"], [`https://cdn.discordapp.com/avatars/${STRANGER}/a_1111.webp?size=80 40x40 r20`]]);
check("... or what is asked for instead", [avatar({ fallback: null }), texts(avatar({ fallback: "..." }))], [null, ["..."]]);
for (const w of wanted) loaded.add(w);
const deco = "https://cdn.discordapp.com/avatar-decoration-presets/a_2222.png?size=96&passthrough=false 48x48 r0";
wanted.clear();
check("the picture; the decoration is on its way", [texts(avatar()).length, wanted.has(deco)], [1, true]);
loaded.add(deco);
check("the decoration lies over it and takes no room", (n => [n.st.w, n.c.length, n.c[1].st.pos, n.c[1].st.inset.slice(0, 1), n.c[1].st.w])(look(avatar())), [40, 2, 1, [-4], 48]);
check("... unless it isn't wanted", look(avatar({ decoration: false })).c.length, 1);
const cdn = "https://cdn.discordapp.com/";
check("Discord's own avatar: the still and the moving pictures", (({ k, name: text, size, face, faceMoves, deco: still, decoMoves }) => [k, text, size, face, faceMoves, still, decoMoves])(look(avatar())), ["avatar", "Carol", 40,
    `${cdn}avatars/${STRANGER}/a_1111.webp?size=80`, `${cdn}avatars/${STRANGER}/a_1111.webp?size=80&animated=true`,
    `${cdn}avatar-decoration-presets/a_2222.png?size=80&passthrough=false`, `${cdn}avatar-decoration-presets/a_2222.png?size=80&passthrough=true`]);
check("... without the decoration", (n => [n.faceMoves !== undefined, n.deco, n.decoMoves])(look(avatar({ decoration: false }))), [true, undefined, undefined]);
loaded.add(`${cdn}avatars/${STRANGER}/a_1111.webp?size=128 50x50 r25`);
check("a size that Discord doesn't have stands still", [texts(avatar({ size: 50 })).length, look(avatar({ size: 50 }))], [1, undefined]);
const still = { ...user, avatar: "1111", avatarDecorationData: null };
loaded.add(`${cdn}avatars/${STRANGER}/1111.webp?size=80 40x40 r20`);
check("nothing moves about it: Cinder draws it", [texts(avatar({ user: still })).length, look(avatar({ user: still }))], [1, undefined]);
check("a decoration that ran out isn't there", look(avatar({ user: { ...still, avatarDecorationData: { asset: "a_2222", expires_at: 5 } } })), undefined);
ok("pictures only from Discord's CDN", [...wanted, ...loaded].every(w => w.startsWith("https://cdn.discordapp.com/")));

// ---- ids: Discord keeps the frame of a moving picture under them ----
const crowd = Array.from({ length: 30 }, (_, i) => ({ ...user, id: String(100000000000000100n + BigInt(i)), avatar: `a_${i}aaa`, username: `someone${i}` }));
for (const u of [...crowd, { ...crowd[0], avatar: "a_new" }]) for (const size of [40, 80]) loaded.add(`${cdn}avatars/${u.id}/${u.avatar}.webp?size=${size * 2} ${size}x${size} r${size / 2}`);
const pictures = n => [n.size, n.face, n.faceMoves, n.deco, n.decoMoves].join(" ");
const showed = new Map();   // id -> the pictures it had, over all of these drawings
let mixed = 0;
const looksIn = n => !n ? [] : n.t === "look" ? [n] : (n.c ?? []).flatMap(looksIn);
const draw = (people, slot = "list", size = 40) => {
    const nodes = looksIn(describe(people.map(u => h(UserAvatar, { user: u, size })), [], slot));
    for (const n of nodes) {
        if ((showed.get(n.id) ?? pictures(n)) !== pictures(n)) mixed++;
        showed.set(n.id, pictures(n));
    }
    if (new Set(nodes.map(n => n.id)).size !== nodes.length || nodes.length !== people.length) mixed++;
    return nodes.map(n => n.id);
};
for (let i = 1; i <= crowd.length; i++) draw(crowd.slice(0, i));
const full = draw(crowd);
check("a list that fills one by one and at the front: everybody keeps their id", [draw(crowd.slice(0, 5)), draw(crowd.slice(3))], [full.slice(0, 5), full.slice(3)]);
check("... sorted again: the ids go along", draw([...crowd].reverse()), [...full].reverse());
check("one place with somebody else each time, and the first one again", [new Set(crowd.map(u => draw([u])[0])).size, draw([crowd[0]])[0] === full[0]], [30, true]);
check("the same person twice: two ids, the first one stays", (([one, two]) => [one === full[0], two !== one])(draw([crowd[0], crowd[0]])), [true, true]);
check("a changed avatar, no decoration any more, another size, another slot: another id each", new Set([full[0], draw([{ ...crowd[0], avatar: "a_new" }])[0], draw([{ ...crowd[0], avatarDecorationData: null }])[0], draw([crowd[0]], "list", 80)[0], draw([crowd[0]], "other")[0]]).size, 5);
check("no id ever had two sets of pictures, all are short", [mixed, [...showed.keys()].every(id => id.length <= 22)], [0, true]);
for (let i = 0; i < 5000; i++) describe(h(StyledName, { user, name: `N${i}` }), [], "list");
const before = new Set(showed.keys());
ok("many others in between: a new id, none of the old ones", !before.has(draw([crowd[0]])[0]) && !mixed);

// ---- the window of a credit: fill missing cards through the signed-in account ----
const credit = () => [...slots.keys()].filter(k => k.startsWith("credit:")).sort();
loaded.clear(); questions();
now += 601_000;
const seen = who => C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: `9${who.slice(-3)}`, channel_id: "700", author: people[who], content: "hi", mentions: [] } }));
const credits = [STRANGER, GONE, FRIEND, DELETED].join(",");
const openCredits = ids => { C.prepareCredits(ids); C.creditsShown(); };   // (with the page that shows them open)
C.tick(); await settle();   // finish overdue periodic work before timing the reply
wanted.clear();
const defaultFace = id => `${cdn}embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png 56x56 r28`;
says({ id: FRIEND, username: "alice", avatar_decoration_data: people[FRIEND].avatar_decoration_data });
loaded.add(defaultFace(FRIEND));
openCredits(credits);
renderAll();
await settle();
check("a partial user never flashes a cached default avatar", credit(), ["credit:2:name"]);
ok("the decoration starts while the avatar is unknown", wanted.has(`${cdn}avatar-decoration-presets/a_2222.png?size=160&passthrough=false 68x68 r0`));
loaded.delete(defaultFace(FRIEND));
renderAll();
ok("no unnecessary default image request", !wanted.has(defaultFace(FRIEND)));
now += 17; C.tick(); await settle();
check("a reply starts the missing avatar before the next lookup",
    [wanted.has(`${cdn}avatars/${STRANGER}/a_1111.webp?size=128 56x56 r28`), asked.filter(q => q.startsWith("GET /users/")).length], [true, 1]);
const advanceLookups = async () => {
    for (let i = 0; i < 6; i++) { now += 550; C.tick(); await settle(); renderAll(); }
};
await advanceLookups();
check("one basic lookup per missing or partial card", questions(), [STRANGER, GONE, FRIEND, DELETED].map(id => `GET /users/${id}`));
check("the missing name appears before a click", texts(slots.get("credit:0:name")).join(""), "Carol");
ok("the missing user stays outside the store", !UserStore.getUser(STRANGER));
renderAll();
const faces = [STRANGER, FRIEND].map(id => `${cdn}avatars/${id}/a_1111.webp?size=128 56x56 r28`);
const decoration = `${cdn}avatar-decoration-presets/a_2222.png?size=160&passthrough=false 68x68 r0`;
check("before any click: both avatars and the decoration start together", [...faces, decoration].map(url => wanted.has(url)), [true, true, true]);
check("unknown and deleted accounts stay empty", credit(), ["credit:0:name", "credit:2:name"]);
check("the third card keeps its own name", texts(slots.get("credit:2:name")).join(""), "Alice");
for (const url of faces) loaded.add(url);
renderAll();
check("a fast avatar waits for its decoration", credit(), ["credit:0:name", "credit:2:name"]);
now += 1499;
renderAll();
check("periodic redraws do not restart the wait", credit(), ["credit:0:name", "credit:2:name"]);
now++;
renderAll();
check("a missing decoration cannot hide the face forever", slots.get("credit:0:avatar")?.c[0].c.length, 1);
loaded.add(decoration);
renderAll();
check("all known cards ready before opening", credit(), ["credit:0:avatar", "credit:0:name", "credit:2:avatar", "credit:2:name"]);
check("native look elements in both cards", credit().map(k => slots.get(k)).map(n => [n.t, n.c.map(c => c.t + " " + c.k)]),
    Array(2).fill([["div", ["look avatar"]], ["div", ["look name"]]]).flat());
check("the decoration is already there", slots.get("credit:2:avatar").c[0].c.length, 2);
now += 601_000;
await advanceLookups();
check("periodic redraws never repeat the lookups, even after a miss", questions(), []);
seen(STRANGER);
seen(FRIEND);
seen(DELETED);
renderAll();
const firstCard = slots.get("credit:0:avatar");
openCredits(credits);
renderAll();
ok("the same list keeps the prepared slots", slots.get("credit:0:avatar") === firstCard);
// Four known profiles, including two whose snowflakes differ only in the last digit.
seen(SHARED);
people[BLACK] = everything(BLACK, "Erin");
people[BLACK].avatar_decoration_data.asset = "a_3333";
seen(BLACK);
const allCards = [FRIEND, SHARED, STRANGER, BLACK];
openCredits(allCards.join(","));
renderAll();
const allFaces = allCards.map(id => `${cdn}avatars/${id}/a_1111.webp?size=128 56x56 r28`);
ok("every card started its own image before opening", allFaces.every(url => wanted.has(url)));
for (const url of allFaces) loaded.add(url);
renderAll();
check("only the fourth card waits for a new decoration", credit().filter(k => k.endsWith(":avatar")),
    ["credit:0:avatar", "credit:1:avatar", "credit:2:avatar"]);
const fourth = decoration.replace("a_2222", "a_3333");
ok("the missing layer is warming already", wanted.has(fourth));
loaded.add(fourth);
renderAll();
const layers = () => allCards.map((_, i) => slots.get(`credit:${i}:avatar`)?.c[0].c.length);
check("all four faces and decorations before opening", layers(), [2, 2, 2, 2]);
const cardNames = () => allCards.map((_, i) => texts(slots.get(`credit:${i}:name`)).join(""));
check("each name follows its own id", cardNames(), ["Alice", "Bob", "Carol", "Erin"]);
C.flux("USER_UPDATE", JSON.stringify({ op: 0, t: "USER_UPDATE", d: { id: SHARED, global_name: null, avatar_decoration_data: null } }));
renderAll();
check("a removed display name falls back to the username", cardNames(), ["Alice", "bob", "Carol", "Erin"]);
check("only that decoration disappears", layers(), [2, 1, 2, 2]);
const signedIn = C.accountCertain;
C.accountCertain = () => false;
C.accountsChanged();
renderAll(true);
check("a populated store cannot keep old credit slots during a switch", credit(), []);
C.accountCertain = signedIn;
C.uiSchedule(true, "RESUMED");
renderAll(true);
check("resume restores all four cards from the same account", [cardNames(), layers()],
    [["Alice", "bob", "Carol", "Erin"], [2, 1, 2, 2]]);
openCredits("");
check("no cards requested: release all slots", credit(), []);
await settle();
check("no requests for complete profiles or repeat visits", questions(), []);
seen(PLAIN);
loaded.add(defaultFace(PLAIN));
openCredits(PLAIN);
renderAll();
check("an explicit null avatar still shows the default", credit(), ["credit:0:avatar", "credit:0:name"]);
openCredits("");
const another = "100000000000000010";
people[another] = everything(another, "Hana");
const certain = C.accountCertain;
C.accountCertain = () => false;
openCredits(another);
await advanceLookups();
check("no requests without a confirmed account", questions(), []);
C.accountCertain = certain;
await advanceLookups();
check("after sign-in only the missing user is requested", questions(), [`GET /users/${another}`]);
check("received name", texts(slots.get("credit:0:name")).join(""), "Hana");
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "100000000000000098", username: "other" }, guilds: [] } }));
renderAll();
check("a different account cannot see the previous answer", credit(), []);
openCredits("");
await advanceLookups();
check("a late reply cannot restore removed cards", credit(), []);
now += 601_000;
questions();
const missingName = "100000000000000011", queued = "100000000000000012";
people[missingName] = everything(missingName, "Iris");
people[queued] = everything(queued, "Jules");
const partial = { ...people[missingName] };
delete partial.global_name;
says(partial);
online = false;
openCredits([missingName, queued].join(","));
await advanceLookups();
check("a missing global name starts a lookup, the outage holds the next", questions(), [`GET /users/${missingName}`]);
online = true;
await advanceLookups();
check("do not race the shared backoff", questions(), []);
now += 61_000;
await advanceLookups();
check("recover both missed cards after an outage", questions(), [missingName, queued].map(id => `GET /users/${id}`));
check("resolved display name wins when absent locally", texts(slots.get("credit:0:name")).join(""), "Iris");
check("the held credit is ready too", texts(slots.get("credit:1:name")).join(""), "Jules");
openCredits("");
now += 601_000;
questions();
openCredits([REFUSED, OFFLINE].join(","));
await advanceLookups();
check("a refusal stops the next lookup", questions(), [`GET /users/${REFUSED}`]);
now += 3_601_000;
await advanceLookups();
check("no retry loop after refusal", questions(), []);
check("no cards from a refused lookup", credit(), []);
openCredits("");
// A store fallback and a separate profile request must both belong to the same sign-in.
const login = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id, username: "test" }, guilds: [] } }));
const first = "100000000000000098", second = "100000000000000097";
check("fresh profile", (await fetchUserProfile(FRIEND))?.bio, "Hi");
C.accountCertain = () => false;
check("hide the cached profile during uncertainty", UserProfileStore.getUserProfile(FRIEND), undefined);
C.accountCertain = certain;
check("same sign-in can use the cache", UserProfileStore.getUserProfile(FRIEND)?.bio, "Hi");
says({ id: queued, username: "previous" });
const pendingLook = look_(queued, { profile: true });
login(second);
check("do not fall back to the old user after switching", await wait(pendingLook), undefined);
login(first);
check("returning to an account needs a new profile", UserProfileStore.getUserProfile(FRIEND), undefined);
says(people[SHARED]);
holdProfile = SHARED;
const pendingProfile = look_(SHARED, { profile: true });
for (let i = 0; i < 40 && !releaseProfile; i++) { await new Promise(setImmediate); now += 50; C.tick(); }
if (!releaseProfile) throw new Error("profile request never started");
login(second);
releaseProfile();
check("discard the whole look if the profile finishes after a switch", await wait(pendingProfile), undefined);
ok("nothing about them in the log", !logged.some(t => /10000000000000000\d|alice|bob|carol|dave|erin/i.test(t)), logged.join("\n"));
done();

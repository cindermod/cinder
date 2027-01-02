// Requests for favourites and affinities only belong to the confirmed session that started them.
import { bootCinder, bundle, check, done } from "./harness.mjs";

let held = false;
const requests = [];
const C = bootCinder({
    now: () => 1000, changesHeld: () => held, pluginEnabled: () => false,
    rest: (id, method, url) => { requests.push({ id, url }); return true; },
});
const [{ EmojiStore, UserAffinitiesStore: store }] = await bundle(["cinder/stores"]);
C.sync();
const settle = async () => { for (let i = 0; i < 3; i++) { C.tick(); await new Promise(resolve => setImmediate(resolve)); } };
const answer = (url, body) => {
    const index = requests.findIndex(one => one.url === url);
    if (index < 0) throw Error("missing fake request");
    globalThis.__cinderRestDone(requests.splice(index, 1)[0].id, 200, JSON.stringify(body), "");
};
const event = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const ready = () => event("READY", { user: { id: "1" }, guilds: [], session_id: "one" });
const favourites = () => EmojiStore.getDisambiguatedEmojiContext().favoriteEmojisWithoutFetchingLatest;
const settings = { settings: Buffer.from([42, 3, 10, 1, 57]).toString("base64") };
const list = { user_affinities: [{ other_user_id: "2", dm_probability: 0.6, communication_probability: 0.8 }] };
const emoji = "/users/@me/settings-proto/2", people = "/users/@me/affinities/v2/users";

check("before sign-in", [favourites(), await store.fetch(true), requests.length], [[], false, 0]);
ready();
favourites();
held = true;
await settle();
event("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 2, proto: settings.settings } });
check("held before the timer", [favourites(), await store.fetch(true), requests.length], [[], false, 0]);
held = false;
check("the held update was ignored", favourites(), []);
const first = store.fetch(true);
await settle();
held = true;
answer(people, list);
answer(emoji, settings);
await settle();
check("held while waiting", [await first, store.isFetching(), store.getUserAffinities(), favourites()], [false, false, [], []]);

held = false;
favourites();
const second = store.fetch(true);
await settle();
ready();
favourites();
const third = store.fetch(true);
await settle();
check("a reconnect can fetch before the old answers arrive", requests.length, 4);
answer(emoji, settings);
answer(people, list);
await settle();
check("the earlier login cannot replace the new request", [await second, favourites(), store.getUserAffinities(), store.isFetching()], [false, [], [], true]);
answer(emoji, settings);
answer(people, list);
await settle();
check("a confirmed login can fetch again", [await third, favourites(), store.getUserAffinity("2")?.otherUserId, requests.length], [true, ["9"], "2", 0]);
held = true;
check("hide populated caches and their ordering while uncertain",
    [favourites(), store.getState(), store.getUserAffinities(), store.getUserAffinitiesMap().size, store.getUserAffinity("2") ?? null,
        store.compare("2", "3"), store.compareByDmProbability("2", "3")],
    [[], { lastFetched: 0, userAffinities: [] }, [], 0, null, 0, 0]);
event("USER_SETTINGS_PROTO_UPDATE", { settings: { type: 2, proto: settings.settings } });
held = false;
check("the uncertain update invalidated the previous list", favourites(), []);
await settle();
answer(emoji, settings);
await settle();
check("the fresh answer is visible", favourites(), ["9"]);

// They can be changed on another device while this one isn't connected, and READY doesn't say so.
const emojiAsked = () => requests.filter(one => one.url === emoji).length;
event("RESUMED", {});
favourites();
await settle();
check("a resumed session missed nothing: nobody is asked", [favourites(), emojiAsked()], [["9"], 0]);
ready();
await settle();
check("a new session: nobody is asked before somebody needs them", emojiAsked(), 0);
check("... the known ones are shown until Discord has answered", favourites(), ["9"]);
favourites();
await settle();
check("... which is asked once", [favourites(), emojiAsked()], [["9"], 1]);
answer(emoji, { settings: Buffer.from([42, 3, 10, 1, 56]).toString("base64") });
await settle();
check("... then the new ones, and nobody is asked again", [favourites(), favourites(), (await settle(), emojiAsked())], [["8"], ["8"], 0]);
done();

// ReviewDB and SpotifyShareCommands on a phone, from their normal files: what works without signing in anywhere, and
// that nobody asks for a code or a token.
import { startPhone } from "./phone.mjs";
import { makeBox } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const USER = "123456789012345678", SERVER = "200000000000000001", TRACK = "4uLU6hMCjMI75M1A2tKUQC";
const review = (id, by, comment, more) => ({ id, comment, star: 0, timestamp: 1765000000, type: 0, sender: { id, discordID: String(900 + id), username: by, profilePhoto: `https://cdn.discordapp.com/${by}.png`, badges: [] }, ...more });
const session = activities => [{ session_id: "a", status: "online", active: true, activities }];
const listening = metadata => ({ id: "spotify:1", type: 2, name: "Spotify", sync_id: TRACK, details: "Song", state: "Ann; Bob", assets: { large_text: "Album" }, ...metadata && { metadata } });

async function start(plugins, { settings, inject = false, activity, reply, without = [] } = {}) {
    const box = makeBox(), d = makeDiscord(), asked = [], rest = [], system = others();
    for (const id of ["composer.text", "composer.refuse", "commands", "slot.chatbar", "wait", "image.inline", "gateway.inject", "answer"]) delete system[id];
    let p;
    system.fetch = { start(id, method, url, headers, body) {
        asked.push([method, url, headers.Authorization ?? headers.authorization ?? null, body]);
        const [status, data] = reply?.(url) ?? [200, { reviews: [], reviewCount: 0, hasNextPage: false }];
        setImmediate(() => p.host.from(0, "fetch", "done", JSON.stringify([id, status, "", "{}", btoa(JSON.stringify(data))])));
    } };
    system.rest = new Proxy({}, { get: (_, name) => (...a) => { rest.push([name, ...a]); } });
    // The app leaves gateway.inject out for now (Loader.m), and this one has no place for a note either.
    p = await startPhone({ plugins, settings, system, without: [...inject ? [] : ["gateway.inject"], "answer", ...without], discord: { ...d.files, ...box.files } });
    p.next = async () => { for (let i = 0; i < 5; i++) { p.tick(300); await p.settle(); await new Promise(r => setImmediate(r)); } };
    p.C.flux("READY", JSON.stringify({ d: { user: { id: "10", username: "me" }, session_id: "x", private_channels: [{ id: "1", type: 1, recipient_ids: ["20"] }], sessions: activity ? session([activity]) : [] } }));
    p.C.flux("SESSIONS_REPLACE", JSON.stringify({ d: activity ? session([activity]) : [] }));
    p.C.setSelected("1");
    await p.next();
    return { p, d, box, asked, rest };
}
// Messages that go out, as the request that Discord is asked to make.
const sent = x => x.rest.filter(r => r.includes("POST")).map(r => JSON.parse(r.find(a => /"content"/.test(a))).content);
const toasts = d => d.log.filter(l => l[0] === "toast").map(l => l[1]);

{   // ---- ReviewDB: reading ----
    const x = await start(["reviewDB"], { reply: () => [200, { reviewCount: 2, hasNextPage: false, reviews: [review(1, "ann", "nice"), review(2, "ReviewDB", "be kind", { type: 3 })] }] });
    const { p, d, asked, rest } = x;
    check("it runs, without signing in", [p.status("ReviewDB").started, p.status("ReviewDB").state, p.C.host.has("signin")], [true, "yes", false]);
    check("nobody is asked before reviews are opened", asked, []);
    const open = async (nav, props, id) => { const plugin = p.C.plugins.find(q => q.name === "ReviewDB"), items = []; p.C.runAs("ReviewDB", plugin.contextMenus[nav], plugin, items, props); items.find(i => i.props.id === id).props.action(); await p.next(); };
    await open("user-context", { user: { id: USER, username: "ann" } }, "vc-rdb-user-reviews");
    check("then for this one person, once, without a sign-in", asked.map(a => [a[0], a[1].split("?")[0], a[2]]), [["GET", `https://manti.vendicated.dev/api/reviewdb/users/${USER}/reviews`, null]]);
    const text = d.sheets.at(-1).root.text();
    ok("the reviews", text.includes("nice") && text.includes("be kind"), text);
    check("no vote, no login, no field to write in, and it says where to write", [/Log in|Submit|Delete|Report|▲/.test(text), d.sheets.at(-1).root.all("TextInput").length, /use ReviewDB on a computer/.test(text)], [false, 0, true]);
    await open("guild-context", { guild: { id: SERVER, name: "Club" } }, "vc-rdb-server-reviews");
    check("a server's", asked.at(-1)[1].includes(`/users/${SERVER}/reviews`), true);
    p.C.flux("CONNECTION_OPEN", JSON.stringify({ d: {} }));
    await p.next();
    check("connecting again asks nobody", asked.length, 2);
    check("Discord was asked for nothing", rest, []);
    const def = p.C.plugins.find(q => q.name === "ReviewDB").settings.def;
    check("no settings for a login", [def.account.hidden, def.notifyReviews.hidden, !!def.showWarning.hidden], [true, true, false]);
    ok("its page says who learns what", /learns whose/.test(p.status("ReviewDB").notes.join(" ")));
}
{   // ---- nobody reviews somebody who doesn't want it ----
    const x = await start(["reviewDB"], { reply: () => [200, { reviewCount: 0, hasNextPage: false, hasOptedOut: true, reviews: [] }] });
    const plugin = x.p.C.plugins.find(q => q.name === "ReviewDB"), items = [];
    x.p.C.runAs("ReviewDB", plugin.contextMenus["user-context"], plugin, items, { user: { id: USER, username: "ann" } });
    items[0].props.action();
    await x.p.next();
    const text = x.d.sheets.at(-1).root.text();
    check("opted out: that, and no advice to write one", [/opted out/.test(text), /To write a review/.test(text)], [true, false]);
}
{   // ---- a way in ----
    const state = async without => { const { p } = await start(["reviewDB"], { without }); const { state, started, missing, without: lost } = p.status("ReviewDB"); return [state, started, missing, lost.filter(f => f.startsWith("menu."))]; };
    check("one of the two menus is enough", [await state(["menu.user"]), await state(["menu.guild"])], [["yes", true, [], ["menu.user"]], ["yes", true, [], ["menu.guild"]]]);
    check("without both there is no place to open it, and its page says so", await state(["menu.user", "menu.guild"]), ["yes", true, [], ["menu.user", "menu.guild"]]);
}
{   // ---- a login from somewhere else is neither read nor sent ----
    const { p, asked } = await start(["reviewDB"], { settings: { ReviewDB: { token: "old" } } });
    const data = p.shim("@api/DataStore");
    await data.set("rdb-auth", { 10: { token: "SECRET-TOKEN" } });
    p.C.flux("CONNECTION_OPEN", JSON.stringify({ d: {} }));
    await p.next();
    check("nothing is asked with it", [asked.length, p.log.some(l => l.includes("SECRET"))], [0, false]);
}
{   // ---- SpotifyShareCommands ----
    const run = async (name, activity, more) => {
        const x = await start(["spotifyShareCommands"], { activity, ...more });
        x.box.list(x.p);
        await x.p.next();
        x.box.pick(x.p, name, more?.message ? [{ name: "message", type: 3, value: more.message }] : []);
        await x.p.next();
        return x;
    };
    const ids = { album_id: "ALBUM", artist_ids: ["ARTIST"] };
    let x = await run("track", listening(ids), { message: "listen:" });
    check("it runs", [x.p.status("SpotifyShareCommands").state, x.p.status("SpotifyShareCommands").started], ["yes", true]);
    check("the track, with a message", sent(x), [`listen: https://open.spotify.com/track/${TRACK}`]);
    x = await run("album", listening(ids));
    check("the album", sent(x), ["https://open.spotify.com/album/ALBUM"]);
    x = await run("artist", listening(ids));
    check("the artist", sent(x), ["https://open.spotify.com/artist/ARTIST"]);
    x = await run("album", listening());
    check("an activity without the ids: it says so, and asks nobody for a token", [sent(x), toasts(x.d), x.rest, x.asked], [[], ["Failed to find the album on spotify."], [], []]);
    x = await run("track");
    check("no music: a toast", [sent(x), toasts(x.d)], [[], ["You're not listening to any music."]]);
}
{   // ---- what only the user sees, on any host ----
    const { p, d } = await start([]);
    const say = p.shim("@api/Commands").sendBotMessage;
    // As the answer to a command, one for each.
    const sendBotMessage = (channel, m) => p.C.asked("T", "/t", channel, () => p.C.runAs("T", say, undefined, channel, m));
    sendBotMessage("1", { content: "It failed:\n```\nbecause\n```" });
    sendBotMessage("1", { content: "a".repeat(300) });
    sendBotMessage("1", { embeds: [{}] });
    sendBotMessage("1", { content: null, embeds: [{}] });
    await p.next();
    check("as a toast: without marks, not too long, never an empty one", toasts(d), ["It failed:\nbecause", `${"a".repeat(200)}...`]);
    d.log.length = 0;
    const long = text => { sendBotMessage("1", { content: text }); };
    long(`${"a".repeat(199)}😀 and more`);
    long(`${"a".repeat(198)}👩‍👩‍👧 and more`);
    long("😀".repeat(200));
    await p.next();
    check("cut between characters, never inside an emoji", [toasts(d), toasts(d).every(t => t.isWellFormed())], [[`${"a".repeat(199)}😀...`, `${"a".repeat(198)}👩...`, "😀".repeat(200)], true]);
    d.log.length = 0;
    p.C.paneChannel("2");
    sendBotMessage("1", { content: "private" });
    await p.next();
    check("in another chat by then: only that it is done", toasts(d), ["/t is done"]);
    const y = await start([], { inject: true }), shown = [];
    y.p.host.state(y.p.discord.session, "gateway.inject", "yes");   // found: before that a message would be lost
    y.p.C.flux = (flux => (type, ...a) => { if (type === "MESSAGE_CREATE") shown.push(JSON.parse(a[0]).d.content); return flux(type, ...a); })(y.p.C.flux);
    y.p.shim("@api/Commands").sendBotMessage("1", { content: "hello" });
    await y.p.next();
    check("in the chat where the host can", [shown, toasts(y.d)], [["hello"], []]);
}
done();

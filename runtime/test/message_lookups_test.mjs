// A delayed message menu lookup belongs to its original login, message and target.
// Run: node runtime/test/message_lookups_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const logged = [], notices = [], updates = [], pending = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => true,
    notifLogAdd: value => { logged.push(JSON.parse(value)); },
    notify: (...args) => { notices.push(args.join(" ")); return true; },
    inject: frame => { updates.push(JSON.parse(frame).d); return true; },
});
const [{ default: Reply }, { default: Mention }, { RestAPI }] = await bundle([
    "plugins/validReply/index.tsx", "plugins/validUser/index.tsx", "@webpack/common",
], { imports: BOOT_IMPORTS });
C.sync();
const asked = [];
RestAPI.get = options => { asked.push(options); return new Promise((resolve, reject) => pending.push(Object.assign(resolve, { reject }))); };
const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const login = id => flux("READY", { user: { id, username: "test" }, guilds: [] });
const msg = (id, content, extra) => ({ id, channel_id: "70", author: { id: "8", username: "author" }, content, mentions: [], ...extra });
const create = m => flux("MESSAGE_CREATE", m);
const edit = (id, fields) => flux("MESSAGE_UPDATE", { id, channel_id: "70", ...fields });
const reply = (id, target) => create(msg(id, "before", { type: 19, message_reference: { message_id: target } }));
const action = (plugin, id) => {
    const menu = [];
    plugin.contextMenus.message(menu, { message: { id, channel_id: "70" } });
    return menu[0]?.props.action;
};
const clear = () => { updates.length = notices.length = 0; };
const counts = () => [updates.length, notices.length, pending.length];
const finish = (target, text) => pending.shift()({ body: [msg(target, text)] });
login("1");
reply("100", "90");
let task = action(Reply, "100")();
edit("100", { content: "edited" });
finish("90", "original target");
await task;
check("reply retains the latest parent", [updates[0]?.content, updates[0]?.referenced_message.content], ["edited", "original target"]);
check("one preview", counts(), [1, 1, 0]);

clear();
create(msg("90", "newer target"));
reply("101", "90");
await action(Reply, "101")();
check("store beats the earlier lookup", [updates[0]?.referenced_message.content, pending.length], ["newer target", 0]);

let nextReply = 110;
for (const why of ["deleted", "filled", "changed", "target edited", "target removed", "stopped", "switched"]) {
    clear();
    const id = String(nextReply++);
    reply(id, "91");
    task = action(Reply, id)();
    if (why === "deleted") flux("MESSAGE_DELETE", { channel_id: "70", id });
    if (why === "filled") edit(id, { referenced_message: msg("91", "already here") });
    if (why === "changed") edit(id, { message_reference: { message_id: "92" } });
    if (why === "target edited") edit("91", { content: "a different target" });
    if (why === "target removed") flux("MESSAGE_DELETE_BULK", { channel_id: "70", ids: ["91"] });
    if (why === "stopped") Reply.stop();
    if (why === "switched") {
        // Prime a target outside the message store after the earlier stop().
        reply("119", "89");
        const prime = action(Reply, "119")();
        pending.pop()({ body: [msg("89", "first login")] });
        await prime;
        check("first account resolved the target", updates[0]?.referenced_message.content, "first login");
        clear();
        login("2");
        reply(id, "91");
    }
    finish("91", "stale");
    await task;
    check("no stale reply after " + why, counts(), [0, 0, 0]);
}

reply("120", "89");
task = action(Reply, "120")();
check("separate cache on the new login", pending.length, 1);
finish("89", "second login");
await task;
check("new login has its own answer", updates[0]?.referenced_message.content, "second login");

clear();
create(msg("130", "<@30> <@31>"));
task = action(Mention, "130")();
edit("130", { content: "edited <@!31>" });
pending.shift()({ body: { user: { id: "30", username: "gone" } } });
await new Promise(r => setImmediate(r));
pending.shift()({ body: { user: { id: "31", username: "kept" } } });
await task;
check("only present mentions are added", [updates[0]?.content, updates[0]?.mentions.map(u => u.id)], ["edited <@!31>", ["31"]]);
check("only present mentions are announced", [notices.length, notices[0]?.includes("kept"), notices[0]?.includes("gone")], [1, true, false]);

// Discord refuses /users/:id to Phoenix, so the look-up asks for the profile, as a click of the user.
check("asks for the profile", asked.at(-1), { url: "/users/31/profile", query: { with_mutual_guilds: false, with_mutual_friends_count: false }, clicked: true });

const missingAccess = { status: 403, body: { code: 50001 } };
const ask = async (id, content, ...answers) => {
    clear();
    asked.length = 0;
    create(msg(id, content));
    const over = action(Mention, id)();
    for (const answer of answers) {
        if (answer.status) pending.shift().reject(answer); else pending.shift()(answer);
        await new Promise(r => setImmediate(r));
    }
    await over;
    return [asked.map(o => o.url.split("/")[2]), logged.at(-1)?.body.split("\n")];
};
const hidden34 = "Discord doesn't tell your account who this is: 34";
check("says why there is no name", await ask("131", "<@34> <@35>", missingAccess, { status: 404 }), [["34", "35"], ["Unknown user: 35", hidden34]]);
check("nothing changes without a name", updates.length, 0);
check("a no is not asked for again", await ask("132", "<@34> <@35>"), [[], ["Unknown user: 35", hidden34]]);
Mention.stop();
check("... nor after switching the plugin off and on", await ask("133", "<@34>"), [[], [hidden34]]);
check("after a refusal for all, nobody else is asked for", await ask("134", "<@36> <@37>", { status: 403, body: { code: 40001 } }),
    [["36"], ["Discord doesn't tell your account who this is: 36", "Could not load (try again later): 37"]]);
check("who wasn't asked for can be asked for later", (await ask("135", "<@36> <@37>", { body: { user: { id: "37", username: "later" } } }))[0], ["37"]);
asked.length = 0;
create(msg("136", "<@38>"));
Mention.contextMenus.message([], { message: { id: "136", channel_id: "70" } });
check("no request without a click", asked, []);
create({ ...msg("137", "hi"), author: { id: "39", username: "known" } });
create(msg("138", "<@39>"));
check("nobody is asked for whose name is known", action(Mention, "138"), undefined);

let next = 140;
for (const why of ["removed", "deleted", "stopped", "switched"]) {
    clear();
    const id = String(next++), first = id + "1", both = `hello <@${first}> <@${id}2>`;
    create(msg(id, both));
    task = action(Mention, id)();
    if (why === "removed") edit(id, { content: "nothing" });
    if (why === "deleted") flux("MESSAGE_DELETE", { channel_id: "70", id });
    if (why === "stopped") Mention.stop();
    if (why === "switched") { login("3"); create(msg(id, both)); }
    pending.shift()({ body: { user: { id: first, username: "stale" } } });
    await task;
    check("no next lookup or old names after " + why, counts(), [0, 0, 0]);
}

clear();
const hidden = "answer ||a `||` \n number 42|| end";
create(msg("151", hidden));
reply("152", "151");
await action(Reply, "152")();
check("reply notification hides spoilers", notices[0]?.includes("answer [spoiler] end"), true);
check("the original reply keeps its markup", updates[0]?.referenced_message.content, hidden);
clear();
reply("153", "154");
task = action(Reply, "153")();
finish("154", "a".repeat(280) + " ||answer" + "b".repeat(100) + "|| ok");
await task;
check("hide before the preview limit", [notices[0]?.includes("answer"), notices[0]?.includes("[spoiler] ok")], [false, true]);
check("the notification log only saves the masked body", logged.at(-1)?.body, "a".repeat(280) + " [spoiler] ok");
clear();
create(msg("155", "literal `||code||` and ||other|| ok"));
reply("156", "155");
await action(Reply, "156")();
check("code markers are literal", notices[0]?.includes("literal `||code||` and [spoiler] ok"), true);
clear();
const wide = "t".repeat(299) + "e\u0301!";
create(msg("157", wide));
reply("158", "157");
await action(Reply, "158")();
check("reply preview keeps accents with their letters", logged.at(-1)?.body, "t".repeat(299) + "…");
check("preview leaves the whole reply intact", updates[0]?.referenced_message.content, wide);
done();

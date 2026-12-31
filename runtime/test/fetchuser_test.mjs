// UserUtils.getUser for somebody the stores don't know: asked for at Discord, and then a user as any other, but not in the store.
// Run: node runtime/test/fetchuser_test.mjs (needs npm install in runtime/tools).
import path from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, R } from "./harness.mjs";

const asked = [];
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    rest: (id, method, url) => {
        asked.push(`${method} ${url}`);
        const there = url === "/users/11";
        setImmediate(() => globalThis.__cinderRestDone(id, there ? "200" : "404", there ? JSON.stringify({ id: "11", username: "alice", global_name: "Alice", avatar: "abc" }) : "{}", there ? "" : "HTTP 404"));
        return true;
    },
});
const { UserUtils, UserStore, ValidUser } = await bundle({ ts: `
    export { default as ValidUser } from ${JSON.stringify(path.join(R, "plugins/validUser/index.tsx"))};
    export { UserStore, UserUtils } from "@webpack/common";
` }, { imports: BOOT_IMPORTS });

// Asked for while somebody is signed in, one after the other (cinder/lookups.js).
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "1", username: "me" }, guilds: [] } }));
const wait = async promise => { let over = false; promise.finally(() => over = true).catch(() => { }); while (!over && now < 60_000) { await new Promise(r => setImmediate(r)); now += 50; C.tick(); } return promise; };
asked.length = 0;

// ValidUser offers "Fix Unknown Mentions" while the user isn't in the store: also after somebody else looked them up.
C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d: { id: "901", channel_id: "700", author: { id: "5", username: "bot", bot: true }, content: "hi <@11>", mentions: [] } }));
const offered = () => {
    const items = [];
    ValidUser.contextMenus.message(items, { message: { id: "901", channel_id: "700" } });
    return items.length;
};
check("ValidUser offers to fix the mention", offered(), 1);

const user = await wait(UserUtils.getUser("11"));
check("what Discord's user objects have", [user.getAvatarURL?.(undefined, 64), user.globalName, user.tag, user.isBot?.()],
    ["https://cdn.discordapp.com/avatars/11/abc.webp?size=64", "Alice", "alice", false]);
check("not in the store", UserStore.getUser("11"), undefined);
check("... so ValidUser still offers to fix the mention", offered(), 1);
check("... and not asked for again", [(await UserUtils.getUser("11")).tag === user.tag, asked.filter(a => /users\/\d/.test(a))], [true, ["GET /users/11"]]);
check("nobody has that id: an error, and nobody in the store", [await wait(UserUtils.getUser("12")).then(() => "found", e => e.status), UserStore.getUser("12")], [404, undefined]);

// A user fetched separately can still have a server picture. Check the current membership on every call.
const dispatch = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
const member = avatar => dispatch("GUILD_MEMBER_UPDATE", { guild_id: "10", user: { id: "11" }, roles: [], avatar });
const cdn = "https://cdn.discordapp.com";
const globalPicture = cdn + "/avatars/11/abc.webp?size=32";
const picture = cdn + "/guilds/10/users/11/avatars/";
member("a_red");
check("a fetched user uses the server avatar", [user.hasAvatarForGuild("10"), user.getAvatarURL("10", 32)],
    [true, picture + "a_red.webp?size=32&animated=true"]);
check("a still server avatar", user.getAvatarURL("10", 40, false), picture + "a_red.webp?size=40");
check("scoped to one server", [user.hasAvatarForGuild("12"), user.getAvatarURL("12", 32), user.getAvatarURL(null, 32)],
    [false, globalPicture, globalPicture]);
member("blue");
check("an updated avatar on a copy", { ...user }.getAvatarURL("10", 64), picture + "blue.webp?size=64");
member(null);
check("the account avatar when cleared", [user.hasAvatarForGuild("10"), user.getAvatarURL("10", 32)], [false, globalPicture]);
member("green");
dispatch("GUILD_MEMBER_REMOVE", { guild_id: "10", user: { id: "11" } });
check("the account avatar after leaving", [user.hasAvatarForGuild("10"), user.getAvatarURL("10", 32)], [false, globalPicture]);
const animated = { ...user, avatar: "a_account" };
check("animation can be disabled", [animated.getAvatarURL(), animated.getAvatarURL(undefined, 128, false)],
    [cdn + "/avatars/11/a_account.gif?size=128", cdn + "/avatars/11/a_account.webp?size=128"]);
const missing = { ...user, id: "29360128", avatar: null, discriminator: "0014" };
check("legacy default avatar", missing.getAvatarURL("10"), cdn + "/embed/avatars/4.png");
check("modern default avatar", { ...missing, discriminator: "0" }.getAvatarURL(), cdn + "/embed/avatars/1.png");
check("no extra requests for avatar choices", asked.filter(a => /users\/\d/.test(a)), ["GET /users/11", "GET /users/12"]);
done();

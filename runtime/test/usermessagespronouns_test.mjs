// Node test: UserMessagesPronouns takes pronouns from the profiles Discord fetches, and names that are on
// screen are drawn again when somebody's are new.
// Run: node runtime/test/usermessagespronouns_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const enabled = { UserMessagesPronouns: true };
let changed = 0;
const C = bootCinder({ decorationsChanged: () => { changed++; }, pluginEnabled: n => enabled[n] ?? false });
const { profileFetched, profileSaved, clearProfiles } = await bundle("plugins/userMessagesPronouns/profiles.ts");
const { default: Plugin } = await bundle("plugins/userMessagesPronouns/index.ts");
C.sync();
const news = fn => { const before = changed; fn(); return changed - before; };
const profile = (pronouns, server) => ({ user: { id: "2" }, user_profile: { pronouns }, ...(server === undefined ? {} : { guild_member_profile: { guild_id: "10", pronouns: server } }) });

check("the plugin", Plugin.name, "UserMessagesPronouns");
check("nobody has any: nothing to draw", news(() => profileFetched(profile(""))), 0);
check("new ones", news(() => profileFetched(profile("she/her"))), 1);
check("the same again", news(() => profileFetched(profile("she/her"))), 0);
check("others in a server", [news(() => profileFetched(profile("she/her", "they/them"))), news(() => profileFetched(profile("she/her", "they/them")))], [1, 0]);
check("your own, saved", [news(() => profileSaved("2", null, { pronouns: "he/him" })), news(() => profileSaved("2", "10", { pronouns: "" })), news(() => profileSaved("3", null, { pronouns: "he/him" }))], [1, 1, 0]);
clearProfiles();
check("after a logout they are new again", news(() => profileFetched(profile("he/him"))), 1);

// Through the plugin: what Discord fetched shows after the time.
const deco = () => C.messageDecoration(JSON.stringify({ id: "90", channel_id: "50", type: 0, author: { id: "2", username: "alice" } }));
check("before a profile was fetched", deco(), "");
Plugin.httpResponse["GET /users/:id/profile"](profile("she/her"), { status: 200 });
check("the header", deco(), "she/her");
enabled.UserMessagesPronouns = false;
C.sync();
check("off", deco(), "");
done();

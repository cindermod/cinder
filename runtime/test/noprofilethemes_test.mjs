// Read synthetic profile responses through NoProfileThemes without any requests.
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const C = bootCinder({ pluginEnabled: () => true, now: () => 1000 });
const { default: plugin } = await bundle("plugins/noProfileThemes/index.ts", { imports: ["cinder/stores"] });
C.sync();
ok("NoProfileThemes started", plugin.started);
const ready = id => C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id }, guilds: [] } }));
function profile(id) {
    return {
        user: { id, username: "test" }, premium_type: 2,
        user_profile: { theme_colors: [12, 13], bio: "user" },
        guild_member_profile: { theme_colors: [16, 17], bio: "member" },
    };
}
const respond = (body, status = 200) =>
    C.http("res:GET /users/:id/profile", "/users/" + body.user.id + "/profile", status, JSON.stringify(body));
check("before the current user is known", respond(profile("1")), "");
ready("1");
check("leave my own profile alone", respond(profile("1")), "");
check("an error response is not a profile", respond(profile("2"), 404), "");
const expected = profile("2");
expected.user_profile.theme_colors = expected.guild_member_profile.theme_colors = null;
expected.premium_type = 1;
check("clear both themes but keep both bios", JSON.parse(respond(profile("2"))), expected);
check("a second pass makes no changes", respond(expected), "");
const onlyUser = { user: { id: "3" }, user_profile: { theme_colors: [0, 0] } };
check("a profile without a member record", JSON.parse(respond(onlyUser)), { user: { id: "3" }, user_profile: { theme_colors: null } });
ready("2");
check("respect the new current user", respond(profile("2")), "");
check("a previous user is now another profile", JSON.parse(respond(profile("1"))).user_profile.theme_colors, null);
done();

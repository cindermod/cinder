// UserUtils.getUser for somebody the stores don't know: asked for at Discord, and then a user as any other.
// Run: node runtime/test/fetchuser_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const asked = [];
bootCinder({
    rest: (id, method, url) => {
        asked.push(`${method} ${url}`);
        const there = url === "/users/11";
        setImmediate(() => globalThis.__cinderRestDone(id, there ? "200" : "404", there ? JSON.stringify({ id: "11", username: "alice", global_name: "Alice", avatar: "abc" }) : "{}", there ? "" : "HTTP 404"));
        return true;
    },
});
const { UserUtils, UserStore } = await bundle({ ts: `export { UserStore, UserUtils } from "@webpack/common";` }, { imports: BOOT_IMPORTS });

const user = await UserUtils.getUser("11");
check("what Discord's user objects have", [user.getAvatarURL?.(undefined, 64), user.globalName, user.tag, user.isBot?.()],
    ["https://cdn.discordapp.com/avatars/11/abc.webp?size=64", "Alice", "alice", false]);
check("in the store from then on", UserStore.getUser("11") === user, true);
check("... and not asked for again", [await UserUtils.getUser("11") === user, asked], [true, ["GET /users/11"]]);
check("nobody has that id: an error, and nobody in the store", [await UserUtils.getUser("12").then(() => "found", e => e.status), UserStore.getUser("12")], [404, undefined]);
done();

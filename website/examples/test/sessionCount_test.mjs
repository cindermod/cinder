import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let enabled = true;
let reply;
const C = bootCinder({
    pluginEnabled: () => enabled,
    inject: frame => { reply = JSON.parse(frame).d; }
});
const { count } = await bundle("plugins/sessionCount/index.ts", {
    imports: BOOT_IMPORTS
});
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { user: { id: "5", username: "me" }, guilds: [] } }));
C.sync();

function receive(channel, bot = false) {
    const d = { channel_id: channel, author: { id: "7", bot } };
    C.flux("MESSAGE_CREATE", JSON.stringify({ op: 0, t: "MESSAGE_CREATE", d }));
}
receive("1");
receive("1");
receive("2", true);
check("two messages", count("1"), 2);
check("ignore bots", count("2"), 0);
receive("2");
check("separate channels", count("2"), 1);
C.runCommand("/sessioncount", "1");
await new Promise(resolve => setImmediate(resolve));
check("local reply", reply?.content, "Message events: 2");
check("reply does not count itself", count("1"), 2);
enabled = false;
C.sync();
receive("1");
check("command removed", C.hasCommand("/sessioncount"), false);
check("disabled and cleared", count("1"), 0);
enabled = true;
C.sync();
receive("1");
check("restart counts once", count("1"), 1);
done();

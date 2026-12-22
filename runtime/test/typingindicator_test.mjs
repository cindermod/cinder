// Node test: TypingIndicator. Someone starting to type asks Phoenix to draw the channel list again,
// and so does their 9 s running out; where no channel row takes plugin names (channelListRows() is
// 0, as on Linux) neither does, because every redraw there draws the whole window for nothing.
// Run: node runtime/test/typingindicator_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let now = 1000, rows = 2, redraws = 0;
const C = bootCinder({
    requestRedraw: () => { redraws++; },
    now: () => now, pluginEnabled: name => name === "TypingIndicator",
    channelListRows: () => rows,
    iconMarker: (path, svg) => `[${path || "svg"}]`,
});
await bundle(["plugins/typingIndicator"]);
C.sync();

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); C.tick?.(); };
const gw = (t, d) => { const frame = JSON.stringify({ op: 0, t, d }); C.intercept(t, frame); C.flux(t, frame); };
const during = async fn => { redraws = 0; await fn(); await settle(); return redraws; };
const type = () => gw("TYPING_START", { channel_id: "100", guild_id: "1", user_id: "7", timestamp: 1 });
const expire = async () => { for (let i = 0; i < 12; i++) { now += 1000; await settle(); } };

gw("READY", { user: { id: "8", username: "me" }, guilds: [{ id: "1", name: "g", owner_id: "9", roles: [], channels: [{ id: "100", type: 0, name: "general" }] }], private_channels: [], relationships: [] });
await settle();

check("typing draws the channel list again", await during(type) > 0, true);
check("the row shows the dots", C.channelListName("100", "general").startsWith("general "), true);
check("typing running out draws it again", await during(expire) > 0, true);
check("the row is Phoenix's again", C.channelListName("100", "general"), "");

rows = 0;
check("no channel rows: typing draws nothing", await during(type), 0);
check("no channel rows: running out draws nothing", await during(expire), 0);

done();

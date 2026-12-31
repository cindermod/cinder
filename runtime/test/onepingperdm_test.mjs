// Exercise the plugin through the normal order of interception and store updates.
// All events, settings and accounts are synthetic.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const prefs = {};
const C = bootCinder({
    pluginEnabled: () => true, now: () => 1000,
    settingGet: (plugin, key) => plugin === "OnePingPerDM" ? JSON.stringify(prefs[key]) : key === "welcomeSeen" ? "true" : undefined,
});
const { default: plugin } = await bundle("plugins/onePingPerDM/index.ts", { imports: BOOT_IMPORTS });
C.sync();
ok("OnePingPerDM started", plugin.started);
const frame = (t, d) => JSON.stringify({ op: 0, t, d });
const ready = id => C.flux("READY", frame("READY", {
    user: { id }, guilds: [{ id: "5", name: "test", channels: [{ id: "33", type: 0 }] }],
    private_channels: [{ id: "11", type: 1, recipient_ids: ["2"] }, { id: "22", type: 3, recipient_ids: ["2", "3"] }],
}));
const ack = (channel_id, message_id) => C.flux("MESSAGE_ACK", frame("MESSAGE_ACK", { channel_id, message_id }));
const message = (channel_id, id, fields = {}) => {
    const input = frame("MESSAGE_CREATE", { channel_id, id, author: { id: "2" }, content: "Hi", ...fields });
    const output = C.intercept("MESSAGE_CREATE", input) || input;
    C.flux("MESSAGE_CREATE", output);
    return JSON.parse(output).d.flags ?? 0;
};
const silent = 1 << 12;
ready("1");
check("first DM pings", message("11", "101"), 0);
check("second DM adds silence without clearing other flags", message("11", "102", { flags: 4 }), silent | 4);
check("another conversation pings independently", message("22", "103"), 0);
check("second group DM is silent", message("22", "104", { author: { id: "3" } }), silent);
check("first server message is unchanged", message("33", "105", { guild_id: "5" }), 0);
check("second server message is unchanged", message("33", "106", { guild_id: "5" }), 0);
ack("11", "101");
check("partial acknowledgement leaves unread messages", message("11", "107"), silent);
ack("11", "107");
check("a full acknowledgement resets the limit", message("11", "108"), 0);
check("ordinary mention follows the limit by default", message("11", "109", { mentions: [{ id: "1" }] }), silent);
prefs.allowMentions = true;
check("mention exception for my user object", message("11", "110", { mentions: [{ id: "1" }] }), 0);
check("mention exception for my id", message("22", "111", { mentions: ["1"] }), 0);
check("mention of another user", message("22", "112", { mentions: ["3"] }), silent);
prefs.allowEveryone = true;
check("everyone exception", message("22", "113", { mention_everyone: true }), 0);
prefs.channelToAffect = "user_dm";
check("user DM mode skips groups", message("22", "114"), 0);
check("user DM mode still affects DMs", message("11", "115"), silent);
prefs.channelToAffect = "group_dm";
check("group mode skips DMs", message("11", "116"), 0);
check("group mode affects groups", message("22", "117"), silent);
prefs.channelToAffect = "both_dms";
check("own message in an unread DM is unchanged", message("11", "118", { author: { id: "1" } }), 0);
check("a reply marks the conversation read", message("11", "119"), 0);
ready("4");
check("unread limits do not follow a login change", message("22", "120"), 0);
done();

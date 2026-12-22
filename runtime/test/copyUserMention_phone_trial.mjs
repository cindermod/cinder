// Phone checkout only. Run node runtime/test/copyUserMention_phone_trial.mjs after applying this port.
// Simulated profile popup and a fake clipboard. No device or live Discord session.
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done } from "./harness.mjs";

const plugins = ["copyUserMention"];
const profile = "modules/user_profile/native/UserProfileOverflowMenu.tsx";
const d = makeDiscord(), copies = [];
const p = await startPhone({
    plugins, discord: d.files,
    system: others({ clipboard: { copy(text) { copies.push(text); return true; } } })
});
await p.settle();
const show = id => d.mount(p, profile, {
    user: { id }, currentUser: { id: "7" }, displayProfile: { guildId: "30" },
    channel: { id: "20", guild_id: "30" }
});
const root = show("1234567890123456789");
check("one entry between the stock sections", root.all("Popup")[0].props.sections,
    [["Copy User ID"], ["Copy User Mention"], ["Block"]]);
check("opening a profile does not copy", copies, []);
d.press(root, "Copy User Mention");
await p.settle();
check("copies a mention verbatim", copies, ["<@1234567890123456789>"]);
d.press(root, "Copy User ID");
check("the stock entry still works", d.log, [["Copy User ID", "1234567890123456789"]]);
d.press(show("42"), "Copy User Mention");
await p.settle();
check("copies the next profile", copies, ["<@1234567890123456789>", "<@42>"]);
const channelSheet = "modules/channel/native/ChannelLongPressActionSheet.tsx";
d.channels = { 50: { id: "50", type: 1, recipients: ["8"], name: "" } };
const dm = await d.show(p, channelSheet, { channelId: "50", onClose() { } });
d.press(dm, "Copy User Mention");
await p.settle();
check("a private chat copies its recipient", copies.at(-1), "<@8>");
check("nothing failed", p.failed, []);

const unavailable = await startPhone({ plugins, client: ["menu.user"] });
await unavailable.settle();
const missing = phone => {
    const { started, missing } = phone.status("CopyUserMention");
    return [started, missing];
};
check("missing clipboard keeps the plugin off", missing(unavailable), [false, ["clipboard"]]);
const noMenu = await startPhone({ plugins, client: [], system: { clipboard: { copy() { return true; } } } });
await noMenu.settle();
check("missing user menu keeps the plugin off", missing(noMenu), [false, ["menu.user"]]);
done();

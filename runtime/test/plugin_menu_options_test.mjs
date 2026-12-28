// The menu controls describe what Cinder actually shows and preserve older choices.
// Run: node runtime/test/plugin_menu_options_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let generation = 0;
const values = new Map([["MemberCount.memberList", "false"], ["MemberCount.toolTip", "false"], ["NoReplyMention.inverseShiftReply", "true"]]), states = new Map();
const C = bootCinder({
    pluginEnabled: () => true,
    now: () => 1000,
    optionState: (name, state) => states.set(name, JSON.parse(state)),
    settingsGen: () => generation,
    settingGet: (name, key) => values.get(name + "." + key),
    settingSet: (name, key, value) => { values.set(name + "." + key, value); generation++; },
});
const [{ default: Counts }, { default: Emoji }, { planImport }, , , { default: Replies }] = await bundle([
    "plugins/memberCount/index.tsx", "plugins/copyEmojiMarkdown/index.tsx",
    "cinder/vencordImport", "plugins/typingIndicator/index.tsx", "plugins/showTimeoutDuration/index.tsx",
    "plugins/noReplyMention/index.tsx", "plugins/copyFileContents/index.tsx", "plugins/dearrow/index.tsx", "plugins/messageClickActions/index.ts"
]);
C.sync();
const options = name => JSON.parse(C.describe()).find(p => p.name === name).options;
const labels = (plugin, key) => options(plugin).find(o => o.key === key).options.map(o => o.label);
check("stationary typing dots", labels("TypingIndicator", "indicatorMode"), ["Avatars and dots", "Dots", "Avatars"]);
check("timeout wording", labels("ShowTimeoutDuration", "displayStyle"), ["Include the username", "Duration only"]);
check("only menu controls for counts", options("MemberCount").map(o => o.key), ["showInMenu", "voiceActivity"]);
const unicode = options("CopyEmojiMarkdown").find(o => o.key === "copyUnicode");
check("the picker cannot identify standard emoji", [unicode.unavailable, unicode.default, states.get("CopyEmojiMarkdown").disabled], [true, false, ["copyUnicode"]]);
const shift = options("NoReplyMention").find(o => o.key === "inverseShiftReply");
check("only double-click replies expose Shift", [!!shift.unavailable, shift.description.includes("MessageClickActions")], [false, true]);
check("keep the imported Shift choice", values.get("NoReplyMention.inverseShiftReply"), "true");
const copy = JSON.parse(C.describe()).find(p => p.name === "CopyFileContents");
check("attachment copy is a menu item", copy.description.includes("message menu"), true);
const toggle = options("Dearrow").find(o => o.key === "hideButton");
check("the Dearrow control names both menu actions", toggle.description, "Hide Dearrow and Restore Original in the message menu.");

const emoji = id => {
    const children = [];
    Emoji.contextMenus["expression-picker"](children, { target: { dataset: { type: "emoji", name: "cat", id } } });
    return children.map(child => child.props.label);
};
check("custom emoji alone offer the copy action", [emoji(""), emoji("77")], [[], ["Copy Emoji Markdown"]]);

const flux = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
flux("READY", { user: { id: "1", username: "test" }, guilds: [{ id: "100", channels: [{ id: "200", type: 0 }] }],
    private_channels: [{ id: "dm", type: 1, recipient_ids: ["2"] }] });
const target = { id: "11", channel_id: "dm", type: 0, content: "x", flags: 0, author: { id: "2", username: "other" } };
flux("MESSAGE_CREATE", target);
const suggested = () => JSON.parse(C.messageClick(JSON.stringify(target), "2", JSON.stringify({ shift: true }))).cmds[0].mention;
check("saved Shift preference changes the double-click draft", suggested(), true);
Replies.settings.store.inverseShiftReply = false;
check("the default suppresses the suggested mention with Shift", suggested(), false);
Replies.settings.store.inverseShiftReply = true;
const send = { messageReference: { messageId: "11" }, allowedMentions: { repliedUser: true } };
Replies.onBeforeMessageSend("dm", {}, send);
check("the outgoing list still filters the draft mention", send.allowedMentions.repliedUser, false);
Replies.settings.store.userList = "2";
Replies.onBeforeMessageSend("dm", {}, send);
check("the list cannot restore an explicit no-ping", send.allowedMentions.repliedUser, false);
flux("GUILD_MEMBER_LIST_UPDATE", { guild_id: "100", member_count: 1234, online_count: 12 });
const menu = () => {
    const children = [];
    Counts.contextMenus.message(children, { message: { channel_id: "200" } });
    return children.map(child => child.props.label);
};
const counts = ["12 online · 1,234 members"];
check("both legacy choices off at startup", [options("MemberCount")[0].default, menu()], [false, []]);
const malformed = planImport(JSON.stringify({ plugins: { MemberCount: { toolTip: "false", memberList: 1 } } }));
check("invalid old choices cannot overwrite the saved booleans", [malformed.options, malformed.unknownOptions.map(o => o.key), menu()],
    [[], ["toolTip", "memberList"], []]);
values.clear();
generation++;
const importPreview = planImport(JSON.stringify({ plugins: { MemberCount: { toolTip: false, memberList: false } } }));
check("both legacy keys are recognized on import", [importPreview.unknownOptions, importPreview.options.map(o => [o.key, o.to])],
    [[], [["toolTip", false], ["memberList", false]]]);
check("a server message shows the counts by default", menu(), counts);
const prefs = Counts.settings.store;
for (const list of [true, false]) for (const tooltip of [true, false]) {
    prefs.memberList = list;
    prefs.toolTip = tooltip;
    check(`old list ${list}, tooltip ${tooltip}`, menu(), list || tooltip ? counts : []);
}
prefs.showInMenu = true;
check("explicit menu choice turns it on", menu(), counts);
prefs.showInMenu = false;
prefs.toolTip = true;
check("old options cannot override the new menu choice", menu(), []);
prefs.showInMenu = true;
C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
check("no counts while switching accounts", menu(), []);
done();

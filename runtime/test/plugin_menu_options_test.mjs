// The menu controls describe what Cinder actually shows and preserve older choices.
// Run: node runtime/test/plugin_menu_options_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

let generation = 0;
const values = new Map([["MemberCount.memberList", "false"], ["MemberCount.toolTip", "false"], ["NoReplyMention.inverseShiftReply", "true"]]), states = new Map();
const slots = new Map();
const C = bootCinder({
    pluginEnabled: () => true,
    now: () => 1000,
    optionState: (name, state) => states.set(name, JSON.parse(state)),
    uiSet: (slot, json) => { if (json) slots.set(slot, json); else slots.delete(slot); },
    // (MemberCount has its menu item where nothing can go above the member list.)
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64", states: { "slot.memberList": "no" } }),
    settingsGen: () => generation,
    settingGet: (name, key) => values.get(name + "." + key),
    settingSet: (name, key, value) => { values.set(name + "." + key, value); generation++; },
});
const [{ default: Counts }, { default: Emoji }, { planImport }, , , { default: Replies }, { renderAll }] = await bundle([
    "plugins/memberCount/index.tsx", "plugins/copyEmojiMarkdown/index.tsx",
    "cinder/vencordImport", "plugins/typingIndicator/index.tsx", "plugins/showTimeoutDuration/index.tsx",
    "plugins/noReplyMention/index.tsx", "cinder/ui", "plugins/copyFileContents/index.tsx", "plugins/dearrow/index.tsx", "plugins/messageClickActions/index.ts",
    "plugins/messageLatency/index.tsx", "plugins/ircColors/index.ts"
]);
C.sync();
const options = name => JSON.parse(C.describe()).find(p => p.name === name).options;
const latency = options("MessageLatency").find(o => o.key === "latency");
const lightness = options("IrcColors").find(o => o.key === "lightness");
const seed = options("IrcColors").find(o => o.key === "seed");
check("a zero lower limit and no upper limit", [latency.min, "max" in latency], [0, false]);
check("both limits reach a number field", [lightness.min, lightness.max], [0, 100]);
check("a string has no numeric limits", ["min" in seed, "max" in seed], [false, false]);
const labels = (plugin, key) => options(plugin).find(o => o.key === key).options.map(o => o.label);
check("stationary typing dots", labels("TypingIndicator", "indicatorMode"), ["Avatars and dots", "Dots", "Avatars"]);
check("timeout wording", labels("ShowTimeoutDuration", "displayStyle"), ["Include the username", "Duration only"]);
check("only menu controls for counts", options("MemberCount").map(o => o.key).filter(k => !states.get("MemberCount").hidden.includes(k)), ["showInMenu", "voiceActivity"]);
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
check("both legacy choices off at startup", [options("MemberCount").find(o => o.key === "showInMenu").default, menu()], [false, []]);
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

// A failed reload keeps the old fields. A successful one can reuse the keys with no rules.
const file = "SwitchingOptions", previous = JSON.stringify([file]);
const flags = { hidden: ["pattern"], disabled: ["random"] };
const clear = { hidden: [], disabled: [] };

// The native page can show a saved replacement while only the built-in has run.
const testName = "SavedRules", stub = JSON.stringify([testName]);
let edits = 0, ruleReads = 0, resetClicks = 0;
const original = C.definePluginSettings({
    method: { type: C.OptionType.STRING, default: "random", onChange() { edits++; } },
    consistent: { type: C.OptionType.STRING, default: "image", disabled() { ruleReads++; return this.store.method !== "fixed"; } },
    resetColor: { type: C.OptionType.COMPONENT, component: () => C.h("button", { onClick() { resetClicks++; } }, "Reset color") },
});
C.definePlugin({ name: testName, authors: [], settings: original });
options(testName);
const byMethod = { hidden: [], disabled: ["consistent"] };
check("initial rules for a built-in", states.get(testName), byMethod);
const previousReads = ruleReads;
C.syncOne(testName);
check("synchronizing without a change leaves rules alone", ruleReads, previousReads);
values.set(testName + ".method", JSON.stringify("fixed"));
generation++;
C.syncOne(testName);
check("a restore recomputes the disabled fields without an edit", [states.get(testName), edits], [clear, 0]);
values.delete(testName + ".method");
generation++;
C.syncOne(testName);
check("a second restore uses the default again", [states.get(testName), edits], [byMethod, 0]);
const slot = "setting:" + testName + ":resetColor";
C.settingsExpanded(testName, true);
renderAll();
const oldButton = slots.get(slot);
check("a built-in component is visible before a replacement", !!oldButton?.includes("Reset color"), true);
function buttonIn(node) {
    return node?.click || node?.c?.map(buttonIn).find(Boolean);
}
const oldClick = buttonIn(JSON.parse(oldButton || "{}"));
check("the reset button has a handler", !!oldClick, true);
C.uiClick(oldClick, 0);
check("the visible button works", resetClicks, 1);
C.optionStubs(stub);
renderAll();
check("a saved replacement clears the old button from its slot", slots.has(slot), false);
C.uiClick(oldClick, 0);
check("a stale Reset click does nothing", resetClicks, 1);
C.settingsExpanded(testName, "");
C.settingsExpanded(testName, true);
renderAll();
check("reopening an unloaded replacement never adds the built-in button", slots.has(slot), false);
check("an unloaded replacement does not inherit the built-in rules", states.get(testName), clear);
const beforeStub = ruleReads;
C.settingChanged(testName, "method");
generation++;
C.syncOne(testName);
options(testName);
check("a remembered page runs no built-in checks or changes", [states.get(testName), edits, ruleReads], [clear, 0, beforeStub]);
C.optionStubs("[]");
renderAll();
check("the open page gets the original component back", !!slots.get(slot)?.includes("Reset color"), true);
C.settingsExpanded(testName, "");
check("the original rules return with the built-in", states.get(testName), byMethod);
C.settingChanged(testName, "method");
check("the built-in sees its next edit once", edits, 1);

let restricted = true;
function stage(before, rules, ok = "1") {
    C.beginUser("", before);
    const settings = C.definePluginSettings({
        pattern: { type: C.OptionType.STRING, default: "sample", ...(rules && { hidden: () => restricted }) },
        random: { type: C.OptionType.BOOLEAN, default: true, ...(rules && { disabled: () => restricted }) },
    });
    C.definePlugin({ name: file, authors: [], settings });
    C.endUser(ok);
    return settings;
}
const oldOptions = stage("", true);
check("a loaded file can disable one control and hide another", states.get(file), flags);
restricted = false;
C.settingChanged(file, "random");
check("the control and the field can return together", states.get(file), clear);
restricted = true;
C.settingChanged(file, "random");
stage(previous, false, "");
check("discarding a reload keeps the old restrictions", states.get(file), flags);
stage(previous, false);
check("a replacement without callbacks clears the old restrictions", states.get(file), clear);
C.refreshHidden(oldOptions);
check("the old fields cannot overwrite the new page", states.get(file), clear);
stage(previous, true);
C.removeUsers(previous);
check("removing the file clears its restrictions", states.get(file), clear);

// The open page belongs to the name. The components and click handlers belong to that version.
const clicked = [];
function loadButton(name, before, key, version, ok = "1") {
    C.beginUser(JSON.stringify({ [name]: version }), before);
    const settings = C.definePluginSettings({
        [key]: { type: C.OptionType.COMPONENT, component: () => C.h("button", {
            onClick() { clicked.push(version); }
        }, "Version " + version) },
    });
    C.definePlugin({ name, version, authors: [], settings });
    C.endUser(ok);
    renderAll();
}
function clickIn(key) {
    return buttonIn(JSON.parse(slots.get(key) || "{}"));
}
C.settingsExpanded(testName, true);
renderAll();
const builtInId = clickIn(slot);
loadButton(testName, "", "resetColor", "2.0.0");
const firstId = clickIn(slot);
check("a replacement takes over the open slot", !!firstId && slots.get(slot).includes("Version 2.0.0"), true);
C.uiClick(builtInId, 0);
check("covering a built-in disconnects its button", resetClicks, 1);
loadButton(testName, stub, "other", "3.0.0", "");
C.uiClick(firstId, 0);
check("a failed reload leaves the visible handler working", clicked, ["2.0.0"]);
loadButton(testName, stub, "resetColor", "3.0.0");
const secondId = clickIn(slot);
check("a live reload updates a component with the same key", !!secondId && slots.get(slot).includes("Version 3.0.0"), true);
C.uiClick(firstId, 0);
if (secondId) C.uiClick(secondId, 0);
check("only the new handler runs", clicked, ["2.0.0", "3.0.0"]);
const otherSlot = "setting:" + testName + ":other";
loadButton(testName, stub, "other", "4.0.0");
const thirdId = clickIn(otherSlot);
check("a new key replaces the old slot on the open page", !slots.has(slot) && !!thirdId, true);
C.removeUsers(stub);
renderAll();
const restoredId = clickIn(slot);
check("removing the replacement restores the open built-in", !slots.has(otherSlot) && !!restoredId && slots.get(slot).includes("Reset color"), true);
if (thirdId) C.uiClick(thirdId, 0);
if (restoredId) C.uiClick(restoredId, 0);
check("only the restored button works", [clicked, resetClicks], [["2.0.0", "3.0.0"], 2]);
C.settingsExpanded(testName, "");
loadButton(testName, "", "other", "5.0.0");
C.removeUsers(stub);
renderAll();
check("a closed page stays closed across both changes", [slots.has(slot), slots.has(otherSlot)], [false, false]);
loadButton(file, "", "other", "1.0.0");
const fileSlot = "setting:" + file + ":other";
C.settingsExpanded(file, true);
renderAll();
check("the stand-alone plugin has a button", !!clickIn(fileSlot), true);
C.removeUsers(previous);
renderAll();
check("removing the file closes its slots", slots.has(fileSlot), false);
C.settingsExpanded(file, true);   // a queued open from before removal
loadButton(file, "", "other", "2.0.0");
check("a new file with the same name does not reopen a removed page", slots.has(fileSlot), false);
C.removeUsers(previous);

// A disabled stand-alone plugin can have an open card before its first run.
C.optionStubs(previous);
C.settingsExpanded(file, true);
renderAll();
check("a saved stand-alone card has no handler before loading", slots.has(fileSlot), false);
loadButton(file, "", "other", "3.0.0");
C.optionStubs("[]");
renderAll();
const enabledId = clickIn(fileSlot);
check("first enable fills the open page without a second expand", !!enabledId && slots.get(fileSlot).includes("Version 3.0.0"), true);
const earlier = clicked.length;
if (enabledId) C.uiClick(enabledId, 0);
check("the component works on first enable", clicked.slice(earlier), ["3.0.0"]);
C.removeUsers(previous);
renderAll();
if (enabledId) C.uiClick(enabledId, 0);
check("removing the newly enabled file discards its handler", [slots.has(fileSlot), clicked.length], [false, earlier + 1]);

// The file can disappear without ever having been enabled.
C.optionStubs(previous);
C.settingsExpanded(file, true);
C.optionStubs("[]");
loadButton(file, "", "other", "4.0.0");
check("a forgotten saved card does not reopen with the next file", slots.has(fileSlot), false);
C.removeUsers(previous);
done();

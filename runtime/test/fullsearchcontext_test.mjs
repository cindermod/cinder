// Node test: FullSearchContext's items in a search result's menu through the real cinder.js and stores: which ones a
// message gets, and Reply and Edit, which open the message in the chat and start once it is there.
// Run: node runtime/test/fullsearchcontext_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { R, bootCinder, bundle, check, done } from "./harness.mjs";

let clock = 1000, clicksOn = true, enabled = new Set(["FullSearchContext"]);
const opened = [], commands = [], toasts = [], copied = [];
const C = bootCinder({
    now: () => clock, pluginEnabled: name => enabled.has(name), messageClicksOn: () => clicksOn,
    messageCommands: json => { if (clicksOn) commands.push(JSON.parse(json)); return clicksOn; },
    navigate: p => { opened.push(p); return true; }, toast: (text, kind) => { toasts.push([text, kind]); return true; }, copy: t => { copied.push(t); return true; },
});
const [{ default: Plugin }] = await bundle(["plugins/fullSearchContext", "plugins/noReplyMention", "cinder/stores"]);
C.sync();

// Me ("1"). g1: c1 can be sent in, ro can't, t1 is a thread under ro (threads can be sent in). dm with "2".
const P = b => String(b.reduce((a, x) => a | (1n << BigInt(x)), 0n));
const gateway = (t, d) => C.flux(t, JSON.stringify({ op: 0, t, d }));
gateway("READY", {
    user: { id: "1", username: "me" }, merged_members: [[{ user_id: "1", roles: [] }]],
    guilds: [{ id: "g1", owner_id: "9", roles: [{ id: "g1", permissions: P([10, 11, 38]) }], channels: [{ id: "10", type: 0 }, { id: "20", type: 0 },
        { id: "30", type: 0, permission_overwrites: [{ id: "g1", type: 0, allow: "0", deny: P([11]) }] }], threads: [{ id: "31", type: 11, parent_id: "30" }] }],
    private_channels: [{ id: "40", type: 1, recipient_ids: ["2"] }],
});
const M = (id, channel_id, author, extra = {}) => ({ id, channel_id, type: 0, content: `text ${id}`, flags: 0, author: { id: author, username: "u" + author }, ...extra });
const found = [
    M("101", "10", "2"), M("102", "10", "1"), M("103", "30", "2"), M("104", "31", "2"), M("105", "40", "2"),
    M("106", "10", "2", { type: 6 }), M("107", "10", "1", { content: "" }), M("108", "10", "1", { message_reference: { type: 1 }, content: "" }), M("109", "20", "1", { type: 19 }), M("110", "10", "777"),
];
C.http("res:GET /guilds/:id/messages/search", "/guilds/9/messages/search", "200", JSON.stringify({ messages: found.map(m => [m]) }));
const items = (message, channel) => JSON.parse(C.navMenu("search-result", message, channel));
const labels = (message, channel) => items(message, channel).map(i => i.label);
const click = (message, channel, label) => C.menuAction("FullSearchContext", "search-result|" + items(message, channel).find(i => i.label === label).id);

check("somebody's message", labels("101", "10"), ["Reply", "Copy Text"]);
check("mine", labels("102", "10"), ["Reply", "Edit Message", "Copy Text"]);
check("in a channel I can't write in", labels("103", "30"), ["Copy Text"]);
check("in a thread of it, where I can", labels("104", "31"), ["Reply", "Copy Text"]);
check("in a DM", labels("105", "40"), ["Reply", "Copy Text"]);
check("a pin notice can't be replied to", labels("106", "10"), ["Copy Text"]);
check("without text: nothing to copy", labels("107", "10"), ["Reply", "Edit Message"]);
check("something I forwarded can't be edited", labels("108", "10"), ["Reply"]);
check("a reply of mine can", labels("109", "20"), ["Reply", "Edit Message", "Copy Text"]);
check("only an id: nothing", labels("999", "10"), []);
clicksOn = false;
check("where Reply and Edit can't run: only the text", labels("102", "10"), ["Copy Text"]);
clicksOn = true;

const wait = (ms, step = 50) => { for (let i = 0; i < ms; i += step) { clock += step; C.tick(); } };
const history = (channel, ...list) => C.http("res:GET /channels/:id/messages", `/channels/${channel}/messages`, "200", JSON.stringify(list));
const reset = () => { opened.length = commands.length = toasts.length = 0; };

check("opening a menu copies nothing", copied, []);
click("101", "10", "Copy Text");
check("Copy Text", [copied, toasts], [["text 101"], [["Copied to clipboard!", 1]]]);

// Another channel is open, and the message has to be loaded.
C.paneChannel("20");
reset();
click("101", "10", "Reply");
check("Reply opens the message", opened, ["/channels/g1/10/101"]);
wait(1000);
check("nothing starts in the channel that is still open", commands, []);
C.paneChannel("10");
wait(1000);
check("nor before the message is there", commands, []);
history("10", found[0], found[1]);
wait(200);
check("then it does, once, with a moment for the view", commands, [{ cmds: [{ cmd: "reply", id: "101", mention: true }], settle: 500, channel: "10", exact: true }]);
wait(10000);
check("and that was it", [commands.length, toasts], [1, []]);

// The same channel, the message is loaded.
reset();
click("102", "10", "Edit Message");
wait(200);
check("Edit in the open channel", [opened, commands[0].cmds], [["/channels/g1/10/102"], [{ cmd: "edit", id: "102", mention: false }]]);

reset();
enabled.add("NoReplyMention"); C.sync();
// (not "2": NoReplyMention looks for the id in its list as text, as in Vencord, and the examples there have a 2)
history("10", found[9]);
click("110", "10", "Reply");
wait(200);
check("NoReplyMention: no ping", commands[0].cmds[0].mention, false);
enabled.delete("NoReplyMention"); C.sync();

reset();
click("109", "20", "Reply");
wait(7000);
check("the channel never opens: said once, nothing started", [commands, toasts], [[], [["Couldn't open the message to reply", 2]]]);

reset();
click("109", "20", "Edit Message");
C.paneChannel("20");
wait(300);
C.paneChannel("40");
wait(7000);
check("I went on to another channel: nothing, and no word", [commands, toasts], [[], []]);

reset();
click("102", "10", "Reply");
gateway("MESSAGE_DELETE", { id: "102", channel_id: "10", guild_id: "g1" });
C.paneChannel("10");
wait(200);
check("deleted meanwhile: said, nothing started", [commands, toasts], [[], [["Couldn't open the message to reply", 2]]]);

reset();
click("101", "10", "Reply"); click("109", "20", "Reply");
C.paneChannel("20"); history("20", found[8]);
wait(300);
check("two in a row: only the last", commands.map(c => c.cmds[0].id), ["109"]);

reset();
click("101", "10", "Reply");
enabled.clear(); C.sync();
C.paneChannel("10");
wait(7000);
check("switched off meanwhile: nothing", [commands, toasts], [[], []]);
check("and no items", labels("101", "10"), []);
check("the ordinary message menu keeps Discord's own", C.messageMenu("FullSearchContext", JSON.stringify(found[0])), null);

const native = fs.readFileSync(path.join(R, "ui/nav_menus.cpp"), "utf8");
check("native: a result's menu asks for them, with the message and its channel", /append_a\(\(void\*\)a1, Ctx\{"search-result", message, channel\}\);/.test(native), true);
const clicks = fs.readFileSync(path.join(R, "ui/click_actions.cpp"), "utf8");
check("native: only a pane that shows the message's channel takes it, not the one that drew last", /have = own \|\| \(have && !json_bool\(r, "exact"\)\);/.test(clicks), true);
check("native: no pane, a pane that is gone and one that waited too long are said", clicks.match(/^ .*tell_not_started\(/gm)?.length, 3);

// Another account signs in while it waits.
reset();
enabled.add("FullSearchContext"); C.sync();
click("109", "20", "Reply");
gateway("READY", { user: { id: "5", username: "other" }, guilds: [] });
C.paneChannel("20");
history("20", found[8]);
wait(7000);
check("another account meanwhile: nothing, and no word", [commands, toasts], [[], []]);
done();

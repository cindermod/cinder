// commands and slot.chatbar on a phone, with the plugins' normal files.
import { startPhone } from "./phone.mjs";
import { makeBox, PATHS } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const round = async p => { for (let i = 0; i < 5; i++) await p.settle(); };
const start = async (plugins = [], options = {}) => {
    const { without, ...more } = options, box = makeBox(), d = makeDiscord({ without }), system = others(options.system);
    for (const id of ["composer.text", "composer.refuse", "commands", "slot.chatbar", "wait", "image.inline"]) delete system[id];
    const p = await startPhone({ plugins, ...more, system, discord: { ...d.files, ...box.files, ...options.files } });
    p.C.flux("READY", JSON.stringify({ d: { user: { id: "10", username: "me" }, session_id: "x", private_channels: [{ id: "1", type: 1, recipient_ids: ["20"] }, { id: "2", type: 1, recipient_ids: ["21"] }] } }));
    p.C.setSelected("1");
    const shown = [];   // what a command shows only the user
    p.C.flux = (flux => (type, text, ...rest) => { const m = JSON.parse(text).d; if (type === "MESSAGE_CREATE") shown.push(m.content); return flux(type, text, ...rest); })(p.C.flux);
    await round(p);
    return { box, d, p, shown };
};
const toasts = d => d.log.filter(l => l[0] === "toast").map(l => l[1]);

{   // ---- in Discord's list, and run from there ----
    const { box, p, shown } = await start(["silentTyping", "previewMessage", "customCommands"], { settings: { SilentTyping: { isEnabled: true } } });
    check("ready", [p.state("commands"), p.state("slot.chatbar"), p.failed], ["yes", "yes", []]);
    const names = () => box.list(p).map(c => c.name);
    ok("after Discord's own", names().slice(0, 2).join() === "shrug,nick" && ["silenttype", "preview", "tags create", "tags list", "tags delete"].every(n => names().includes(n)), names());
    const mine = box.list(p).find(c => c.name === "silenttype");
    check("as Discord's own look", [mine.type, mine.inputType, mine.applicationId, typeof mine.description, mine.options.map(o => [o.name, o.type, o.required])], [1, 0, "-1", "string", [["value", 5, false]]]);
    ok("each has an id of its own, that stays", new Set(box.list(p).map(c => c.id)).size === names().length && box.list(p).every((c, i) => c.id === box.list(p)[i].id));
    const { getBuiltInCommands } = p.discord.r(PATHS.builtIns);
    check("not where only text commands or other menus are asked for", [getBuiltInCommands([1], true, true).length, getBuiltInCommands([3], true, false).length, getBuiltInCommands([1], false, false).length], [1, 1, 2]);

    check("Discord gets nothing to send", box.pick(p, "silenttype", [{ name: "value", type: 5, value: false }]), undefined);
    await round(p);
    check("it ran, with its option", [shown, JSON.parse(p.saved.get("SilentTyping.isEnabled"))], [["Silent typing disabled!"], false]);
    box.pick(p, "preview", [{ name: "message", type: 3, value: 'say "hi" \\ to: me' }]);
    await round(p);
    check("a text arrives as it was typed", shown[1], 'say "hi" \\ to: me');
    box.list(p).find(c => c.name === "preview").execute([{ name: "message", value: "x" }], { channel: { id: "1" }, autocomplete: {} });
    await round(p);
    check("Discord asking for suggestions runs nothing", shown.length, 2);
    check("nothing was sent", box.sent, []);

    p.setPlugin("PreviewMessage", false);
    await round(p);
    ok("switched off: gone", !names().includes("preview") && names().includes("silenttype"));
}
{   // ---- options and subcommands ----
    const { box, p, shown } = await start();
    const got = [];
    const command = { name: "tool", description: "A tool", options: [
        { name: "make", type: 1, description: "Make one", options: [{ name: "name", type: 3, required: true, description: "" }, { name: "count", type: 4, choices: [{ label: "two", name: "2", value: 2 }] }, { name: "who", type: 6 }] },
        { name: "list", type: 1, description: "List them" }], execute: args => { got.push(args); } };
    const { registerCommand, unregisterCommand } = p.shim("@api/Commands");
    registerCommand(command, "Test");
    registerCommand({ name: "with file", description: "", options: [{ name: "image", type: 11, required: true }], execute() { got.push("ran without a file"); } }, "Test");
    registerCommand({ name: "maybe file", description: "", options: [{ name: "url", type: 3 }, { name: "image", type: 11 }], execute: args => { got.push(args); } }, "Test");
    box.list(p);   // the user opens the list
    await round(p);
    const names = box.list(p).map(c => c.name).slice(2);
    check("one for each subcommand; none that needs a file", names, ["tool make", "tool list", "maybe file"]);
    check("choices, and no option for a file", [box.list(p).find(c => c.name === "tool make").options[1].choices, box.list(p).find(c => c.name === "maybe file").options.map(o => o.name)], [[{ name: "two", displayName: "two", value: 2 }], ["url"]]);
    box.pick(p, "tool make", [{ name: "name", type: 3, value: 'a "b" \\c' }, { name: "count", type: 4, value: 2 }, { name: "who", type: 6, value: "123456789012345678" }]);
    box.pick(p, "tool list", []);
    box.pick(p, "maybe file", [{ name: "url", type: 3, value: "x y" }]);
    await round(p);
    check("the arguments", got.map(a => a.map(x => [x.name, x.value ?? x.options?.map(o => [o.name, o.value])])), [[["make", [["name", 'a "b" \\c'], ["count", 2], ["who", "123456789012345678"]]]], [["list", []]], [["url", "x y"]]]);

    const chat = box.open(p, "1");
    chat.type("/tool nonsense"); chat.send();
    await round(p);
    check("a wrong subcommand is explained, not sent", [box.sent.length, shown.length, chat.text()], [0, 1, ""]);
    chat.type("/with file"); chat.send();
    await round(p);
    check("one that needs a file isn't sent either", [box.sent.length, got.length], [0, 3]);
    unregisterCommand("tool");
    chat.type("/tool list"); chat.send();
    await round(p);
    check("no command any more: a message, also before the list has changed", box.sent.map(s => s[1].content), ["/tool list"]);
}
{   // ---- typed by hand ----
    const { box, d, p, shown } = await start(["previewMessage"]);
    const chat = box.open(p, "1");
    box.uploads.set("1", [{ filename: "a.png" }]);
    chat.type("/preview hello there"); chat.send();
    check("not sent at once", box.sent, []);
    await round(p);
    p.discord.fire(60000);
    await round(p);
    check("it runs, isn't sent, and the box is empty", [shown, box.sent, chat.text(), box.drafts.has("1"), box.uploads.get("1").length], [["hello there"], [], "", false, 1]);
    box.uploads.clear();
    for (const text of ["/previews x", "/shrug", "a /preview", "/", "/unknown thing"]) { chat.type(text); chat.send(); }
    check("anything else is a message, at once", box.sent.map(s => s[1].content), ["/previews x", "/shrug", "a /preview", "/", "/unknown thing"]);

    // Cinder can't run it: the text stays, and nobody else sees it.
    const from = p.host.from;
    p.host.from = () => { };
    chat.type("  /preview secret plan"); chat.send(); chat.send();
    await round(p);
    p.discord.fire(5000);
    await round(p);
    check("no answer: still in the box, and it says so", [box.sent.length, chat.text(), toasts(d)], [5, "  /preview secret plan", ["That command didn't run. Your text is still there."]]);
    box.pick(p, "preview", [{ name: "message", value: "x" }]);
    p.discord.fire(5000);
    await round(p);
    check("the same from the list", toasts(d)[1], "/preview didn't run");
    p.host.from = from;
    p.C.runCommand = () => { throw Error("broken"); };
    chat.send();
    await round(p);
    check("an error in Cinder", [box.sent.length, chat.text()], [5, "  /preview secret plan"]);
    ok("nothing of it in the log", !p.log.join().includes("secret plan"));
}
{   // ---- the user goes on while a typed command runs ----
    const { box, p, shown } = await start(["silentTyping"]);
    const chat = box.open(p, "1");
    await round(p);
    const saved = id => box.drafts.get(id) ?? "";
    chat.type("/silenttype"); chat.send();
    chat.type("/silenttype and then this");
    await round(p);
    check("what was typed since stays, also as a draft", [shown.length, box.sent.length, chat.text(), saved("1")], [1, 0, " and then this", " and then this"]);
    chat.type("/silenttype"); chat.send();
    chat.type("something else");
    await round(p);
    check("or all of it, when it is another text", [chat.text(), saved("1")], ["something else", "something else"]);
    chat.type("/silenttype"); chat.send();
    box.drafts.set("2", "in the other chat");
    chat.go("2");
    await round(p);
    check("another chat's box isn't emptied", [shown.length, chat.text(), saved("2"), saved("1")], [3, "in the other chat", "in the other chat", ""]);
    chat.go("1");
    chat.type("/silenttype"); chat.send();
    chat.type("/silenttype unfinished");
    chat.go("2");
    await round(p);
    check("nor what was left unfinished in the first one", [saved("1"), saved("2")], [" unfinished", "in the other chat"]);
}
{   // ---- a Discord whose list is different ----
    const same = { BUILT_IN_COMMANDS: [{ id: "-1", name: "shrug", type: 1, inputType: 1 }], getBuiltInCommands: () => [] };
    const { box, p, shown } = await start(["silentTyping"], { files: { [PATHS.builtIns]: () => same } });
    check("the list isn't touched", [p.state("commands"), p.discord.r(PATHS.builtIns).getBuiltInCommands([1], true, false)], ["missing", []]);
    const chat = box.open(p, "1");
    chat.type("/silenttype"); chat.send();
    await round(p);
    check("typed ones still run and aren't sent", [shown.length, box.sent.length], [1, 0]);
    // Nobody ever says which commands there are: messages go on.
    p.host.from = () => { };
    chat.type("/hello"); chat.send();
    p.discord.fire(1000);
    await round(p);
    check("without Cinder it is a message", box.sent.map(s => s[1].content), ["/hello"]);
}
{   // ---- buttons ----
    const { box, p } = await start(["silentTyping", "previewMessage"], { settings: { SilentTyping: { isEnabled: false, showIcon: true } } });
    const chat = box.open(p, "1");
    const next = async () => { for (let i = 0; i < 3; i++) { p.tick(500); await round(p); } };
    await next();
    const buttons = () => chat.root.all("Pressable").filter(b => b.children[0]?.type === "View");
    ok("one row: Discord's own first, ours after it", chat.root.all("View")[0].props.style.flexDirection === "row" && chat.root.all("View")[0].children[0].type === "Actions" && buttons().length === 1, JSON.stringify(chat.root.tree()));
    check("they are Discord's buttons, with what they are for", [buttons()[0].all?.length, buttons()[0].props.accessibilityLabel, chat.root.all("ActionButton").length], [undefined, "Enable Silent Typing", 2]);
    buttons()[0].props.onPress();
    await next();
    check("a tap", [JSON.parse(p.saved.get("SilentTyping.isEnabled")), buttons()[0].props.accessibilityLabel], [true, "Disable Silent Typing"]);
    chat.type("some text");
    await next();
    ok("a button that comes with the text", buttons().length === 2, buttons().map(b => b.props.accessibilityLabel).join());
    p.setPlugin("SilentTyping", false); p.setPlugin("PreviewMessage", false);
    await next();
    check("switched off", [buttons().length, chat.root.all("ActionButton").length], [0, 1]);

    const { addChatBarButton, ChatBarButton } = p.shim("@api/ChatButtons");
    const did = [];
    for (let i = 0; i < 5; i++) addChatBarButton(`b${i}`, () => p.C.h(ChatBarButton, { tooltip: `Button ${i}`, onClick: () => did.push(i), onContextMenu: () => did.push(`held ${i}`) }, p.C.h("phoenix-icon", { name: "Copy" })));
    await next();
    check("many can be swiped", [chat.root.all("ScrollView").length, buttons().length, chat.root.all("Icon").filter(i => i.props.name === "Copy").length], [1, 5, 5]);
    buttons()[3].props.onPress(); buttons()[4].props.onLongPress();
    await round(p);
    check("a tap, and a long press as the right click", did, [3, "held 4"]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running" && r !== "messages")], [[], []]);
    const other = makeBox();
    p.discord = p.startDiscord({ ...makeDiscord().files, ...other.files });
    const again = other.open(p, "1");
    await round(p);
    check("Discord starts again: there again", again.root.all("Pressable").length, 5);
}
{   // ---- SilentMessageToggle: its button, and the message that is sent ----
    const { box, p } = await start(["silentMessageToggle"]);
    const chat = box.open(p, "1"), next = async () => { for (let i = 0; i < 3; i++) { p.tick(500); await round(p); } };
    await next();
    chat.type("loud"); chat.send();
    chat.root.all("Pressable")[0].props.onPress();
    await next();
    chat.type("quiet"); chat.send();
    await next();
    check("silent after a tap, not before", box.sent.map(([, m, o]) => [m.content, (o.flags ?? 0) & 4096]), [["loud", 0], ["quiet", 4096]]);
    check("nothing went wrong", [p.failed, p.log.filter(l => l.startsWith("error"))], [[], []]);
}
{   // ---- a plugin's own icon, in a Discord that can't draw it (phone_icons_test.mjs has the others) ----
    const { box, p } = await start(["sendTimestamps"], { without: ["npm:svg"] });
    const chat = box.open(p, "1");
    for (let i = 0; i < 3; i++) { p.tick(500); await round(p); }
    check("letters", chat.root.all("Text").map(t => t.children[0]), ["In"]);
}
{   // ---- the first "/" after a start, before Discord has loaded the part that sends ----
    const box = makeBox();
    const { p } = await start(["silentTyping"], { files: { [PATHS.send]: [box.files[PATHS.send], [], "lazy"] } });
    await round(p);
    check("not ready, and listed all the same", [p.state("commands"), box.list(p).map(c => c.name).includes("silenttype")], ["starting", true]);
}
done();

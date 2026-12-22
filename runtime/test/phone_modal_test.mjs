// Plugins' windows as sheets (runtime/host/*/modal.js), from their normal files.
import { startPhone } from "./phone.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const start = async (plugins, options = {}) => {
    const d = makeDiscord(options), copied = [];
    const p = await startPhone({ plugins, discord: { ...d.files, ...options.files }, system: others({ clipboard: { copy(t) { copied.push(t); return true; } } }) });
    const { openModal, closeModal, closeAllModals, hasModalOpen, ModalRoot, ModalHeader, ModalContent, ModalFooter } = p.shim("@utils/modal");
    return { d, p, copied, h: p.C.h, openModal, closeModal, closeAllModals, hasModalOpen, ModalRoot, ModalHeader, ModalContent, ModalFooter };
};
// The next draw of cinder/ui.js, and what goes between the two sides.
const next = async p => { p.tick(300); await p.settle(); };

{   // ---- a window with all its parts ----
    const x = await start([]);
    const { d, p, h, openModal, hasModalOpen } = x;
    const did = [];
    let typed = "", count = 0;
    const key = openModal(props => h(x.ModalRoot, { ...props, size: "medium" },
        h(x.ModalHeader, {}, h("strong", {}, "My title")),
        h(x.ModalContent, {}, "Some text ", h("span", { style: { color: "#ff0000" } }, "in red"),
            h("input", { id: "name", placeholder: "Your name", value: typed, onChange: e => { typed = e.target.value; } }),
            h("img", { src: "https://cdn.discordapp.com/x.png", width: 900, height: 300 }),
            h("p", {}, `typed: ${typed}`)),
        h(x.ModalFooter, {}, h("button", { onClick: () => { count++; } }, `Count ${count}`), h("button", { onClick: props.onClose }, "Close"))),
    { onCloseCallback: () => did.push("closed") });
    await p.settle();
    check("ready, and open as a sheet", [p.state("modal"), d.sheets.map(s => s.key)], ["yes", [`CINDER-MODAL-${key}`]]);
    const root = d.sheets[0].root;
    const texts = () => root.all("Text").map(t => t.children.join(""));
    check("the text", texts(), ["My title", "Some text ", "in red", "typed: ", "Count 0", "Close"]);
    const styles = Object.fromEntries(root.all("Text").map(t => [t.children.join(""), t.props]));
    check("Discord's text style and colour, or the plugin's own", [styles["My title"].variant, styles["Some text "].color, styles["in red"].color, styles["in red"].style], ["body-md/semibold", "text-default", undefined, [{ color: "#ff0000ff" }]]);
    check("the picture is no wider than the screen", root.all("Image").map(i => [i.props.source, i.props.style.maxWidth]), [[{ uri: "https://cdn.discordapp.com/x.png" }, "100%"]]);
    ok("nothing has the width, frame or background of a desktop window", root.all("View").every(v => v.props.style.width !== 600 && !v.props.style.maxHeight && !v.props.style.backgroundColor || v.props.style.backgroundColor?.token), JSON.stringify(root.all("View").map(v => v.props.style)));

    root.all("TextInput")[0].props.onChange("Ada");
    await p.settle();
    await next(p);
    check("typing gets to the plugin, and stays in the field", [typed, root.all("TextInput")[0].props.value, texts()[3]], ["Ada", "Ada", "typed: Ada"]);
    const button = label => root.all("Pressable").find(b => root.text(b.children) === label);
    button("Count 0").props.onPress();
    await p.settle();
    await next(p);
    ok("a tap runs onClick, and the window is drawn again", count === 1 && button("Count 1"), texts());
    button("Close").props.onPress();
    await p.settle();
    check("the plugin closes it", [d.sheets.length, did, hasModalOpen(key)], [0, ["closed"], false]);
    p.discord.fire(5000);
    await p.settle();
    check("it is told once", did, ["closed"]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- small pictures inside a text, once a client draws them ----
    const d = makeDiscord();
    const p = await startPhone({ discord: d.files, system: others({ "image.inline": {} }) });
    const { openModal } = p.shim("@utils/modal"), h = p.C.h;
    openModal(() => h("div", {}, "12 ", h("phoenix-icon", { name: "Copy" }), " ms", h("img", { src: "https://cdn.discordapp.com/x.png", width: 9, height: 3 })));
    await p.settle();
    const { root } = d.sheets[0];
    check("they come as pictures, without marks", [root.text(), root.all("Icon").map(i => i.props.name), root.all("Image").map(i => i.props.source.uri)], ["12 | ms", ["Copy"], ["https://cdn.discordapp.com/x.png"]]);
}
{   // ---- closed by the user, two at once, all at once ----
    const { d, p, h, openModal, closeAllModals, hasModalOpen } = await start([]);
    const closed = [];
    const one = openModal(() => h("div", {}, "one"), { onCloseCallback: () => closed.push("one") });
    const two = openModal(() => h("div", {}, "two"), { onCloseCallback: () => closed.push("two") });
    await p.settle();
    check("the second over the first", d.sheets.map(s => s.root.text()), ["one", "two"]);
    d.swipe();
    await p.settle();
    check("a swipe closes the one on top", [closed, hasModalOpen(one), hasModalOpen(two)], [["two"], true, false]);
    closeAllModals();
    await p.settle();
    check("all", [closed, d.sheets.length], [["two", "one"], 0]);
    openModal(() => h("div", {}, "again"), { modalKey: one });
    await p.settle();
    check("the same key again", d.sheets.map(s => s.root.text()), ["again"]);
}
{   // ---- closed and opened again before the old window's timer runs ----
    const { d, p, h, openModal, closeModal, hasModalOpen } = await start([]);
    const closed = [];
    const show = n => openModal(() => h("div", {}, `number ${n}`), { modalKey: "same", onCloseCallback: () => closed.push(n) });
    show(1);
    await p.settle();
    closeModal("same");
    await p.settle();
    show(2);
    await p.settle();
    check("the second is there", [d.sheets.map(s => s.root.text()), closed], [["number 2"], [1]]);
    p.discord.fire(5000);   // the timer of the first
    await p.settle();
    check("it stays, and counts as open", [d.sheets.map(s => s.root.text()), closed, hasModalOpen("same")], [["number 2"], [1], true]);
    closeModal("same");
    await p.settle();
    check("the plugin can still close it, and is told once", [d.sheets.length, closed, hasModalOpen("same")], [0, [1, 2], false]);
    p.discord.fire(5000);
    await p.settle();
    check("the end", [closed, p.failed], [[1, 2], []]);
}
{   // ---- parts Discord hasn't loaded yet ----
    const S = "design/components/Sheet/native/";
    const { d, p, h, openModal } = await start([], { lazy: [`${S}ActionSheet.native.tsx`, "design/void/Pressables/native/Pressables.tsx", "modules/action_sheet/native/ActionSheetActionCreators.tsx", "design/components/TextInput/native/TextInput.native.tsx"] });
    openModal(() => h("div", {}, h("input", { placeholder: "x" }), h("button", { onClick() { } }, "b")));
    await p.settle();
    check("are loaded by what they depend on", [d.sheets.length, d.sheets[0]?.root.all("TextInput").length, p.failed], [1, 1, []]);
}
{   // ---- a Discord without what it needs; something that can't be drawn ----
    const { d, p, h, openModal, hasModalOpen } = await start([], { without: ["design/components/Sheet/native/ActionSheet.native.tsx"] });
    const closed = [];
    const key = openModal(() => h("div", {}, "x"), { onCloseCallback: () => closed.push(1) });
    await p.settle(); for (let i = 0; i < 70; i++) p.discord.fire(500); await p.settle();
    check("it doesn't stay open for the plugin", [d.sheets.length, closed, hasModalOpen(key)], [0, [1], false]);
    const broken = await start([], { files: { "design/components/TextInput/native/TextInput.native.tsx": () => ({ TextInput() { throw Error("input"); } }) } });
    broken.openModal(() => broken.h("div", {}, "text", broken.h("input", {})));
    await broken.p.settle();
    check("only the broken part is missing", [broken.d.sheets[0].root.text(), broken.p.reports.includes("draw")], ["text", true]);
}
{   // ---- the client starts again while a window is open ----
    const { p, h, openModal, hasModalOpen } = await start([]);
    const key = openModal(() => h("div", {}, "x"));
    await p.settle();
    p.discord = p.startDiscord(makeDiscord().files);
    await p.settle();
    check("the plugin's window is closed", hasModalOpen(key), false);
}
{   // ---- real plugins ----
    const x = await start(["viewRaw", "permissionsViewer", "viewIcons", "serverInfo", "betterRoleContext", "sendTimestamps", "customCommands", "expressionManager"]);
    const { d, p, copied } = x;
    const role = { id: "40", name: "Mods", color: 0xff0000, permissions: "8", position: 1 };
    p.C.storeFeed("READY", { user: { id: "7", username: "me" }, session_id: "s", users: [], private_channels: [], relationships: [], guilds: [{ id: "30", name: "Server", icon: "ic", banner: "ba", owner_id: "7", roles: [{ id: "30", name: "@everyone", permissions: "0", position: 0 }, role],
        channels: [{ id: "20", type: 0, name: "general", permission_overwrites: [{ id: "40", type: 0, allow: "1024", deny: "0" }] }], threads: [], emojis: [], stickers: [], members: [], member_count: 2 }] });
    d.channels = { 20: { id: "20", guild_id: "30", type: 0, name: "general" } };
    const from = async (path, props, label) => {
        for (const s of [...d.sheets]) d.swipe(s.key);
        const menu = await d.show(p, path, props);
        d.press(menu, label);
        await p.settle();
        return d.sheets.at(-1)?.root;
    };
    const channel = "modules/channel/native/ChannelLongPressActionSheet.tsx", guild = "modules/guild_action_sheet/native/components/GuildActionSheet.tsx";
    const props = { channelId: "20", onClose() { } };
    const raw = await from(channel, props, "View Raw");
    ok("ViewRaw: the channel's data", /"name": "general"/.test(raw.text()), raw.text().slice(0, 200));
    const copy = raw.all("Pressable").find(b => /Copy/.test(raw.text(b.children)));
    copy.props.onPress();
    await p.settle();
    ok("ViewRaw: its button copies", copied.length === 1 && copied[0].includes("general"), copied);
    const permissions = await from(channel, props, "View Permissions");
    ok("PermissionsViewer: the role and what it may do", /Mods/.test(permissions.text()) && /View Channel/i.test(permissions.text()), permissions.text().slice(0, 300));
    const info = await from(guild, { guild: { id: "30" } }, "Server Info");
    ok("ServerInfo: the server", /Server/.test(info.text()) && /Server Owner/.test(info.text()), info.text().slice(0, 300));
    const icon = await from(guild, { guild: { id: "30" } }, "View Icon");
    ok("ViewIcons: a picture", icon.all("Image").some(i => /icons\/30\/ic/.test(i.props.source.uri)), JSON.stringify(icon.tree()).slice(0, 300));
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running"), p.log.filter(l => l.startsWith("error"))], [[], [], []]);
}
{   // ---- a window right after a start, before Discord can show a sheet ----
    const CREATORS = "modules/action_sheet/native/ActionSheetActionCreators.tsx";
    const d = makeDiscord({ without: [CREATORS] });
    const p = await startPhone({ discord: d.files, system: others() });
    const { openModal, closeModal } = p.shim("@utils/modal"), closed = [];
    openModal(() => "hello", { onCloseCallback: () => closed.push(1) });
    await p.settle();
    check("it waits, and doesn't count as closed", [closed, p.failed], [[], []]);
    const key = openModal(() => "another", { onCloseCallback: () => closed.push(2) });
    await p.settle();
    closeModal(key);
    await p.settle();
    check("one that is closed meanwhile is over", closed, [2]);
    for (let i = 0; i < 70; i++) p.discord.fire(500);
    await p.settle();
    check("in the end it gives up, and nothing breaks", [closed, p.failed, p.reports.includes("modal")], [[2, 1], [], true]);
}
done();

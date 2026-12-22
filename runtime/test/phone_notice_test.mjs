// The bars at the top of the screen: notices and notifications (runtime/host/*/notice.js, notify.js).
import { startPhone } from "./phone.mjs";
import { makeDiscord } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const TOASTS = "modules/toast/native/AppToastContainer.tsx";
const start = async (options = {}) => {
    const d = makeDiscord(options);
    const p = await startPhone({ discord: { ...d.files, ...options.files } });
    const root = d.mount(p, TOASTS, { appChrome: true });
    const tap = label => root.all("Pressable").find(b => root.text(b.children) === label || b.props.accessibilityLabel === label).props.onPress();
    return { d, p, root, tap, ...p.shim("@api/Notices"), ...p.shim("@api/Notifications") };
};
{   // ---- notices ----
    const { p, root, tap, showNotice } = await start();
    check("ready, with nothing on the screen but Discord's toasts", [p.state("notice"), root.tree().map(n => n.type)], ["yes", ["Toasts"]]);
    const did = [];
    showNotice("First notice", "Reload", () => did.push("reload"));
    showNotice({ message: "Second notice", buttonText: "OK", callback: ({ dismiss }) => { did.push("ok"); dismiss(); } });
    await p.settle();
    check("one at a time, over everything and below the clock", [root.text(), root.all("Overlay").length, root.all("View")[0].props.style[1]], ["First notice|Reload|×".replace("|×", ""), 1, { top: 47 }]);
    tap("Reload");
    await p.settle();
    check("its button runs the plugin's code and it stays, as on desktop", [did, root.text().startsWith("First notice")], [["reload"], true]);
    tap("Dismiss");
    await p.settle();
    check("closed: the next one", root.text(), "Second notice|OK");
    tap("OK");
    await p.settle();
    check("dismissed by the plugin: none left", [did, root.tree().map(n => n.type)], [["reload", "ok"], ["Toasts"]]);
    check("nothing failed", [p.failed, p.reports.filter(r => r !== "running")], [[], []]);
}
{   // ---- notifications ----
    const { d, p, root, tap, showNotification } = await start();
    let clicked = 0;
    showNotification({ title: "Someone", body: "removed you", onClick: () => clicked++ });
    await p.settle();
    check("a bar with title and text", root.text(), "Someone|removed you");
    root.all("Pressable")[0].props.onPress();
    await p.settle();
    check("a tap runs onClick and closes it", [clicked, root.text()], [1, ""]);
    showNotification({ title: "A", body: "b", onClick: () => clicked++ });
    await p.settle();
    tap("Dismiss");
    showNotification({ title: "C", body: "d", onClick: () => clicked++ });
    await p.settle();
    check("the next", root.text(), "C|d");
    p.discord.fire(6000);
    check("goes by itself", [root.text(), clicked], ["", 1]);
    showNotification({ title: "Plain", body: "text" });
    await p.settle();
    check("one that does nothing is a toast", d.log, [["toast", "Plain: text", "default"]]);
    const N = globalThis.__native;
    check("in front", N.appFocused(), true);
    d.appState("background");
    await p.settle();
    check("in the background", N.appFocused(), false);
}
{   // ---- without the place for them, and when drawing fails ----
    const d = makeDiscord({ without: [TOASTS] });
    const p = await startPhone({ discord: { ...d.files, ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })])) } });
    p.discord.fire(60000);
    check("missing", [p.state("notice"), p.state("notify")], ["missing", "missing"]);
    let shown = 0;
    p.shim("@api/Notices").showNotice({ message: "x", onShown: () => shown++ });
    ok("the runtime goes on", shown === 1 && !p.log.some(l => l.startsWith("error")), p.log);

    const b = await start({ files: { "modules/safe_area/useSafeAreaInsets.native.tsx": () => ({ default() { throw Error("insets"); } }) } });
    check("Discord's toasts are drawn whatever happens", [b.root.tree().map(n => n.type), b.p.reports.includes("draw")], [["Toasts"], true]);
}
{   // ---- the client starts again with a notice open ----
    const { p, showNotice } = await start();
    showNotice("a", "b", () => { });
    await p.settle();
    const next = makeDiscord();
    p.discord = p.startDiscord(next.files);
    const root = next.mount(p, TOASTS, {});
    await p.settle();
    showNotice("later", "ok", () => { });
    await p.settle();
    check("the new one shows the next", root.text(), "later|ok");
}
done();

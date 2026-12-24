// Exercise the real boot imports, Flux READY, modal tree and notice queue.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const settings = new Map();
let clock = 1000;
async function session({ modal = true, draws = true, bar = true, toasts = [], platform, vencord = {} } = {}) {
    const slots = new Map(), tries = [], dialogs = [], closed = [], notices = [], notifications = [], links = [], reads = [];
    const C = bootCinder({
        now: () => clock,
        settingGet: (p, k) => settings.get(p + "." + k),
        settingSet: (p, k, v) => { settings.set(p + "." + k, v); return true; },
        modalOpen: key => { tries.push(key); const ok = typeof modal === "function" ? modal() : modal; if (ok) { dialogs.push(key); if (draws) queueMicrotask(() => C.modalDrawn?.(key)); } return ok; },
        modalClose: key => { closed.push(key); C.modalClosed(key); },
        uiSet: (slot, json) => slots.set(slot, json),
        noticeShow: (id, message, button) => { if (bar) notices.push({ id, message, button }); return bar; },
        notify: (title, body, id) => notifications.push({ title, body, id }),
        toast: text => { toasts.push(text); return true; },
        openUrl: url => links.push(url),
        ...(platform && { hostInfo: () => JSON.stringify({ platform }) }),
        ...(platform === "linux" && { vencordApps: () => Object.keys(vencord).join("\n"), readVencordSettings: app => { reads.push(app); return vencord[app]; } }),
    });
    const api = await bundle({ ts: `export * from "@api/Notices"; export { Settings } from "@api/Settings";` }, { imports: BOOT_IMPORTS });
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "123", username: "test" } } }));
    const tree = () => JSON.parse(slots.get("modal:" + dialogs[0]) || "null");
    const page = () => text(JSON.parse(slots.get("import:vencord") || "null"));
    // Time passes in steps of 50 ms.
    const pass = async ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); await new Promise(setImmediate); } };
    return { C, slots, reads, page, api, tries, pass, dialogs, closed, notices, notifications, links, ready, tree };
}
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const text = t => nodes(t).map(x => x.s ?? "").join("");
const click = (s, label) => {
    const button = nodes(s.tree()).find(x => x.click && text(x).trim() === label);
    ok("button: " + label, !!button);
    if (button) s.C.uiClick(button.click, 0);
};
const key = "Cinder.welcomeSeen";
const guide = "https://cinder.inimi.dev/guide";

let s = await session();
check("no prompt before connection", [s.dialogs, s.notices, settings.size], [[], [], 0]);
s.ready();
s.ready();
check("one dialog across reconnects", s.dialogs, ["cinder-welcome"]);
ok("welcome title", text(s.tree()).includes("Welcome to Cinder"));
ok("the risk is said", text(s.tree()).includes("against Discord's Terms of Service and can put your account at risk"));
ok("path to settings", text(s.tree()).includes("User Settings → Cinder Settings → Plugins"));
// A bare "button" element is drawn as plain text: padding, round corners and a background come from @components/Button.
const buttonShape = label => {
    const st = nodes(s.tree()).find(x => x.click && text(x).trim() === label)?.st ?? {};
    ok("looks like a button: " + label, st.p?.every(v => v > 0) && st.radius > 0 && !!st.bg && !!st.color, JSON.stringify(st));
};
buttonShape("Read the guide");
buttonShape("Got it");
check("opening alone does not consume the welcome", settings.size, 0);
click(s, "Got it");
check("dismissed in Discord", [s.closed, settings.get(key), s.links], [["cinder-welcome"], "true", []]);
s = await session();
s.ready();
check("no second welcome on restart", [s.dialogs, s.notices, s.notifications], [[], [], []]);

settings.clear();
s = await session();
s.ready();
click(s, "Read the guide");
check("guide closes the modal and opens only the project guide", [s.closed, s.links, settings.get(key)], [["cinder-welcome"], [guide], "true"]);
settings.clear();
s = await session();
s.ready();
await s.pass(100);
s.C.modalClosed(s.dialogs[0]);
await s.pass(2000);
check("Discord closed it, maybe because it quits: not seen yet", settings.get(key), undefined);
await s.pass(1500);
check("it is still there: a click beside the window, which counts too", settings.get(key), "true");
settings.clear();
s = await session({ draws: false });
s.ready();
await s.pass(2200);
s.C.modalClosed(s.dialogs[0]);
await s.pass(300);
check("Phoenix took it but dropped it after its 2 s: not seen, and opened once more", [settings.get(key), s.dialogs.length, s.notices.length], [undefined, 2, 0]);
s.C.modalDrawn?.(s.dialogs[1]);
s.C.modalClosed(s.dialogs[1]);
await s.pass(15000);
s.ready();
check("... that one was on the screen: closed is seen", [settings.get(key), s.dialogs.length, s.notices.length], ["true", 2, 0]);
settings.clear();
s = await session({ draws: false });
s.ready();
for (let i = 0; i < 2; i++) { await s.pass(2200); s.C.modalClosed("cinder-welcome"); }
await s.pass(15000);
s.ready();
check("dropped twice: the bar in the same session, once", [settings.get(key), s.dialogs.length, s.notices.length], [undefined, 2, 1]);

settings.clear();
s = await session({ modal: false });
s.api.showNotice("Another notice");
s.ready();
s.ready();
await s.pass(12000);
check("queued behind an existing notice", [s.notices.length, settings.size], [1, 0]);
s.C.noticeEvent(s.notices[0].id, "close");
await s.pass(12000);
check("only one fallback notice, and shown isn't seen", [s.notices.length, settings.get(key)], [2, undefined]);
ok("fallback explains the path", s.notices[1]?.message.includes("Cinder Settings → Plugins"));
s.C.noticeEvent(s.notices[1]?.id, "button");
check("fallback opens the guide, and that is seen", [s.links, settings.get(key)], [[guide], "true"]);
settings.clear();
s = await session({ modal: false });
s.ready();
await s.pass(12000);
s.C.noticeEvent(s.notices[0]?.id, "gone");
check("Discord took the bar away: not seen", [s.notices.length, settings.get(key)], [1, undefined]);
s = await session({ modal: false });
s.ready();
await s.pass(12000);
s.C.noticeEvent(s.notices[0]?.id, "close");
s.ready();
await s.pass(12000);
check("so it comes at the next start, and closing it is seen", [s.notices.length, settings.get(key)], [1, "true"]);

settings.clear();
s = await session({ modal: false, bar: false });
s.ready();
await s.pass(12000);
check("system notification when both surfaces are missing", [s.notifications.length, settings.get(key)], [1, undefined]);
ok("notification includes welcome", s.notifications[0]?.body.includes("Welcome to Cinder"));
s.C.notificationClick(s.notifications[0]?.id);
check("a click on it: the guide, and seen", [s.links, settings.get(key)], [[guide], "true"]);

// Notifications set to "never": a toast, which can't be clicked. It was on the screen, so it doesn't come at every start
settings.clear();
const toasts = [];
s = await session({ modal: false, bar: false, toasts });
s.api.Settings.notifications.useNative = "never";
s.ready();
await s.pass(12000);
check("notifications off: a toast, and that is seen", [toasts.length, s.notifications.length, settings.get(key)], [1, 0, "true"]);
s.api.Settings.notifications.useNative = "not-focused";

// ---- Discord takes no window yet when it is connected
settings.clear();
let windows = false;
s = await session({ modal: () => windows });
s.ready();
check("not ready at READY: no bar instead, nothing seen", [s.dialogs, s.notices, s.notifications, settings.size], [[], [], [], 0]);
await s.pass(300);
s.ready();   // a reconnect, or another account
await s.pass(400);
check("no busy waiting", s.tries.length <= 4, true);
windows = true;
await s.pass(300);
check("ready 0.7 s later: the window, once", [s.dialogs, s.notices, settings.size], [["cinder-welcome"], [], 0]);
ok("with its content", text(s.tree()).includes("Welcome to Cinder"));
s.ready();
await s.pass(15000);
check("not again after a reconnect, and no bar later", [s.dialogs.length, s.notices.length, s.notifications.length], [1, 0, 0]);
click(s, "Got it");
s.ready();
await s.pass(15000);
check("closed: seen, and not again", [settings.get(key), s.dialogs.length], ["true", 1]);

settings.clear();
s = await session({ modal: false });
s.ready();
await s.pass(9000);
check("never ready: still waiting after 9 s", s.notices.length, 0);
s.ready();
await s.pass(3000);
check("... then the bar, once", [s.notices.length, s.notifications.length, settings.size], [1, 0, 0]);
const tries = s.tries.length;
s.ready();
await s.pass(15000);
check("... and no more tries", [s.tries.length, s.notices.length], [tries, 1]);

// ---- Linux: its own short text, and Vencord's settings, if they are here
const theirs = JSON.stringify({ plugins: { MadeUp: { enabled: true } } });
settings.clear();
s = await session({ platform: "linux" });
s.ready();
check("Linux without Vencord: where the plugins are, help, the risk", ["User Settings → Cinder Settings → Plugins", "cinder --doctor", "against Discord's Terms of Service and can put your account at risk", "Vencord", "Vesktop"].map(t => text(s.tree()).includes(t)), [true, true, true, false, false]);
click(s, "Got it");
check("... seen", [settings.get(key), s.reads], ["true", []]);

settings.clear();
s = await session({ platform: "linux", vencord: { Vencord: theirs, Vesktop: theirs } });
s.ready();
ok("both are named", text(s.tree()).includes("You also use Vencord and Vesktop."));
check("their settings aren't read unasked", s.reads, []);
click(s, "Got it");
check("... nor when the offer is left", [s.reads, s.page()], [[], ""]);
settings.clear();
s = await session({ platform: "linux", vencord: { Vencord: theirs, Vesktop: theirs } });
s.ready();
click(s, "Look at my Vesktop plugins");
check("a click reads that one, and closes the welcome", [s.reads, s.closed, settings.get(key)], [["Vesktop"], ["cinder-welcome"], "true"]);
check("... and shows them in a dialog, without a notice", [s.dialogs, s.notices.length], [["cinder-welcome", "vencord-import"], 0]);
const preview = () => JSON.parse(s.slots.get("modal:vencord-import") || "null");
ok("... whose they are and its plugins", ["Your Vesktop settings", "MadeUp"].every(t => text(preview()).includes(t)), text(preview()));
check("... and nothing is imported", [...settings.keys()], [key]);
s.C.uiClick(nodes(preview()).findLast(x => x.click && ["Cancel", "Close"].includes(text(x).trim())).click, 0);
check("... Cancel closes it, the page too", [s.closed, s.page()], [["cinder-welcome", "vencord-import"], ""]);
for (const broken of [undefined, "{"]) {
    settings.clear();
    s = await session({ platform: "linux", vencord: { Vencord: broken } });
    s.ready();
    click(s, "Look at my Vencord plugins");
    check("settings that can't be read: said, no page", [s.notices[0]?.message.includes("could not read"), s.page()], [true, ""]);
}
settings.clear();
s = await session({ platform: "linux", vencord: { Vencord: theirs }, modal: false });
s.ready();
await s.pass(12000);
check("without the dialog the notice offers it", [s.notices[0]?.button, s.reads], ["Look at my Vencord plugins", []]);
s.C.noticeEvent(s.notices[0].id, "button");
await new Promise(r => setImmediate(r));
check("... and its button shows them", [s.reads, s.page().includes("MadeUp")], [["Vencord"], true]);
ok("... and a notice says where", s.notices.at(-1).message.includes("User Settings → Cinder Settings, under Backup & Restore"), JSON.stringify(s.notices));
done();

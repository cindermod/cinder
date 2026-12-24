// Exercise the real boot imports, Flux READY, modal tree and notice queue.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const settings = new Map();
async function session({ modal = true, bar = true, platform, vencord = {} } = {}) {
    const slots = new Map(), dialogs = [], closed = [], notices = [], notifications = [], links = [], reads = [];
    const C = bootCinder({
        now: () => 1000,
        settingGet: (p, k) => settings.get(p + "." + k),
        settingSet: (p, k, v) => { settings.set(p + "." + k, v); return true; },
        modalOpen: key => { if (modal) dialogs.push(key); return modal; },
        modalClose: key => { closed.push(key); C.modalClosed(key); },
        uiSet: (slot, json) => slots.set(slot, json),
        noticeShow: (id, message, button) => { if (bar) notices.push({ id, message, button }); return bar; },
        notify: (title, body, id) => notifications.push({ title, body, id }),
        openUrl: url => links.push(url),
        ...(platform && { hostInfo: () => JSON.stringify({ platform }) }),
        ...(platform === "linux" && { vencordApps: () => Object.keys(vencord).join("\n"), readVencordSettings: app => { reads.push(app); return vencord[app]; } }),
    });
    const api = await bundle("@api/Notices", { imports: BOOT_IMPORTS });
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "123", username: "test" } } }));
    const tree = () => JSON.parse(slots.get("modal:" + dialogs[0]) || "null");
    const page = () => text(JSON.parse(slots.get("import:vencord") || "null"));
    return { C, slots, reads, page, api, dialogs, closed, notices, notifications, links, ready, tree };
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
s.C.modalClosed(s.dialogs[0]);
check("backdrop dismissal counts too", settings.get(key), "true");

settings.clear();
s = await session({ modal: false });
s.api.showNotice("Another notice");
s.ready();
s.ready();
check("queued behind an existing notice", [s.notices.length, settings.size], [1, 0]);
s.C.noticeEvent(s.notices[0].id, "close");
check("only one fallback notice", [s.notices.length, settings.get(key)], [2, "true"]);
ok("fallback explains the path", s.notices[1]?.message.includes("Cinder Settings → Plugins"));
s.C.noticeEvent(s.notices[1]?.id, "button");
check("fallback opens the guide", s.links, [guide]);

settings.clear();
s = await session({ modal: false, bar: false });
s.ready();
check("system notification when both surfaces are missing", [s.notifications.length, settings.get(key)], [1, "true"]);
ok("notification includes welcome", s.notifications[0]?.body.includes("Welcome to Cinder"));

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
check("without the dialog the notice offers it", [s.notices[0]?.button, s.reads], ["Look at my Vencord plugins", []]);
s.C.noticeEvent(s.notices[0].id, "button");
await new Promise(r => setImmediate(r));
check("... and its button shows them", [s.reads, s.page().includes("MadeUp")], [["Vencord"], true]);
ok("... and a notice says where", s.notices.at(-1).message.includes("User Settings → Cinder, under Backup & Restore"));
done();

// Exercise the real boot imports, Flux READY, modal tree and notice queue.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const settings = new Map();
async function session({ modal = true, bar = true, ...more } = {}) {
    const slots = new Map(), dialogs = [], closed = [], notices = [], notifications = [], links = [];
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
        ...more,
    });
    const api = await bundle("@api/Notices", { imports: BOOT_IMPORTS });
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "123", username: "test" } } }));
    const tree = () => JSON.parse(slots.get("modal:" + dialogs[0]) || "null");
    return { C, api, dialogs, closed, notices, notifications, links, ready, tree };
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
for (const [platform, where] of [["ios", "User Settings \u2192 Cinder"], ["windows", "User Settings \u2192 Cinder Settings \u2192 Plugins"]]) {
    settings.clear();
    const t = await session({ hostInfo: () => JSON.stringify({ contract: 1, platform, client: "x", arch: "arm64" }) });
    t.ready();
    ok(`${platform}: says where the settings are`, nodes(t.tree()).some(n => n.s === where), text(t.tree()));
}
done();

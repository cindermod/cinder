// Node test: EditUsers where Cinder can't change names yet (Linux): its window doesn't offer a name that would change
// nothing, keeps one that was saved elsewhere, and still saves the pronouns. Run: node runtime/test/editusers_linux_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";
import { linuxStates } from "../tools/check-plugin/linux.mjs";

const before = { username: "Ally", usernameColor: "", pronouns: "", flags: 4 };
const stored = new Map([["EditUsers.users", JSON.stringify({ 2: before })]]), uiSlots = new Map();
let now = 1000;
const C = bootCinder({
    now: () => now, pluginEnabled: () => true,
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    uiSet: (slot, json) => uiSlots.set(slot, json), modalOpen: () => true,
    modalClose: key => { uiSlots.delete("modal:" + key); C.modalClosed(key); }, requestRedraw: () => { },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", states: linuxStates() }),
}, { allowErrors: true });
const [, { renderAll }] = await bundle(["plugins/editUsers/index.tsx", "cinder/ui"]);
C.hostReady();
C.sync();
C.intercept("send:2", JSON.stringify({ op: 2, d: { token: "t", presence: { status: "online", activities: [] } } }));
C.flux("READY", JSON.stringify({ op: 0, t: "READY", d: { session_id: "s", user: { id: "1", username: "me" }, users: [{ id: "2", username: "alice" }], guilds: [] } }));

const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const tick = () => { now += 300; C.tick?.(); renderAll(); };
const tree = () => JSON.parse([...uiSlots].find(([k, v]) => k.startsWith("modal:") && v)[1]);
const item = JSON.parse(C.navMenu("user-context", "2", "")).find(i => i.label === "Edit User");
C.menuAction(item.plugin, "user-context|" + item.id);
tick();
const words = text(tree());
check("no name and no nickname switches", ["Display Name", "Hide server nicknames", "Prefer server nicknames"].filter(w => words.includes(w)), []);
check("... it says why", words.includes("Cinder can't change names on this system yet."), true);
const inputs = nodes(tree()).filter(n => n.t === "input");
check("one field is left, the pronouns", inputs.length, 1);
C.uiInput(inputs[0].id, "they/them"); tick();
C.uiClick(nodes(tree()).filter(n => n.click && text(n).trim() === "Save").at(-1).click, 0); tick();
check("Save keeps the name from elsewhere", JSON.parse(stored.get("EditUsers.users")), { 2: { ...before, pronouns: "they/them" } });
done();

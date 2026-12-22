// Node test: confirmAction (@utils/discord) asks before it runs anything, as Vencord's does, and
// answers no where Cinder can't open a window. Run: node runtime/test/confirmaction_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

const uiSlots = new Map(), toasts = [];
let now = 1000, windows = true;
const C = bootCinder({
    now: () => now, toast: msg => { toasts.push(msg); return true; },
    uiSet: (slot, json) => uiSlots.set(slot, json),
    modalOpen: () => windows, modalClose: key => C.modalClosed(key),
}, { allowErrors: /first/ });   // (the action that fails the first time)
const [{ confirmAction }, { renderAll }, { openModal }, { ConfirmModal }] = await bundle(["@utils/discord", "cinder/ui", "@utils/modal", "@components/ConfirmModal"]);

const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); now += 300; C.tick?.(); renderAll(); };
const tree = () => JSON.parse([...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v).map(([, v]) => v).pop() ?? "null");
const press = async t => { C.uiClick(nodes(tree()).find(x => x.click && text(x).trim() === t).click, 0); await settle(); };

let ran = [], answer;
const ask = async (extra = {}) => {
    ran = []; answer = "waiting";
    confirmAction({ title: "Delete it", subtitle: "Are you sure?", confirmText: "Do it", onConfirm: () => { ran.push("confirm"); }, onCancel: () => { ran.push("cancel"); }, ...extra })
        .then(v => { answer = v; }, e => { answer = `threw ${e.message}`; });
    await settle();
};

await ask();
check("asks first", [ran, answer, text(tree()).includes("Are you sure?")], [[], "waiting", true]);
await press("Do it");
check("yes", [ran, answer, tree()], [["confirm"], true, null]);
await ask();
await press("Cancel");
check("no", [ran, answer, tree()], [["cancel"], false, null]);
await ask();
await press("\u2715");
check("closing it is a no", [ran, answer], [[], false]);
await ask({ onConfirm() { throw new Error("broken"); } });
await press("Do it");
check("an action that fails rejects", answer, "threw broken");

// Clicks that come before the window is drawn again, and while the action runs.
const at = t => nodes(tree()).find(x => x.click && text(x).trim() === t);
const twice = async (a, b) => { const [x, y] = [at(a).click, at(b).click]; C.uiClick(x, 0); C.uiClick(y, 0); await settle(); };
await ask(); await twice("Do it", "Do it");
check("two quick clicks: once", [ran, answer], [["confirm"], true]);
await ask(); await twice("Cancel", "Do it");
check("Cancel and at once yes: a no", [ran, answer, tree()], [["cancel"], false, null]);
await ask(); await twice("Do it", "Cancel");
check("yes and at once Cancel: a yes", [ran, answer], [["confirm"], true]);
let finish;
const slow = { onConfirm: () => new Promise((ok, no) => { finish = { ok: () => { ran.push("done"); ok(); }, no }; }) };
await ask(slow); await press("Do it");
check("while it runs both buttons are off", [at("Do it"), at("Cancel"), answer], [undefined, undefined, "waiting"]);
await press("\u2715");
check("closed while it runs: no answer yet", [answer, tree()], ["waiting", null]);
finish.ok(); await settle();
check("... the answer is what was done", [ran, answer], [["done"], true]);
await ask(slow); await press("Do it"); await press("\u2715"); finish.no(new Error("too late")); await settle();
check("... or that it failed", answer, "threw too late");

// ConfirmModal by itself: after a failure it can be tried again.
let tries = 0;
process.on("unhandledRejection", e => { if (e?.message !== "first") throw e; });   // (ConfirmModal hands the failure on, as Vencord's)
openModal(props => globalThis.__cinder.h(ConfirmModal, { ...props, title: "t", confirmText: "Go", onConfirm: async () => { if (++tries === 1) throw new Error("first"); } }));
await settle(); await press("Go");
check("failed: the window stays and says so", [tries, text(tree()).includes("Something went wrong")], [1, true]);
await press("Go");
check("... and it can be tried again", [tries, tree()], [2, null]);

// A caller that can stop leaves Cancel working while onConfirm runs (PauseInvitesForever).
let log = [], end;
const stoppable = async () => {
    log = [];
    openModal(props => globalThis.__cinder.h(ConfirmModal, { ...props, title: "t", confirmText: "Go", cancelWhileConfirming: true,
        onCancel: () => { log.push("cancel"); }, onConfirm: () => { log.push("go"); return new Promise((ok, no) => { end = { ok, no }; }); } }));
    await settle();
};
await stoppable(); await press("Go");
check("cancelWhileConfirming: only Cancel is left while it runs", [!!at("Go"), !!at("Cancel")], [false, true]);
await twice("Cancel", "Cancel");
check("... it cancels, once, and closes", [log, tree()], [["go", "cancel"], null]);
end.ok(); await settle();
check("... and what ends later changes nothing", [log, tree()], [["go", "cancel"], null]);
await stoppable(); await twice("Go", "Cancel");
check("... also right after the yes", [log, tree()], [["go", "cancel"], null]);
await stoppable(); await twice("Cancel", "Go");
check("... but a yes after Cancel doesn't count", [log, tree()], [["cancel"], null]);
await stoppable(); await twice("Go", "Go");
check("... and two yes are one", log, ["go"]);
end.ok(); await settle();
check("... done: closed", tree(), null);

windows = false;
await ask();
check("without windows nothing runs, and it says so", [ran, answer, toasts.length], [[], false, 1]);
done();

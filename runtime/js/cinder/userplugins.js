// Asks before a file of the user plugins folder runs for the first time, or again after it changed
// (core/user_plugins.h decides, core/js.cpp keeps the answers). One question at a time. Closing it is
// no answer: the plugin stays off, and Cinder asks at the next start or when it is switched on.
import { Button } from "@components/Button";
import { FluxDispatcher, showToast, Toasts } from "@webpack/common";
import { hasModalOpen, ModalRoot, ModalHeader, ModalContent, ModalFooter, openModal } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { setTimeout } from "cinder/timers";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;

let connected = false, showing = false;
const shown = new Set();   // asked in this session: count goes up when the user switches the plugin on again
const idOf = q => `${q.key}|${q.sha256}|${q.problem}|${q.count}`;

function questions() {
    try { return JSON.parse(N.userPluginQuestions?.() || "[]"); } catch { return []; }
}

export const texts = q => q.changed ? {
    title: `${q.name} has changed`,
    intro: `The files of this plugin (${q.file}) are not the ones you allowed. That is normal if you have just updated it. If not, keep it off.`,
} : {
    title: `Run ${q.name}?`,
    intro: `${q.file} is in your plugins folder, but Cinder hasn't run it yet.`,
};
export const POWERS = [
    "read your messages and what you type",
    "write, change and delete things in your name",
    "send what it sees to anybody on the internet",
];
export const TRUST = "Only allow it if you trust the person who made it. Nobody from Cinder has checked it.";

export const DEV = "Plugin development is on: if you allow it, it starts now, and what you change it to runs without another question until you start Discord without CINDER_PLUGIN_DEV.";

// Not questions: why something in the folder doesn't run.
export const PROBLEMS = {
    write: () => "The plugins from your plugins folder are off for now: Cinder can't write user-plugins.json. Check if your disk is full, then restart Discord.",
    read: () => "The plugins from your plugins folder are off for now, because Cinder can't read that folder. Restart Discord to try again.",
    dev: () => "Plugin development is on (CINDER_PLUGIN_DEV). A plugin you have allowed from your plugins folder can change while Discord runs, and Cinder doesn't ask about it again. Start Discord without it when you're done.",
    big: q => `${q.name} is too big for Cinder to check (more than 4,000 files or 64 MB), so it doesn't run.`,
};

function answer(q, yes) {
    const saved = N.userPluginAnswer(q.key, q.sha256, yes);
    if (saved === "changed") showToast(`${q.name} has just changed, so Cinder asks about it again.`);
    else if (saved === "now") showToast(`${q.name} is on.`, Toasts.Type.SUCCESS);
    else if (!saved) showToast(`Your answer about ${q.name} could not be saved, so it stays off. Check if your disk is full.`, Toasts.Type.FAILURE);
    else if (yes) showToast(`${q.name} starts the next time you open Discord.`, Toasts.Type.SUCCESS);
}

function Question({ q, reply }) {
    const t = texts(q);
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, t.title)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", {}, t.intro),
            h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: 12, borderRadius: 8, background: "var(--background-secondary)" } },
                h("span", { style: { fontWeight: 600 } }, "Plugins from outside Cinder can"),
                ...POWERS.map(p => h("span", {}, "• " + p))),
            h("span", {}, TRUST),
            q.dev && h("span", {}, DEV),
            q.number && h("span", { style: { fontSize: 12, color: "var(--text-muted)" } }, `Cinder's log only calls it "${q.number}".`)),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => reply(true) }, "Allow"),
            h(Button, { onClick: () => reply(false), style: { background: "#ffb76b", color: "#16182c" } }, "Keep it off")));
}

function next() {
    if (!connected || showing) return;
    const q = questions().find(x => !shown.has(idOf(x)));
    if (!q) return;
    // The first start's welcome goes first.
    if (hasModalOpen("cinder-welcome")) { setTimeout(next, 1000); return; }
    shown.add(idOf(q));
    if (PROBLEMS[q.problem]) {
        showNotice({ message: PROBLEMS[q.problem](q), color: NoticeColors.WARNING });
        setTimeout(next, 300);
        return;
    }
    showing = true;
    const done = () => { showing = false; setTimeout(next, 300); };
    let replied = false;   // a double click is one answer
    const key = openModal(props => h(Question, { q, reply(yes) {
        if (replied) return;
        replied = true;
        answer(q, yes);
        props.onClose();
    } }), { modalKey: "cinder-user-plugin", onCloseCallback: done });
    if (hasModalOpen(key)) return;

    // macOS and builds without the modal layer: the notice bar, whose Dismiss is no answer.
    showNotice({
        message: `${texts(q).title} Plugins from outside Cinder can read your messages and act in your name.${q.dev ? ` ${DEV}` : ""}`,
        color: NoticeColors.BRAND,
        // Without the bar it is a Windows notification: a click on one is no yes.
        onNotificationClick() { },
        buttonText: "Allow",
        callback: ({ dismiss }) => {
            if (replied) return;
            replied = true;
            dismiss();
            answer(q, true);
        },
    });
    done();
}

C.askUserPlugins = next;
FluxDispatcher.subscribe("CONNECTION_OPEN", () => { connected = true; next(); });

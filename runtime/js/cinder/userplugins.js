// Asks before a file of the user plugins folder runs for the first time, or again after it changed
// (core/user_plugins.h decides, core/js.cpp keeps the answers). One question at a time. Closing it is
// no answer: the plugin stays off and Cinder asks at the next start.
import { FluxDispatcher, showToast, Toasts } from "@webpack/common";
import { hasModalOpen, ModalRoot, ModalHeader, ModalContent, ModalFooter, openModal } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { setTimeout } from "cinder/timers";

const C = globalThis.__cinder;
const { h } = C;
const N = globalThis.__native;

let connected = false, showing = false;
const shown = new Set();   // asked in this session, by key and files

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

function answer(q, yes) {
    const saved = N.userPluginAnswer(q.key, q.sha256, yes);
    if (yes) showToast(saved ? `${q.name} starts the next time you open Discord.` : `Your answer about ${q.name} could not be saved.`, saved ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
}

function Question({ q, onClose }) {
    const t = texts(q);
    const reply = yes => () => { answer(q, yes); onClose(); };
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, t.title)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", {}, t.intro),
            h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: 12, borderRadius: 8, background: "var(--background-secondary)" } },
                h("span", { style: { fontWeight: 600 } }, "Plugins from outside Cinder can"),
                ...POWERS.map(p => h("span", {}, "• " + p))),
            h("span", {}, TRUST)),
        h(ModalFooter, {},
            h("button", { onClick: reply(true) }, "Allow"),
            h("button", { onClick: reply(false), style: { background: "#ffb76b", color: "#16182c" } }, "Keep it off")));
}

function next() {
    if (!connected || showing) return;
    const q = questions().find(x => !shown.has(x.key + x.sha256));
    if (!q) return;
    // The first start's welcome goes first.
    if (hasModalOpen("cinder-welcome")) { setTimeout(next, 1000); return; }
    showing = true;
    shown.add(q.key + q.sha256);
    const done = () => { showing = false; setTimeout(next, 300); };
    const key = openModal(props => h(Question, { q, onClose: props.onClose }), { modalKey: "cinder-user-plugin", onCloseCallback: done });
    if (hasModalOpen(key)) return;

    // macOS and builds without the modal layer: the notice bar, whose Dismiss is no answer.
    showNotice({
        message: `${texts(q).title} Plugins from outside Cinder can read your messages and act in your name.`,
        color: NoticeColors.BRAND,
        // Without the bar it is a Windows notification: a click on one is no yes.
        onNotificationClick() { },
        buttonText: "Allow",
        callback: ({ dismiss }) => { dismiss(); answer(q, true); },
    });
    done();
}

C.askUserPlugins = next;
FluxDispatcher.subscribe("CONNECTION_OPEN", () => { connected = true; next(); });

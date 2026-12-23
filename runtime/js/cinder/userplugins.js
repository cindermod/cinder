// Asks before a file of the user plugins folder runs for the first time, or again after it changed
// (core/user_plugins.h decides, core/js.cpp keeps the answers). One question at a time. Closing it is
// no answer: the plugin stays off, and Cinder asks at the next start or when it is switched on.
import { FluxDispatcher, showToast, Toasts } from "@webpack/common";
import { hasModalOpen, ModalRoot, ModalHeader, ModalContent, ModalFooter, openModal } from "@utils/modal";
import { NoticeColors, showNotice } from "@api/Notices";
import { showNotification } from "@api/Notifications";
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

// Not questions: why something in the folder doesn't run.
export const PROBLEMS = {
    write: () => "The plugins from your plugins folder are off for now: Cinder can't write user-plugins.json. Check if your disk is full, then restart Discord.",
    read: () => "The plugins from your plugins folder are off for now, because Cinder can't read that folder. Restart Discord to try again.",
    big: q => `${q.name} is too big for Cinder to check (more than 4,000 files or 64 MB), so it doesn't run.`,
};

function answer(q, yes) {
    const saved = N.userPluginAnswer(q.key, q.sha256, yes);
    if (!saved) showToast(`Your answer about ${q.name} could not be saved, so it stays off. Check if your disk is full.`, Toasts.Type.FAILURE);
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
            h("span", {}, TRUST)),
        h(ModalFooter, {},
            h("button", { onClick: () => reply(true) }, "Allow"),
            h("button", { onClick: () => reply(false), style: { background: "#ffb76b", color: "#16182c" } }, "Keep it off")));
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
        message: `${texts(q).title} Plugins from outside Cinder can read your messages and act in your name.`,
        color: NoticeColors.BRAND,
        // Without the bar it is a Windows notification. A click on one is easily made without reading it, so it is no
        // yes yet: it brings a second one that says what the next click does.
        notificationButton: "Decide",
        onNotificationClick: () => showNotification({
            title: `Allow ${q.name}?`,
            body: `Click here to allow it. If you don't, it stays off. ${TRUST}`,
            permanent: true,
            onClick: () => {
                if (replied) return;
                replied = true;
                answer(q, true);
            },
        }),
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

// READY can come before Cinder's hooks (core/ready_watch.h). Then there is no CONNECTION_OPEN until the next session,
// but the user is signed in, and what waits for an answer would stay off without a word.
let waiting = false;
function wait() {
    waiting = false;
    if (connected) return;
    if (N.readyMissed?.()) { connected = true; next(); return; }
    waiting = true;
    setTimeout(wait, 2000);
}

C.askUserPlugins = () => {
    if (!connected && !waiting) wait();
    next();
};
FluxDispatcher.subscribe("CONNECTION_OPEN", () => { connected = true; next(); });

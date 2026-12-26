// Asks before a file of the user plugins folder runs for the first time, or again after it changed
// (core/user_plugins.h decides, core/js.cpp keeps the answers). One question at a time. Closing it is
// no answer: the plugin stays off, and Cinder asks at the next start or when it is switched on.
import { FluxDispatcher, showToast, TextInput, Toasts } from "@webpack/common";
import { CodeBlock } from "@components/CodeBlock";
import { Button } from "@components/Button";
import { hasModalOpen, isModalWaiting, ModalRoot, ModalHeader, ModalContent, ModalFooter, openModalWhenReady } from "@utils/modal";
import { NoticeColors, noticesQueue, showNotice } from "@api/Notices";
import { showNotification } from "@api/Notifications";
import { setTimeout } from "cinder/timers";
import { renderAll } from "cinder/ui";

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
    "open links, change your clipboard and keep files of its own",
];
// What it takes the place of. A plugin of Cinder's that protects something no longer does.
export const replacing = q => (q.replaces ?? []).map(r => {
    const what = C.protects?.(r.name);
    return `This replaces Cinder's own ${r.name} (${r.ours}) with ${r.version}.` + (what ? ` It protects ${what}. That protection then comes from this file.` : "");
});
export const TRUST = "Only allow it if you trust the person who made it. Nobody from Cinder has checked it.";

// Not questions: why something in the folder doesn't run.
export const PROBLEMS = {
    big: q => `${q.name} is too big for Cinder to check (more than 4,000 files or 64 MB), so it doesn't run.`,
    start: q => `${q.name} is switched off: Discord crashed while it was starting. You can switch it on again in Cinder's settings.`,
    soon: q => `${q.name} is switched off: Discord crashed soon after it started, so it may be the reason. You can switch it on again in Cinder's settings.`,
};

function answer(q, yes) {
    const saved = N.userPluginAnswer(q.key, q.sha256, yes);
    if (!saved) showToast(`Your answer about ${q.name} could not be saved, so it stays off. Check if your disk is full.`, Toasts.Type.FAILURE);
    else if (yes) showToast(`${q.name} is allowed.`, Toasts.Type.SUCCESS);
}

// Questions come up by themselves, maybe right under a click that was meant for something else: a yes counts
// only after this many ms.
const WAIT = 1500;
function shownLongEnough(then) {
    let yes = false;
    setTimeout(() => { yes = true; then?.(); }, WAIT);
    return () => yes;
}

function Question({ q, ready, reply }) {
    const t = texts(q);
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, t.title)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", {}, t.intro),
            ...replacing(q).map(r => h("span", { style: { fontWeight: 600 } }, r)),
            h("div", { style: { display: "flex", flexDirection: "column", gap: 4, padding: 12, borderRadius: 8, background: "var(--background-secondary)" } },
                h("span", { style: { fontWeight: 600 } }, "Plugins from outside Cinder can"),
                ...POWERS.map(p => h("span", {}, "• " + p))),
            h("span", {}, TRUST)),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => reply(true) }, ready ? "Allow" : "Allow (in a moment)"),
            h(Button, { onClick: () => reply(false), style: { background: "#ffb76b", color: "#16182c" } }, "Keep it off")));
}

function next() {
    if (!connected || showing) return;
    const q = questions().find(x => !shown.has(idOf(x)));
    if (!q) return;
    // The first start's welcome goes first.
    if (hasModalOpen("cinder-welcome") || isModalWaiting("cinder-welcome")) { setTimeout(next, 1000); return; }
    shown.add(idOf(q));
    if (PROBLEMS[q.problem]) {
        showNotice({ message: PROBLEMS[q.problem](q), color: NoticeColors.WARNING });
        setTimeout(next, 300);
        return;
    }
    showing = true;
    const done = () => { showing = false; setTimeout(next, 300); };
    let replied = false;   // a double click is one answer
    let mayAllow = () => false;
    openModalWhenReady(props => h(Question, { q, ready: mayAllow(), reply(yes) {
        if (replied || (yes && !mayAllow())) return;
        replied = true;
        answer(q, yes);
        props.onClose();
    } }), {
        modalKey: "cinder-user-plugin",
        onDrawn() { mayAllow = shownLongEnough(renderAll); },
        onCloseCallback: done,
        onUnavailable() { askWithoutWindow(q); done(); },
    });
}

function askWithoutWindow(q) {
    let replied = false;
    // The second notification below. A click uses a notification up, so one that came too early shows it again.
    const confirm = () => {
        const mayAllow = shownLongEnough();
        showNotification({
            title: `Allow ${q.name}?`,
            body: `Click here to allow it. If you don't, it stays off. ${[...replacing(q), TRUST].join(" ")}`,
            permanent: true,
            onClick() {
                if (replied) return;
                if (!mayAllow()) return confirm();
                replied = true;
                answer(q, true);
            },
        });
    };
    // macOS and builds without the modal layer: the notice bar, whose Dismiss is no answer. Cinder isn't told when the bar
    // is on the screen, so its button is no yes yet either: the click says that the bar is there, and brings a second
    // notice right away, whose time starts then.
    function confirmInBar({ dismiss }) {
        if (replied) return;
        replied = true;
        let mayAllow = () => false, allowed = false;
        showNotice({
            message: `Allow ${q.name}? ${[...replacing(q), TRUST].join(" ")}`,
            color: NoticeColors.BRAND,
            onShown() { mayAllow = shownLongEnough(); },
            // The bar turned out to be one Cinder can't use: it is a notification now, and a click on that is no yes yet.
            notificationButton: "Decide",
            onNotificationClick() { if (!allowed) { replied = false; confirm(); } },
            buttonText: "Allow",
            callback: ({ dismiss }) => {
                if (allowed || !mayAllow()) return;
                allowed = true;
                dismiss();
                answer(q, true);
            },
        });
        noticesQueue.unshift(noticesQueue.pop());   // before the other questions
        dismiss();
    }
    showNotice({
        message: `${texts(q).title} Plugins from outside Cinder can read your messages and act in your name.`,
        color: NoticeColors.BRAND,
        // Without the bar it is a Windows notification. A click on one is easily made without reading it, so it is no
        // yes yet: it brings a second one that says what the next click does.
        notificationButton: "Decide",
        onNotificationClick: confirm,
        buttonText: "Decide",
        callback: confirmInBar,
    });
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

// The switch for live reload on a plugin's page (development mode).
export const LIVE = "Every change in this folder runs without asking. Only do this with a plugin that you write yourself: whatever " +
    "a program or another person puts into the folder runs too, and can read your messages and act as you.";
// key: its name as it is. name: as it is shown.
C.askLive = (key, name) => {
    let replied = false;
    const on = close => {
        if (replied) return;
        replied = true;
        if (!N.userPluginLive(key, true)) showToast("Live reload couldn't be switched on.", Toasts.Type.FAILURE);
        close?.();
    };
    openModalWhenReady(props => h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, `Working on ${name}?`)),
        h(ModalContent, { style: { gap: 12 } }, h("span", {}, LIVE), h("span", {}, "It switches itself off after 14 days without a change.")),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => on(props.onClose) }, "Run every change"),
            h(Button, { onClick: () => props.onClose(), style: { background: "#ffb76b", color: "#16182c" } }, "Keep asking"))), {
        modalKey: "cinder-user-plugin-live",
        onUnavailable: () => showNotice({ message: `Working on ${name}? ${LIVE}`, color: NoticeColors.WARNING, buttonText: "Run every change", callback: ({ dismiss }) => on(dismiss) }),
    });
};

// "Remove" on a plugin's page. others: the plugins in the same file.
export const removing = (name, others) => [
    `Its files move out of your plugins folder, into the folder userplugins-removed beside it. Cinder never deletes them.`,
    ...others.length ? [`This also removes ${others.join(", ")}, from the same files.`] : [],
    "Its settings stay, in case you put it back.",
];
C.askRemove = (key, name, others) => {
    const lines = removing(name, JSON.parse(others || "[]"));
    let replied = false;
    const remove = close => {
        if (replied) return;
        replied = true;
        if (N.userPluginRemove(key)) showToast(`${name} is removed.`, Toasts.Type.SUCCESS);
        else showToast(`The files of ${name} couldn't be moved. Close the programs that have them open, then try again.`, Toasts.Type.FAILURE);
        close?.();
    };
    openModalWhenReady(props => h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, `Remove ${name}?`)),
        h(ModalContent, { style: { gap: 12 } }, ...lines.map(l => h("span", {}, l))),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => remove(props.onClose) }, "Remove"),
            h(Button, { onClick: () => props.onClose() }, "Keep it"))), {
        modalKey: "cinder-user-plugin-remove",
        onUnavailable: () => showNotice({ message: `Remove ${name}? ${lines.join(" ")}`, color: NoticeColors.WARNING, buttonText: "Remove", callback: ({ dismiss }) => remove(dismiss) }),
    });
};

// The C++ of one of the user's plugins, before it is built (core/native_plugins.h). The yes is for exactly the files with this hash.
export const NATIVE = "This plugin has C++ code. It can do anything on your PC, not only in Discord, and Cinder can't stop it.";
C.askNative = (key, name, hash, list) => {
    const files = JSON.parse(list || "[]"), shown = files.slice(0, 12).map(([file, size]) => `${file} (${size.toLocaleString("en-US")} bytes)`);
    if (files.length > 12) shown.push(`and ${files.length - 12} more files`);
    let replied = false;
    const build = close => {
        if (replied) return;
        replied = true;
        if (!N.userPluginNative(key, hash)) showToast(`The files of ${name} have changed. Look at them and try again.`, Toasts.Type.FAILURE);
        close?.();
    };
    openModalWhenReady(props => h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, `Build the C++ code of ${name}?`)),
        h(ModalContent, { style: { gap: 12 } },
            h("span", { style: { fontWeight: 600 } }, NATIVE),
            h("span", {}, "Only build it if you wrote it or trust who did. Cinder asks again after every change."),
            ...shown.map(l => h("span", { style: { fontSize: 14 } }, l))),
        h(ModalFooter, {},
            h(Button, { variant: "secondary", onClick: () => build(props.onClose) }, "Build it"),
            h(Button, { onClick: () => props.onClose(), style: { background: "#ffb76b", color: "#16182c" } }, "Don't build it"))), {
        modalKey: "cinder-user-plugin-native",
        onUnavailable: () => showNotice({ message: `${name}: ${NATIVE}`, color: NoticeColors.WARNING, buttonText: "Build it", callback: ({ dismiss }) => build(dismiss) }),
    });
};

// "Add from a Link" (key ""), and "Check for an Update" of a plugin that came from one. The core downloads and keeps the
// file; here is the window: the address, then everything that is in it, and only then the plugins folder.
export const IP = "Cinder downloads this from the address you typed. That server sees your IP address.";
let link = null;   // { key, name, url, state: "address" | "loading" | "files", problem, files, open: Map<path, { text, more, from }> }
function download() {
    const url = link.url.trim();
    link.problem = url || link.key ? N.userPluginFetch(url, link.key) : "Type an address first.";
    link.state = link.problem ? "address" : "loading";
    renderAll();
}
C.linkDone = said => {
    if (link?.state !== "loading") return;
    const { problem, files, name, same } = JSON.parse(said);
    Object.assign(link, { problem, files, same, file: name, state: problem ? "address" : "files" });
    renderAll();
};
function showLines(path, from) {
    const { text, more } = JSON.parse(N.userPluginText(path, from) || "{}");
    link.open.set(path, { text: text ?? "", more: !!more, from });
    renderAll();
}
function LinkedFile({ f }) {
    const open = link.open.get(f.path);
    const lines = f.lines === 1 ? "1 line" : `${f.lines} lines`;
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { style: { display: "flex", gap: 8, alignItems: "center" } },
            h(Button, { size: "small", variant: "secondary", onClick: () => { if (open) { link.open.delete(f.path); renderAll(); } else showLines(f.path, 0); } }, open ? "Hide" : "Show"),
            h("span", {}, `${f.shown} (${lines})`)),
        open && h(CodeBlock, { content: open.text }),
        open && (open.from > 0 || open.more) && h("div", { style: { display: "flex", gap: 8 } },
            open.from > 0 && h(Button, { size: "small", variant: "secondary", onClick: () => showLines(f.path, open.from - 200) }, "Lines before"),
            open.more && h(Button, { size: "small", variant: "secondary", onClick: () => showLines(f.path, open.from + 200) }, "More lines")));
}
function LinkWindow({ close }) {
    if (!link) return null;
    const { key, name, state, problem, files, same, file } = link;
    const title = key ? `Update ${name}?` : state === "files" ? `Add ${file}?` : "Add a plugin from a link";
    const cancel = h(Button, { variant: "secondary", onClick: close }, state === "files" && same ? "Close" : "Cancel");
    const body = state === "loading" ? [h("span", {}, "Downloading...")] :
        state === "files" ? (same ? [h("span", {}, `${name} is up to date.`)] : [
            h("span", {}, "This is everything in it that can run. Nothing of it has run yet, and Cinder asks you again before it does."),
            ...files.map(f => h(LinkedFile, { f })),
        ]) : [
            !key && h("span", {}, "The address of a .tsx, .ts, .jsx, .js or .zip file. It has to start with https://."),
            !key && h(TextInput, { id: "cinder-plugin-link", value: link.url, placeholder: "https://example.com/myPlugin.tsx", onChange: v => { link.url = v; } }),
            problem && h("span", { style: { color: "var(--text-danger, #f23f43)" } }, problem),
            h("span", {}, IP),
        ];
    return h(ModalRoot, {},
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, title)),
        h(ModalContent, { style: { gap: 12 } }, ...body),
        h(ModalFooter, {},
            state === "address" && h(Button, { onClick: download }, key ? "Try again" : "Download"),
            state === "files" && !same && h(Button, { onClick() { if (link?.state === "files") { link.state = "done"; N.userPluginTake(); } close(); } }, "Put it into my plugins folder"),
            cancel));
}
C.askLink = (key, name) => {
    if (link) return;
    link = { key, name, url: "", state: "address", problem: "", files: [], open: new Map() };
    openModalWhenReady(props => h(LinkWindow, { close: () => props.onClose() }), {
        modalKey: "cinder-plugin-link",
        onCloseCallback() { link = null; N.userPluginFetch("", ""); },
        onUnavailable() { link = null; showToast("This Discord can't show the window for it. Download the file, then use Add Plugin.", Toasts.Type.FAILURE); },
    });
    if (key && link) download();
};

C.askUserPlugins = () => {
    if (!connected && !waiting) wait();
    next();
};
FluxDispatcher.subscribe("CONNECTION_OPEN", () => { connected = true; next(); });

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/modal.tsx (and openModal / closeModal from @webpack/common).
//
// Phoenix has its own modal layer (backdrop, centring, closing on a backdrop click); Cinder opens
// its modals there (runtime/ui/modal.cpp). A modal's content is an element tree like any other
// plugin element (cinder/ui.js): it is rendered into slot "modal:<key>" and drawn by Phoenix.
//
//   const key = openModal(props => (
//       <ModalRoot {...props} size={ModalSize.SMALL}>
//           <ModalHeader><span>Title</span><ModalCloseButton onClick={props.onClose} /></ModalHeader>
//           <ModalContent>Body</ModalContent>
//           <ModalFooter><Button onClick={props.onClose}>OK</Button></ModalFooter>
//       </ModalRoot>
//   ));
//   closeModal(key);
//
// Differences from Vencord: no enter/exit animation (transitionState is always ENTERED), Escape
// closes a modal only while one of its text fields has focus (a click on the backdrop always
// does), openMediaModal is not available, and a bare <button> gets no look of its own: use Button
// from @components/Button.

import { addSlotRenderer, removeSlotRenderer, renderAll } from "cinder/ui";
import { setTimeout } from "cinder/timers";

const C = globalThis.__cinder;
const N = globalThis.__native;

export const ModalSize = { SMALL: "small", MEDIUM: "medium", LARGE: "large", DYNAMIC: "dynamic" };
export const ModalTransitionState = { ENTERING: 0, ENTERED: 1, EXITING: 2, EXITED: 3, HIDDEN: 4 };
// Discord's newer Modal takes sm/md/lg/xl.
const WIDTH = { small: 440, medium: 600, large: 800, sm: 440, md: 600, lg: 800, xl: 960 };

// key -> { state, renderer, onCloseCallback, onDrawn, onDropped, runs, owner, next }. state: "opening" (Phoenix took it), "open"
// (it was built into a frame) or "closing" (Cinder asked for that). One that is gone isn't in here. Phoenix says so up to 250 ms
// late, and takes another one of the same key only then: that one waits as next: { owner, open(), cancel() }.
const open = new Map();
let nextKey = 1;

function call(owner, fn) {
    try { if (typeof fn === "function") C.runAs(owner, fn); } catch (e) { C.report?.("modal", e); }
}

function cleanup(key) {
    const m = open.get(key);
    if (!m) return;
    open.delete(key);
    removeSlotRenderer("modal:" + key, m.renderer);
    // Phoenix dropped it before it was built into a frame (openModalWhenReady tries again), or it was closed.
    const dropped = m.onDropped && m.state === "opening";
    call(m.owner, dropped ? m.onDropped : m.onCloseCallback);
    if (m.next && (dropped || m.state === "closing") && !open.has(key)) call(m.next.owner, m.next.open);
}

// From the native side: Phoenix closed the modal (closeModal, or a click on the backdrop).
C.modalClosed = key => cleanup(String(key));
// ... and it was built into a frame for the first time. That can be seconds after Phoenix took it (ui/modal.cpp waits for the workspace).
C.modalDrawn = key => {
    const m = open.get(String(key));
    if (m?.state !== "opening") return;
    m.state = "open";
    call(m.owner, m.onDrawn);
};

// A plugin was taken away, or its file changed: its windows have nothing to show any more, and none of its code runs again.
C.removed?.add(name => {
    for (const [key, m] of [...open]) {
        if (m.next?.owner === name) m.next = undefined;
        if (m.owner !== name) continue;
        m.onCloseCallback = m.onDropped = undefined;
        closeModal(key);
    }
});

const noWindows = () => console.warn("[Cinder] openModal: modals are not available on this Phoenix build yet");

// Whether Phoenix took the modal.
function tryOpen(key, render, options, owner) {
    const props = { transitionState: ModalTransitionState.ENTERED, onClose: () => closeModal(key) };
    const renderer = () => render(props);
    // The modal renders (and its onCloseCallback runs) under the owner that opened it.
    open.set(key, { state: "opening", renderer, onCloseCallback: options?.onCloseCallback, onDrawn: options?.onDrawn, onDropped: options?.onDropped, runs: options?.runs, owner });
    addSlotRenderer("modal:" + key, renderer);
    renderAll();   // the tree is ready before Phoenix first draws the modal
    if (N.modalOpen?.(key)) return true;
    open.delete(key);
    removeSlotRenderer("modal:" + key, renderer);
    return false;
}

/**
 * Opens a modal. render(props) returns its content; props.onClose closes it.
 * options: { modalKey, onCloseRequest, onCloseCallback }. Returns the modal's key.
 * While one with this modalKey is open nothing happens; while it is closing, this one comes after it.
 */
export function openModal(render, options = {}) {
    const key = String(options?.modalKey ?? `m${nextKey++}`);
    const owner = C.currentOwner(), old = open.get(key);
    const now = () => { if (!tryOpen(key, render, options, owner)) noWindows(); };
    if (!old) now();
    else if (old.state === "closing") old.next ??= { owner, open: now, cancel: options?.onCloseCallback };
    return key;
}

// Discord can be connected (CONNECTION_OPEN) before it has drawn anything, and it takes no modal until then. So what
// opens by itself at the start waits for that: a try every TRY_MS, TRIES more times. Builds without modals never take one.
const TRY_MS = 250, TRIES = 40;
const waiting = new Map();   // key -> whether that wait still counts (its plugin runs)
// Quitting Discord closes every window too, and Cinder can still hear of that. So one that wasn't closed with its own
// button counts as seen only when Discord is still there this much later.
const QUIT_MS = 3000;
let gaveUp = false;          // waited in vain once: the next ones get one try

/**
 * Cinder's: openModal for one that opens by itself at the start. options, besides openModal's: onOpen() when Phoenix took
 * it; onDrawn() when it is built into a frame; onUnavailable() when it didn't in time (say it another way); stillWanted(), asked
 * before each try: false ends the wait.
 * onSeen(): the user closed it. What is remembered or sent then belongs here, not in onCloseCallback (see QUIT_MS).
 * Phoenix can drop one that it took: it waits up to 2 s for the workspace (ui/modal.cpp). Then it is opened once more,
 * and if that one is dropped too, onUnavailable() runs. onCloseCallback doesn't run for a dropped one.
 * One that waits or is open under the same modalKey isn't opened twice. A plugin's wait ends when the plugin is switched off.
 */
export function openModalWhenReady(render, options = {}) {
    const key = String(options.modalKey ?? `m${nextKey++}`);
    const old = open.get(key);
    if (old && (old.state === "closing" ? old.next : old.runs?.() !== false) || waiting.get(key)?.()) return key;
    const owner = C.currentOwner();
    // The plugin's start that this belongs to. 0 inside start(): the plugin gets its number right after it. Taken then, not
    // at the next try: by that time the plugin can be switched off and on again.
    let start = C.startOf(owner);
    if (!start) queueMicrotask(() => { start = C.startOf(owner); });
    const runs = () => !!start && C.startOf(owner) === start;
    let left = gaveUp ? 0 : TRIES, drawn = false, button = false, again = true;
    const content = props => render({ ...props, onClose() { button = true; props.onClose(); } });   // (its own button)
    const taken = {
        ...options,
        runs,
        onDrawn() { drawn = true; options.onDrawn?.(); },
        onCloseCallback() {
            if (options.onSeen) {
                if (button) C.runAs(owner, options.onSeen);
                else if (drawn) setTimeout(() => { if (runs()) C.runAs(owner, options.onSeen); }, QUIT_MS);
            }
            options.onCloseCallback?.();
        },
        onDropped() {
            if (!runs()) return;
            console.info(`[Cinder] Discord dropped a window before it was built into a frame, ${again ? "opened once more" : "said another way"}`);
            if (again) { again = false; attempt(); }
            else if (!options.stillWanted || options.stillWanted()) options.onUnavailable?.();
        },
    };
    const attempt = () => {
        waiting.delete(key);
        if (options.stillWanted && !C.runAs(owner, options.stillWanted)) return;
        if (open.has(key)) return;
        if (tryOpen(key, content, taken, owner)) {
            if (left < TRIES && !gaveUp) console.info(`[Cinder] a window had to wait for Discord, opened at try ${TRIES - left + 1}`);
            if (options.onOpen) C.runAs(owner, options.onOpen);
        } else if (left > 0) {
            left--;
            waiting.set(key, runs);
            setTimeout(() => {
                if (waiting.get(key) !== runs) return;   // (another took its place: the plugin was switched off and on)
                if (runs()) attempt(); else waiting.delete(key);
            }, TRY_MS);
        } else {
            gaveUp = true;
            noWindows();
            if (options.onUnavailable) C.runAs(owner, options.onUnavailable);
        }
    };
    // One is closing: this one comes after it. Or one of an earlier start of the plugin is still there: if Phoenix drops it.
    if (old) old.next = { owner, open: () => { if (runs()) attempt(); }, cancel: options.onCloseCallback };
    else attempt();
    return key;
}

export async function openModalLazy(factory, options) {
    const owner = C.currentOwner();   // the await below (native here) drops it
    const render = await factory();
    return C.runAs(owner, openModal, undefined, render, options);
}

export function closeModal(key) {
    const m = open.get(String(key));
    if (!m) return;
    const next = m.next;
    m.state = "closing";
    m.next = undefined;
    N.modalClose?.(String(key));
    if (next) call(next.owner, next.cancel);
}

export function closeAllModals() {
    for (const key of [...open.keys()]) closeModal(key);
}

export function hasModalOpen(key) {
    const m = open.get(String(key));
    return !!m && (m.state !== "closing" || !!m.next);
}
// (Cinder's) Whether it waits in openModalWhenReady.
export function isModalWaiting(key) { return waiting.has(String(key)); }

export function openMediaModal() {
    console.warn("[Cinder] openMediaModal is not available on Phoenix");
}

// What Cinder's own windows have (ui/native_page.cpp).
const WINDOW_BG = "var(--background-surface-high, #313338)";

// Components. Discord's look: a rounded panel with header, scrolling content and a footer.
export function ModalRoot({ children, size = ModalSize.SMALL, style }) {
    const width = WIDTH[size];
    return C.h("div", {
        style: {
            display: "flex", flexDirection: "column", background: WINDOW_BG,
            // In a low window the header and footer stay, and ModalContent gets less room and scrolls, also inside a box
            // of its own (cinder/ui.js giveWay). Where that isn't enough, or there is none, the whole window scrolls.
            maxHeight: "100vh", overflowY: "auto",
            color: "var(--text-normal, #dbdee1)", borderRadius: 8, ...(width ? { width } : {}), ...style,
        },
    }, children);
}

export function ModalHeader({ children, separator = true, style }) {
    return C.h("div", {
        style: { display: "flex", flexDirection: "row", padding: 16, gap: 8, alignItems: "center", ...style },
    }, children);
}

export function ModalContent({ children, style }) {
    // Scrolls past 520 px, and earlier when Discord's window is too low for that (ModalRoot).
    return C.h("div", { style: { display: "flex", flexDirection: "column", padding: "0 16px 16px 16px", gap: 8, maxHeight: 520, overflowY: "auto", ...style } }, children);
}

export function ModalFooter({ children, style }) {
    return C.h("div", {
        style: {
            display: "flex", flexDirection: "row", padding: 16, gap: 8, background: WINDOW_BG,
            borderRadius: 8, justifyContent: "flex-end", alignItems: "center", ...style,
        },
    }, children);
}

export function ModalCloseButton({ onClick, style }) {
    return C.h("span", { onClick, style: { color: "var(--interactive-normal)", fontSize: 18, ...style } }, "✕");
}

export const Modals = { ModalRoot, ModalHeader, ModalContent, ModalFooter, ModalCloseButton };
export const ModalAPI = { openModal, openModalLazy, closeModal, closeAllModals };

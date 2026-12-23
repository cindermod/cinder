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

const C = globalThis.__cinder;
const N = globalThis.__native;

export const ModalSize = { SMALL: "small", MEDIUM: "medium", LARGE: "large", DYNAMIC: "dynamic" };
export const ModalTransitionState = { ENTERING: 0, ENTERED: 1, EXITING: 2, EXITED: 3, HIDDEN: 4 };
// Discord's newer Modal takes sm/md/lg/xl.
const WIDTH = { small: 440, medium: 600, large: 800, sm: 440, md: 600, lg: 800, xl: 960 };

const open = new Map();   // key -> { renderer, onCloseCallback, owner }
let nextKey = 1;

function cleanup(key) {
    const m = open.get(key);
    if (!m) return;
    open.delete(key);
    removeSlotRenderer("modal:" + key, m.renderer);
    try { if (typeof m.onCloseCallback === "function") C.runAs(m.owner, m.onCloseCallback); } catch (e) { C.report?.("modal", e); }
}

// From the native side: Phoenix closed the modal (closeModal, or a click on the backdrop).
C.modalClosed = key => cleanup(String(key));

/**
 * Opens a modal. render(props) returns its content; props.onClose closes it.
 * options: { modalKey, onCloseRequest, onCloseCallback }. Returns the modal's key.
 */
export function openModal(render, options = {}) {
    const key = String(options?.modalKey ?? `m${nextKey++}`);
    if (open.has(key)) return key;
    const props = { transitionState: ModalTransitionState.ENTERED, onClose: () => closeModal(key) };
    const renderer = () => render(props);
    // The modal renders (and its onCloseCallback runs) under the owner that opened it.
    open.set(key, { renderer, onCloseCallback: options?.onCloseCallback, owner: C.currentOwner() });
    addSlotRenderer("modal:" + key, renderer);
    renderAll();   // the tree is ready before Phoenix first draws the modal
    if (!N.modalOpen?.(key)) {
        open.delete(key);
        removeSlotRenderer("modal:" + key, renderer);
        console.warn("[Cinder] openModal: modals are not available on this Phoenix build yet");
    }
    return key;
}

export async function openModalLazy(factory, options) {
    const owner = C.currentOwner();   // the await below (native here) drops it
    const render = await factory();
    return C.runAs(owner, openModal, undefined, render, options);
}

export function closeModal(key) {
    if (open.has(String(key))) N.modalClose?.(String(key));
}

export function closeAllModals() {
    for (const key of [...open.keys()]) closeModal(key);
}

export function hasModalOpen(key) { return open.has(String(key)); }

export function openMediaModal() {
    console.warn("[Cinder] openMediaModal is not available on Phoenix");
}

// Components. Discord's look: a rounded panel with header, scrolling content and a footer.
export function ModalRoot({ children, size = ModalSize.SMALL, style }) {
    const width = WIDTH[size];
    return C.h("div", {
        style: {
            display: "flex", flexDirection: "column", background: "var(--background-primary)",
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
    // Scrolls past 520 px, as Discord's modal content does (Cinder cannot read the window's height yet).
    return C.h("div", { style: { display: "flex", flexDirection: "column", padding: "0 16px 16px 16px", gap: 8, maxHeight: 520, overflowY: "auto", ...style } }, children);
}

export function ModalFooter({ children, style }) {
    return C.h("div", {
        style: {
            display: "flex", flexDirection: "row", padding: 16, gap: 8, background: "var(--background-secondary)",
            borderRadius: 8, justifyContent: "flex-end", alignItems: "center", ...style,
        },
    }, children);
}

export function ModalCloseButton({ onClick, style }) {
    return C.h("span", { onClick, style: { color: "var(--interactive-normal)", fontSize: 18, ...style } }, "✕");
}

export const Modals = { ModalRoot, ModalHeader, ModalContent, ModalFooter, ModalCloseButton };
export const ModalAPI = { openModal, openModalLazy, closeModal, closeAllModals };

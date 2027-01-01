// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// Elements of Discord's web client that plugins take from @webpack/common, drawn as Cinder's own, and Alerts, its small
// question window.
import { Link } from "@components/Link";
import { Modal, useStatusFillColor } from "@webpack/common";
import { closeModal, hasModalOpen, openModal } from "@utils/modal";
import { setTimeout } from "cinder/timers";

const C = globalThis.__cinder;
const h = C.h;

// ---- elements --------------------------------------------------------------------------------------
// Something that can be clicked, a button to a screen reader. There is no keyboard focus here, so what a plugin says
// about that counts for nothing.
export function Clickable({ tag = "div", innerRef, focusProps, ignoreKeyPress, onKeyDown, onKeyPress, children, ...rest }) {
    return h(tag, { role: "button", ...rest }, children);
}

// A box that scrolls up and down when its style says how high it may get. Without that it is as high as what is in it:
// what is around it scrolls then. Nothing scrolls sideways here.
function Scroller({ orientation, fade, paddingFix, onScroll, innerRef, style, children, ...rest }) {
    const limited = style?.height !== undefined || style?.maxHeight !== undefined;
    return h("div", { ...rest, style: { display: "flex", flexDirection: orientation === "horizontal" ? "row" : "column", ...style, overflow: undefined, overflowX: undefined, overflowY: limited && orientation !== "horizontal" ? "auto" : undefined } }, children);
}
export const ScrollerThin = props => Scroller(props), ScrollerAuto = props => Scroller(props), ScrollerNone = props => Scroller(props);

// A round picture, with the dot for online, idle and so on. size: "SIZE_16" to "SIZE_152", or a number.
export function Avatar({ src, size = "SIZE_40", status, statusColor, isMobile, isTyping, typingIndicatorRef, imageClassName, style, "aria-label": label, ...rest }) {
    const px = Number(String(size).replace(/^SIZE_(\d+).*$/, "$1")) || 40, dot = Math.max(6, Math.round(px * 0.3)), edge = Math.max(1, Math.round(px / 16));
    const colour = statusColor ?? (status && status !== "unknown" ? useStatusFillColor(status) : undefined);
    const picture = h("img", { src: src ?? "", alt: "", style: { width: px, height: px, borderRadius: px / 2 } });
    return h("div", { ...rest, "aria-label": label, style: { position: "relative", width: px, height: px, flexShrink: 0, ...style } }, picture, colour
        ? h("div", { style: { position: "absolute", right: -edge, bottom: -edge, padding: edge, borderRadius: dot, background: "var(--background-base-lower, #2b2d31)" } },
            h("div", { style: { width: dot, height: dot, borderRadius: dot / 2, background: colour } }))
        : null);
}

// A link. Discord's asks before it opens a site that you don't know; this one doesn't.
export const MaskedLink = ({ href, title, trusted, messageId, channelId, children, ...rest }) => Link({ href, ...rest, children: children ?? title ?? href });

// ---- Alerts ----------------------------------------------------------------------------------------
// Alerts.show({ title, body, confirmText, cancelText, onConfirm, onCancel, ... }): one window at a time, the next one when
// this one is closed. Without cancelText there is only one button, as in Discord. When a plugin is switched off its questions
// go, the open one too: that is a closed window for whoever waits for an answer.
const waiting = [];
let current = null;
const KINDS = [[/red|danger|critical/i, "critical-primary"], [/green|positive/i, "positive"]];
const variantOf = color => KINDS.find(([re]) => re.test(String(color ?? "")))?.[1] ?? "primary";

function next() {
    if (current || !waiting.length) return;
    const alert = current = waiting.shift(), { options, owner } = alert;
    const run = fn => { if (typeof fn === "function") C.runAs(owner, fn); };
    // The first click counts. What the button is for comes before onCloseCallback, as in Discord: plugins take the first
    // of the two for the answer.
    const button = (props, fn) => () => { if (alert.answered) return; alert.answered = true; try { run(fn); } finally { props.onClose(); } };
    const done = () => {
        if (current !== alert) return;
        current = null;
        setTimeout(next, 0);
        run(options.onCloseCallback);
    };
    C.runAs(owner, () => {
        alert.key = openModal(props => h(Modal, {
            ...props, size: "sm", title: options.title ?? "",
            actions: [
                ...options.cancelText ? [{ text: options.cancelText, variant: "secondary", onClick: button(props, options.onCancel) }] : [],
                ...options.secondaryConfirmText ? [{ text: options.secondaryConfirmText, variant: "secondary", onClick: button(props, options.onConfirmSecondary) }] : [],
                { text: options.confirmText ?? "Okay", variant: variantOf(options.confirmVariant ?? options.confirmColor), onClick: button(props, options.onConfirm) },
            ],
        }, options.body ?? null), { onCloseCallback: done });
    });
    // Nobody can answer where there are no windows (macOS for now): nothing of it happens.
    if (current === alert && !hasModalOpen(alert.key)) { alert.answered = true; done(); }
}
const takeOf = name => { const all = waiting.filter(a => a.owner === name); for (const a of all) waiting.splice(waiting.indexOf(a), 1); return all; };
C.dropAlerts = name => {   // (js/cinder.js calls it too: its start failed)
    if (current?.owner === name) { current.answered = true; closeModal(current.key); }
    for (const { options } of takeOf(name)) try { if (typeof options.onCloseCallback === "function") C.runAs(name, options.onCloseCallback); } catch (e) { C.report("a question was taken back", e); }
    takeOf(name);   // (what these functions asked once more)
};
C.pluginHooks.add({ stop(p) { C.dropAlerts(p.name); } });
const gone = new Set();   // plugins that were taken away
C.removed.add((name, replacing) => { if (!replacing) gone.add(name); C.dropAlerts(name); });
// Code of a plugin that is off can still run, for example when an answer comes late. It asks nothing any more.
const isOff = owner => C.isOff(owner) || gone.has(owner) && C.startOf(owner) < 0;
export const Alerts = {
    show(options) { const owner = C.currentOwner(); if (!isOff(owner)) { waiting.push({ options: options ?? {}, owner }); next(); } },
    // Yes or no. Closing the window is a no.
    confirm: options => new Promise(resolve => {
        let yes = false;
        Alerts.show({ cancelText: "Cancel", ...options,
            onConfirm() { yes = true; resolve(true); options?.onConfirm?.(); },
            onCloseCallback() { if (!yes) resolve(false); options?.onCloseCallback?.(); } });
    }),
    close() { if (current) closeModal(current.key); },
};

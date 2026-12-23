/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/webpack/common/components.ts. Discord's components as @webpack/common exports them, drawn as
// Cinder elements (cinder/ui).
import { IconUtils } from "cinder/webpackUtils";
import { noComponent, notHere } from "cinder/missing";

const C = globalThis.__cinder;
const { h } = C;

export const Clickable = ({ tag = "div", innerRef, onClick, children, ...rest }) => h(tag, { ...rest, onClick }, children);
// ErrorBoundary's: a component made once it is needed can be asked for its real one.
Clickable.$$vencordGetWrappedComponent = () => Clickable;
export const MaskedLink = ({ href, title, onClick, children, style }) =>
    h("a", { title, style: { color: "var(--text-link)", ...style }, onClick: e => onClick ? onClick(e) : href && C.openUrl(href) }, children ?? title ?? href);

const STATUS = { online: "#23a55a", idle: "#f0b232", dnd: "#f23f43", streaming: "#593695", offline: "#80848e", invisible: "#80848e" };
export function Avatar({ src, size = "SIZE_32", status, statusColor, style, onClick }) {
    const px = typeof size === "number" ? size : +/\d+/.exec(size)?.[0] || 32, dot = Math.max(6, Math.round(px * 0.3));
    const img = h("img", { src, width: px, height: px, style: { width: px, height: px, borderRadius: px / 2 } });
    if (!status) return h("div", { onClick, style }, img);
    return h("div", { onClick, style: { position: "relative", ...style } }, img,
        h("div", { style: { position: "absolute", right: 0, bottom: 0, width: dot, height: dot, borderRadius: dot / 2, background: statusColor ?? STATUS[status] ?? STATUS.offline } }));
}
// Up to `max` users' pictures, then how many more there are.
export function UserSummaryItem({ users = [], count, max = 10, size = 24, renderUser, renderMoreUsers, showUserPopout, guildId, onClick }) {
    const known = users.filter(Boolean), total = Math.max(count ?? 0, known.length), shown = known.slice(0, max);
    const more = total - shown.length;
    return h("div", { onClick, style: { display: "flex", flexDirection: "row", alignItems: "center", gap: 2 } },
        shown.map(u => renderUser?.(u, false, size) ?? h("img", { src: IconUtils.getUserAvatarURL(u, false, size), title: u.username, style: { width: size, height: size, borderRadius: size / 2 } })),
        more > 0 ? renderMoreUsers?.(`+${more}`, more) ?? h("span", { style: { fontSize: 12, color: "var(--text-muted)" } }, `+${more}`) : null);
}

// A click on the child (its props come from `children`) opens renderPopout over what is around, in a layer of
// no size as Tooltip's; a second one, or closePopout, closes it. align and autoInvert do nothing here.
export function Popout({ children, renderPopout, position = "bottom", shouldShow, spacing = 8, onRequestOpen, onRequestClose }) {
    const [open, setOpen] = C.useState(false);
    const shown = shouldShow ?? open;
    const show = on => { if (on) onRequestOpen?.(); else onRequestClose?.(); setOpen(on); };
    const child = children({
        "aria-expanded": shown, onClick: () => show(!shown), onKeyDown() { }, onMouseDown() { },
    }, { isShown: shown, position });
    if (!shown) return child;
    const layer = h("div", { style: { display: "flex", height: 0, zIndex: 1000 } },
        h("div", { style: { marginTop: spacing } }, renderPopout({ closePopout: () => show(false), isPositioned: true, position: "bottom", nudge: 0, setPopoutRef() { }, updatePosition() { } })));
    return h("div", { style: { display: "flex", flexDirection: "column" } }, child, layer);
}
Popout.Animation = { NONE: "1", TRANSLATE: "2", SCALE: "3", FADE: "4" };
export const Dialog = ({ children, style }) => h("div", { style: { background: "var(--background-floating, #111214)", borderRadius: 8, padding: 12, ...style } }, children);

// A colour as "#rrggbb" in a text field, with what it looks like and the suggested ones.
const hex = color => typeof color === "number" ? `#${color.toString(16).padStart(6, "0")}` : "";
export function ColorPicker({ color, onChange, label, suggestedColors = [] }) {
    const [text, setText] = C.useState(hex(color));
    const swatch = (c, onClick) => h("div", { onClick, style: { width: 24, height: 24, borderRadius: 4, background: c } });
    const pick = value => {
        setText(value);
        const m = /^#?([0-9a-f]{6})$/i.exec(value.trim());
        if (m) onChange?.(parseInt(m[1], 16)); else if (!value.trim()) onChange?.(null);
    };
    return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } }, label ? h("span", {}, label) : null,
        h("div", { style: { display: "flex", flexDirection: "row", gap: 8, alignItems: "center" } }, swatch(hex(color) || "#99aab5"),
            h("input", { type: "text", value: text, placeholder: "#rrggbb", onChange: e => pick(e.currentTarget.value) })),
        suggestedColors.length ? h("div", { style: { display: "flex", flexDirection: "row", gap: 4 } }, suggestedColors.map(c => swatch(c, () => pick(c)))) : null);
}

// A value between minValue and maxValue with a button to each side, as Phoenix has no slider to drag here: a click
// goes to the next marker, or a twentieth of the way.
export function Slider({ initialValue = 0, minValue = 0, maxValue = 100, markers, stickToMarkers, onValueChange, asValueChanges, onValueRender = v => String(Math.round(v * 100) / 100), disabled }) {
    const [value, setValue] = C.useState(initialValue);
    const steps = stickToMarkers && markers?.length ? [...markers].sort((a, b) => a - b) : undefined;
    const go = up => {
        const next = steps ? (up ? steps.find(m => m > value) : steps.findLast(m => m < value)) ?? value
            : Math.min(maxValue, Math.max(minValue, value + (maxValue - minValue) / (up ? 20 : -20)));
        if (next === value) return;
        setValue(next);
        asValueChanges?.(next);
        onValueChange?.(next);
    };
    const button = (text, up) => h("button", { onClick: disabled ? undefined : () => go(up) }, text);
    return h("div", { style: { display: "flex", flexDirection: "row", gap: 8, alignItems: "center" } }, button("−", false), h("span", {}, onValueRender(value)), button("+", true));
}
// A colour of Discord's design as a plugin would read it. Phoenix keeps them to itself: the one of plain icons.
export function useToken() {
    notHere("useToken", "every colour is the one of plain icons");
    return { hex: () => PLAIN, css: () => PLAIN };
}
const PLAIN = "#b5bac1";

const Scroller = ({ children, style, onClick }) => h("div", { onClick, style: { display: "flex", flexDirection: "column", overflowY: "auto", ...style } }, children);
export const ScrollerNone = Scroller, ScrollerThin = Scroller, ScrollerAuto = Scroller;
export const FocusLock = ({ children }) => children ?? null;   // (Phoenix has no focus that could leave)
FocusLock.$$vencordGetWrappedComponent = () => FocusLock;
export const RoleMemberPopout = noComponent("RoleMemberPopout");
// Says so in the window a plugin opens for it.
export const OAuth2AuthorizeModal = () => h("div", { style: { padding: 16, borderRadius: 8, background: "var(--background-primary)" } }, "Cinder can't show Discord's window to authorize an app yet.");
export const Animations = { Transition: noComponent("Animations.Transition"), animated: new Proxy({}, { get: (_, tag) => typeof tag === "string" ? tag : undefined }) };
export const createRoot = () => { const render = noComponent("createRoot"); return { render, unmount() { } }; };

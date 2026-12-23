/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/settings, the parts that plugins use in their own settings and windows. Vencord's
// tabs are Cinder's page here (Settings, Cinder), which a plugin can't open.
import { Card } from "@components/Card";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Switch } from "@components/Switch";
import { TextButton } from "@components/Button";
import { Heart } from "@components/Icons";
import { noFunction } from "cinder/missing";
import { SettingsTab, wrapTab } from "@components/settings/tabs";

export * from "@components/settings/tabs";
export { Switch };
const C = globalThis.__cinder;
const { h } = C;
const row = (style, ...children) => h("div", { style: { display: "flex", flexDirection: "row", gap: 8, alignItems: "center", ...style } }, ...children);

export const AddonBadge = ({ text, color }) => h("span", { style: { background: color, color: "#ffffff", borderRadius: 4, padding: "0 6px", fontSize: 12 } }, text);
export function AddonCard({ disabled, isNew, name, infoButton, footer, author, enabled, setEnabled, description, onMouseEnter, onMouseLeave }) {
    return h(Card, { onMouseEnter, onMouseLeave, defaultPadding: true, style: { display: "flex", flexDirection: "column", gap: 6 } },
        row({ justifyContent: "space-between", width: "100%" }, row({}, h("span", { style: { fontWeight: 700 } }, name), isNew ? h(AddonBadge, { text: "NEW", color: "#ed4245" }) : null),
            row({}, infoButton, h(Switch, { checked: enabled, onChange: setEnabled, disabled }))),
        author ? h(Paragraph, {}, author) : null, h(Paragraph, {}, description), footer);
}
export const QuickAction = ({ Icon, action, text, disabled, style }) => h("button", { onClick: disabled ? undefined : action, style }, h(Icon, { width: 16, height: 16 }), text);
export const QuickActionCard = ({ children }) => h(Card, { defaultPadding: true }, row({}, children));
export function SpecialCard({ title, subtitle, description, cardImage, backgroundColor = "#9c85ef", buttonTitle, buttonOnClick, children }) {
    return h(Card, { defaultPadding: true, style: { background: backgroundColor, color: "#000000", display: "flex", flexDirection: "column", gap: 6 } },
        cardImage ? h("img", { src: cardImage, style: { width: 64, height: 64 } }) : null, h(Heading, { style: { color: "#000000" } }, title),
        subtitle ? h("div", {}, subtitle) : null, h("div", {}, description), children, buttonTitle ? h("div", { onClick: buttonOnClick, style: { fontWeight: 700 } }, buttonTitle) : null);
}
// Vencord's own donations.
export const DonateButton = props => h(TextButton, { ...props, onClick: () => C.openUrl("https://github.com/sponsors/Vendicated") }, h(Heart, {}), "Donate");

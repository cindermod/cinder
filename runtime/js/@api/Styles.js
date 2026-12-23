/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Styles.ts. Phoenix has no CSS: a plugin's style sheets are known by name, and never on.
import { notHere } from "cinder/missing";

export { classNameFactory, classNameToSelector, createAndAppendStyle } from "@utils/css";
// The places in the page where Vencord puts them: there is no page.
export const vencordRootNode = null, coreStyleRootNode = null, managedStyleRootNode = null, userStyleRootNode = null;
export const styleMap = new Map();
const none = () => { notHere("CSS", "use inline styles"); return false; };
export const requireStyle = name => { none(); return { name, source: "", classNames: {}, dom: null }; };
export const enableStyle = none, disableStyle = none, toggleStyle = none, isStyleEnabled = none;
export const setStyleClassNames = () => void none(), compileStyle = () => void none();

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/Styles.ts. There is no web page here that a style sheet could change, so a plugin's own are left out
// (cinder/styleSheet.js) and none is ever on. Asking for one is no error: most plugins only look plainer without it.
export { classNameFactory } from "@utils/css";
export const isStyleEnabled = () => false;
export const enableStyle = () => false;
export const disableStyle = () => false;
export const toggleStyle = () => false;
export const setStyleClassNames = () => { };
/** Where Vencord keeps the <style> elements of plugins: for createAndAppendStyle(). */
export const managedStyleRootNode = Object.freeze({ append() { }, appendChild: node => node });

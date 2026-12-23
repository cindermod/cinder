/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/settings/tabs. Vencord's tabs are Cinder's page here (Settings, Cinder), which only
// you can open; a plugin's own tab opens in a window, as there.
import ErrorBoundary from "@components/ErrorBoundary";
import { Modal } from "@webpack/common";
import { openModal } from "@utils/modal";
import { noComponent, noFunction } from "cinder/missing";
const { h } = globalThis.__cinder;

const PAGE = "see Cinder's page in Discord's settings";
const tab = name => Object.assign(noComponent(name, PAGE), { cinderPage: name });
export const VencordTab = tab("VencordTab"), PluginsTab = tab("PluginsTab"), ThemesTab = tab("ThemesTab"), UpdaterTab = tab("UpdaterTab");
export const BackupAndRestoreTab = tab("BackupAndRestoreTab"), CloudTab = tab("CloudTab"), PatchHelperTab = tab("PatchHelperTab");
export const openPluginModal = noFunction("openPluginModal", undefined, PAGE), openContributorModal = noFunction("openContributorModal");

export const SettingsTab = ({ children }) => h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } }, children);
export const wrapTab = (component, name) => ErrorBoundary.wrap(component, { message: `the ${name} tab` });
export function openSettingsTabModal(Tab) {
    if (Tab.cinderPage) return void Tab();   // (says where it is)
    const name = Tab.displayName?.replace("SettingsTab", "") || "Settings", Wrapped = wrapTab(Tab, name);
    openModal(props => h(Modal, { ...props, size: "lg", title: name }, h(Wrapped, {})));
}

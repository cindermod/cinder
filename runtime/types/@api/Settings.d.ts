/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { DefinedSettings, SettingsChecks, SettingsDefinition } from "@utils/types";

/**
 * Makes the settings of your plugin. Cinder draws the page for them, and `settings.store` has the values.
 * @example
 * const settings = definePluginSettings({
 *     greeting: { type: OptionType.STRING, description: "What to say", default: "Hello" },
 * });
 * export default definePlugin({ ..., settings, start() { console.log(settings.store.greeting); } });
 * @param checks functions that need the values of other settings, for example when one is grey
 */
export function definePluginSettings<Value extends string | number | boolean, Def extends SettingsDefinition<Value>>(settings: Def, checks?: SettingsChecks<Def>): DefinedSettings<Def>;

/** The settings of Cinder and of every plugin. */
export interface Settings {
    /** The values of a plugin, by its name. `enabled` says whether it is on. */
    plugins: Record<string, { enabled: boolean; [setting: string]: any }>;
    notifications: {
        /** In milliseconds. */
        timeout: number;
        position: "top-right" | "bottom-right";
        useNative: "always" | "never" | "not-focused";
        logLimit: number;
    };
    uiElements: {
        chatBarButtons: Record<string, { enabled?: boolean }>;
        messagePopoverButtons: Record<string, { enabled?: boolean }>;
        headerBarButtons: Record<string, { enabled?: boolean }>;
    };
    [name: string]: any;
}
/** The settings of Cinder and of every plugin. For your own use `settings.store`. */
export const Settings: Settings;
/** `Settings` inside a component. */
export function useSettings(paths?: string[]): Settings;
/** Only in Cinder. Shows or hides a button that plugins have added. */
export function setUiElement(kind: "chatBarButtons" | "messagePopoverButtons" | "headerBarButtons", id: string, enabled: boolean): void;
/** Only in Cinder. What is saved for a setting, or `undefined` if nobody has changed it. */
export function savedValue(plugin: string, setting: string): any;
/**
 * Takes the settings over from an older name of your plugin.
 * @example migratePluginSettings("NewName", "OldName");
 */
export function migratePluginSettings(name: string, ...oldNames: string[]): void;
/** Takes the value over from an older key of a setting. */
export function migratePluginSetting(plugin: string, oldSetting: string, newSetting: string): void;

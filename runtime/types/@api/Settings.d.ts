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
/**
 * Only what is saved, without the defaults. A plugin that has nothing saved isn't in it. What you change in it is saved, but not the `enabled` of a plugin.
 * Ask for a plugin by its name: `plugins` can't be listed, so `Object.keys` and `{ ...PlainSettings.plugins }` give nothing.
 */
export const PlainSettings: Settings;
/**
 * Tells you when the setting of a plugin changes, also on its page. A path is `plugins.<Plugin>.<setting>`.
 * Cinder's own settings and the switch of a plugin tell nobody.
 * @example SettingsStore.addChangeListener("plugins.MyPlugin.color", color => update(color));
 */
export const SettingsStore: {
    readonly store: Settings;
    readonly plain: Settings;
    addChangeListener(path: string, callback: (value: any) => void): void;
    removeChangeListener(path: string, callback: (value: any) => void): void;
    /** For every setting of a plugin: `plugins.<Plugin>`. */
    addPrefixChangeListener(prefix: string, callback: (value: any, path: string) => void): void;
    removePrefixChangeListener(prefix: string, callback: (value: any, path: string) => void): void;
    addGlobalChangeListener(callback: (settings: Settings, path: string) => void): void;
    removeGlobalChangeListener(callback: (settings: Settings, path: string) => void): void;
    /** Calls everybody that was added with `addGlobalChangeListener`. What you changed in `plain` is saved already. */
    markAsChanged(): void;
};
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

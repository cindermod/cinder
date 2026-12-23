import type { DefinedSettings, Plugin } from "@utils/types";

/** The plugins by their names, as definePlugin got them. */
export const plugins: Record<string, Plugin & Record<string, any>>;
export function isPluginEnabled(name: string): boolean;
/** Whether a setting of definePluginSettings is hidden now. */
export function isSettingHidden(settings: DefinedSettings<any, any, any>, setting: any): boolean;
/** Whether it can't be changed now. */
export function isSettingDisabled(settings: DefinedSettings<any, any, any>, setting: any): boolean;
export function hasAnyVisibleSettings(plugin: { settings?: DefinedSettings<any, any, any> }): boolean;
/** @deprecated Does nothing here: the user switches plugins. */
export function startPlugin(plugin: Plugin): false;
/** @deprecated Does nothing here: the user switches plugins. */
export function stopPlugin(plugin: Plugin): false;

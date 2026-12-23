import type { DefinedSettings, SettingsChecks, SettingsDefinition } from "@utils/types";

/**
 * A plugin's settings: give them to definePlugin as `settings`, read them as `settings.store.<key>`.
 *
 *     const settings = definePluginSettings({
 *         greeting: { type: OptionType.STRING, description: "What it says", default: "Hello" }
 *     });
 */
export function definePluginSettings<Def extends SettingsDefinition, Checks extends SettingsChecks<Def>, Private extends object = {}>(def: Def, checks?: Checks): DefinedSettings<Def, Checks, Private>;

export const Settings: {
    /** Any plugin's settings by its name: `Settings.plugins.Mine.enabled`. */
    plugins: Record<string, Record<string, any>>;
    readonly notifications: { timeout: number; position: "top-right" | "bottom-right"; useNative: "always" | "never" | "not-focused"; logLimit: number };
    /** Changed with setUiElement. */
    readonly uiElements: { chatBarButtons: Record<string, { enabled: boolean }>; messagePopoverButtons: Record<string, { enabled: boolean }> };
};
export function useSettings(paths?: readonly string[]): typeof Settings;
/** Shows or hides a chat bar button (Cinder only). */
export function setUiElement(kind: "chatBarButtons" | "messagePopoverButtons", id: string, enabled: boolean): void;
/** For a renamed plugin, before definePlugin: takes the settings it had under its old names. */
export function migratePluginSettings(name: string, ...oldNames: string[]): void;
/** For a renamed setting, before definePlugin. */
export function migratePluginSetting(plugin: string, oldSetting: string, newSetting: string): void;

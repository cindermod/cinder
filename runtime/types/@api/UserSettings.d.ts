/** One of Discord's own settings of your account. */
export interface UserSettingDefinition<T> {
    readonly userSettingsAPIGroup: string;
    readonly userSettingsAPIName: string;
    /** undefined until Discord has said it. */
    getSetting(): T | undefined;
    /** Fails when Discord didn't take it, or when Cinder doesn't know the setting. */
    updateSetting(value: T | ((old: T) => T)): Promise<void>;
    /** In a component: it is drawn again when the setting changes. */
    useSetting(): T | undefined;
}
interface Known {
    "status.status": string;
    "status.showCurrentGame": boolean;
    "textAndImages.messageDisplayCompact": boolean;
    "voiceAndVideo.disableStreamPreviews": boolean;
    "appearance.developerMode": boolean;
}
export const UserSettings: { [Id in keyof Known]: UserSettingDefinition<Known[Id]> };
/** `getUserSetting("status", "showCurrentGame")`. Cinder knows those in UserSettings; any other is undefined and can't be changed. */
export function getUserSetting<Group extends string, Name extends string>(group: Group, name: Name): UserSettingDefinition<`${Group}.${Name}` extends keyof Known ? Known[`${Group}.${Name}`] : any>;
export const getUserSettingLazy: typeof getUserSetting;

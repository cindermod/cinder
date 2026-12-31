import type { PluginDef } from "@utils/types";

/** Does it begin with `http:` or `https:`? */
export function isLink(key: string): boolean;
/** For pictures in an activity: turns a link or the name of a picture into what Discord wants. */
export function assetResolver(cache: { get(key: string): string | undefined; set(key: string, path: string): void; }): {
    /** `null` when the app has no picture with that name. Fails for a link that Discord doesn't take. */
    resolve(applicationId: string, key: string): Promise<string | null>;
    /** The picture's id if it was looked up before. */
    known(applicationId: string, name: string): string | undefined;
};
/** Whether IgnoreActivities or GameActivityToggle hides this activity. Checks the current settings. */
export function hiddenByPlugins(activity: unknown, status: unknown): boolean;
/** Reads one of Discord's settings. `null` when it can't be read, `undefined` when it isn't in there. */
export function showCurrentGameOf(base64: string | null | undefined): boolean | null | undefined;
/** Follows "Share my activity" of Discord's settings. Its handlers belong into your plugin's fields of the same names. */
export function activitySharing(changed?: (allowed: boolean) => void): {
    allowed(): boolean;
    isKnown(): boolean;
    /** Asks Discord if it isn't known yet. */
    ask(): void;
    start(): void;
    stop(): void;
} & Required<Pick<PluginDef, "flux" | "httpRequest" | "httpResponse" | "gatewaySend">>;

import type { Logger } from "@utils/Logger";

// Cinder updates itself (Settings, Cinder, Updater), so there is never an update for a plugin to find here.
export const UpdateLogger: Logger;
export const isOutdated: false;
export const isNewer: false;
export const updateError: undefined;
export const changes: never[];
/** @deprecated Finds none here. */
export function checkForUpdates(): Promise<false>;
/** @deprecated Always fails here. */
export function update(): Promise<never>;
/** @deprecated Always fails here. */
export function getRepo(): Promise<never>;
/** @deprecated Does nothing here. */
export function maybePromptToUpdate(...args: any[]): Promise<void>;

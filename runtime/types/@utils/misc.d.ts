/** Waits. Ends with your plugin: when it is switched off, nothing after it runs. */
export function sleep(ms: number): Promise<void>;
/** An object, not a list and not `null`. */
export function isObject(value: unknown): value is Record<string, any>;
/** Not `null` and not `undefined`. Good in `filter()`. */
export function isNonNullish<T>(value: T): value is NonNullable<T>;
/** `pluralise(2, "message")` is `"2 messages"`. */
export function pluralise(amount: number, singular: string, plural?: string): string;
/** Puts class names together and leaves out the empty ones. */
export function classes(...names: (string | null | undefined | false | 0)[]): string;
/** Cinder's own: opens an address, a Discord one in Discord where that is possible. */
export function openUrl(url: string): void;
/** Cinder's own: Discord draws its window again and asks your plugin again. Expensive: not often. */
export function requestRedraw(): void;
/** Cinder's own: the same, only for `channelListName`. */
export function redrawChannelNames(): void;

// ---- What Vencord has here and Cinder doesn't. Written down so that an editor says so. ----

/** @deprecated Not on Cinder. */
export const checkIntersecting: never;
/** @deprecated Not on Cinder. */
export const identity: never;
/** @deprecated Not on Cinder. */
export const interpolateIfDefined: never;
/** @deprecated Not on Cinder. */
export const isObjectEmpty: never;
/** @deprecated Not on Cinder. */
export const isPluginDev: never;
/** @deprecated Not on Cinder. */
export const parseUrl: never;
/** @deprecated Not on Cinder. */
export const removeFromArray: never;
/** @deprecated Not on Cinder. */
export const tryOrElse: never;

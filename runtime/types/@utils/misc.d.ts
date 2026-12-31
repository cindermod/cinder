import type { User } from "../@vencord/discord-types";

/** Waits. Ends with your plugin: when it is switched off, nothing after it runs. */
export function sleep(ms: number): Promise<void>;
/** An object, not a list and not `null`. */
export function isObject(value: unknown): value is Record<string, any>;
/** Not `null` and not `undefined`. Good in `filter()`. */
export function isNonNullish<T>(value: T): value is NonNullable<T>;
/** `pluralise(2, "message")` is `"2 messages"`. */
export function pluralise(amount: number, singular: string, plural?: string): string;
/** Equicord's name for `pluralise`. */
export const pluralize: typeof pluralise;
/** Nothing in it? */
export function isObjectEmpty(value: object): boolean;
/** The address, or `null` if the text is none. */
export function parseUrl(text: string): URL | null;
/** Gives back what it gets. */
export function identity<T>(value: T): T;
/** A template that is an empty text when one of its values is `null` or `undefined`. */
export function interpolateIfDefined(strings: TemplateStringsArray, ...values: any[]): string;
/** What the function gives, or `fallback` when it fails. Waits for a promise too. */
export function tryOrElse<T>(func: () => T, fallback: T extends Promise<infer U> ? U : T): T;
/** Takes the first one out for which `predicate` says `true`. */
export function removeFromArray<T>(list: T[], predicate: (value: T) => boolean): void;
/** From Equicord: the address of someone's picture, the one they have in the server `guildId` if there is one. */
export function getUserAvatarUrl(user: User, guildId?: string, canAnimate?: boolean, size?: number): string;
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
export const isPluginDev: never;

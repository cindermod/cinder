/** A timer of the caller's: a plugin that is turned off meanwhile doesn't wake up again. */
export function sleep(ms: number): Promise<void>;
export function isObject(value: unknown): value is Record<PropertyKey, any>;
export function isNonNullish<T>(value: T): value is NonNullable<T>;
/** "1 message", "2 messages". */
export function pluralise(amount: number, singular: string, plural?: string): string;
export function identity<T>(value: T): T;
export function isObjectEmpty(obj: object): boolean;
/** null for what is no URL. */
export function parseUrl(url: string): URL | null;
/** A template's tag: "" as soon as one of the values is null or undefined. */
export function interpolateIfDefined(strings: TemplateStringsArray, ...values: any[]): string;
/** What func gives, or fallback when it or its promise fails. */
export function tryOrElse<T>(func: () => T, fallback: Awaited<T>): T;
/** Takes the first one that fits out of the array. */
export function removeFromArray<T>(array: T[], predicate: (item: T) => unknown): void;
/** @deprecated Always false: Cinder has no list of Vencord's authors. */
export function isPluginDev(id: string): boolean;
/** @deprecated Always false: Cinder has no list of Vencord's authors. */
export function shouldShowContributorBadge(id: string): boolean;
export function classes(...names: (string | false | null | undefined)[]): string;
/** A link to a channel or a message opens in this Discord, any other in the browser or its app. */
export function openUrl(url: string): void;
/** Cinder only: draws Discord again, so that hooks like userColor are asked again. */
export function requestRedraw(): void;
/** Cinder only: the same for `channelListName`. */
export function redrawChannelNames(): void;

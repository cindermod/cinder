/** A timer of the caller's: a plugin that is turned off meanwhile doesn't wake up again. */
export function sleep(ms: number): Promise<void>;
export function isObject(value: unknown): value is Record<PropertyKey, any>;
export function isNonNullish<T>(value: T): value is NonNullable<T>;
/** "1 message", "2 messages". */
export function pluralise(amount: number, singular: string, plural?: string): string;
export function classes(...names: (string | false | null | undefined)[]): string;
/** A link to a channel or a message opens in this Discord, any other in the browser or its app. */
export function openUrl(url: string): void;
/** Cinder only: draws Discord again, so that hooks like userColor are asked again. */
export function requestRedraw(): void;
/** Cinder only: the same for `channelListName`. */
export function redrawChannelNames(): void;

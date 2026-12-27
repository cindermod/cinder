/**
 * Other sentences for the screen while Discord starts. On Windows and Linux: on macOS nothing changes and you get `false`.
 * @param id a name for your list, to take it away again
 * @param options `discord: true` keeps Discord's own sentences as well
 */
export function setLoadingQuotes(id: string, quotes: readonly string[], options?: { discord?: boolean }): boolean;
/** Takes your list away again. */
export function removeLoadingQuotes(id: string): void;
/** Whether it works here and now. */
export function loadingQuotesSupported(): boolean;
/** Whether it can work on this system at all. */
export function loadingQuotesPlatformSupported(): boolean;

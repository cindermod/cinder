// Cinder only, on Windows for now: the sentences on Discord's loading screen.

/** id: your plugin's name. discord: true keeps Discord's own in the draw. True when this build shows them. */
export function setLoadingQuotes(id: string, quotes: readonly string[], options?: { discord?: boolean }): boolean;
export function removeLoadingQuotes(id: string): void;
/** Whether this build of Discord shows them. */
export function loadingQuotesSupported(): boolean;
/** Whether this platform can at all. */
export function loadingQuotesPlatformSupported(): boolean;

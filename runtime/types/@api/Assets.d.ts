// Cinder only, on Windows for now: another file in place of one of Phoenix's own.

/** Another of Phoenix's files, or a file's text (an SVG, a JSON animation). */
export type AssetReplacement = string | { path: string } | { data: string };
/** `path` as Phoenix has it: "lottie/icons/Gif.json". True when this build applies it. */
export function addAssetOverride(path: string, replacement: AssetReplacement): boolean;
export function removeAssetOverride(path: string): boolean;
/** Whether this build of Discord takes them. */
export function assetOverridesSupported(): boolean;
/** Whether this platform can at all. */
export function assetOverridesPlatformSupported(): boolean;

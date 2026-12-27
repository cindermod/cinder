/**
 * Shows another picture where Discord shows one of its own. On Windows and Linux: on macOS nothing changes and you get `false`.
 * @param path the picture in Discord, for example "images/discord.svg"
 * @param replacement an address that starts with "data:", or `{ path }` of a file, or `{ data }` with its bytes
 */
export function addAssetOverride(path: string, replacement: string | { path: string } | { data: ArrayBuffer | Uint8Array | string }): boolean;
/** Shows Discord's own picture again. `false` if there was no other one. */
export function removeAssetOverride(path: string): boolean;
/** Whether it works here and now. */
export function assetOverridesSupported(): boolean;
/** Whether it can work on this system at all. */
export function assetOverridesPlatformSupported(): boolean;

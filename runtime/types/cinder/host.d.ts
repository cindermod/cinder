// What the Discord that Cinder runs in can do. Most plugins never ask: a call that the host lacks does nothing.

/** The features and their names: runtime/js/cinder.js, FEATURES. */
export function hostHas(feature: string): boolean;
/** "starting": once Discord has loaded that part. "missing": not with this version of Discord. */
export function hostState(feature: string): "yes" | "starting" | "no" | "missing";
export function hostPlatform(): "windows" | "macos" | "linux" | "ios" | "android";
export function hostInfo(): Record<string, any> | null;

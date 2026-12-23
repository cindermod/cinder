// Timers of no plugin, for Cinder's own modules. A plugin uses the global ones, which are cleared when it stops.
export const setTimeout: typeof globalThis.setTimeout;
export const setInterval: typeof globalThis.setInterval;
export const clearTimeout: typeof globalThis.clearTimeout;
export const clearInterval: typeof globalThis.clearInterval;

/** Calls func once nobody has asked for `delay` ms. The timer is the caller's: a plugin that is turned off isn't called again. */
export function debounce<Args extends any[]>(func: (...args: Args) => void, delay?: number): (...args: Args) => void;

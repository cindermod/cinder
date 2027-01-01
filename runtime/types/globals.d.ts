// What js/cinder.js and js/cinder/url.js put on globalThis for plugins, and nothing that a browser has beyond that:
// Cinder runs plugins without a web page, so there is no `document` and no `navigator`.

/** Cinder's own runtime. JSX uses it; a plugin gets everything it needs from imports. */
declare const __cinder: {
    h(type: any, props?: any, ...children: any[]): import("react").ReactElement;
    Fragment: import("react").FunctionComponent<{ children?: import("react").ReactNode }>;
    [name: string]: any;
};

// ---- output and timers ------------------------------------------------------------------------------

/** Writes to Cinder's log (`cindercore.log`), with the plugin's name in front. */
declare const console: Record<"log" | "info" | "warn" | "error" | "debug", (...args: any[]) => void>;

/**
 * Runs a function once, after `ms` milliseconds. Cinder clears it when the plugin stops.
 * @returns the number for `clearTimeout`
 */
declare function setTimeout<A extends any[]>(fn: (...args: A) => void, ms?: number, ...args: A): number;
/**
 * Runs a function again and again, every `ms` milliseconds. Cinder clears it when the plugin stops.
 * @returns the number for `clearInterval`
 */
declare function setInterval<A extends any[]>(fn: (...args: A) => void, ms?: number, ...args: A): number;
/** Stops a timer of `setTimeout`. */
declare function clearTimeout(id: number | null | undefined): void;
/** Stops a timer of `setInterval`. */
declare function clearInterval(id: number | null | undefined): void;
/** Runs a function as soon as the code that runs now is done. */
declare function queueMicrotask(fn: () => void): void;

// ---- the web ----------------------------------------------------------------------------------------

interface RequestInit {
    /** "GET" if you leave it out. */
    method?: string;
    headers?: Headers | Record<string, string> | [string, string][];
    /** Any other object is sent as JSON text. Set the "content-type" header yourself then. */
    body?: string | ArrayBuffer | ArrayBufferView | URLSearchParams | FormData | Blob | object | null;
    /** "manual" gives the redirect itself. Windows and Linux only. */
    redirect?: "follow" | "manual";
}

/**
 * Loads something from the internet, without the Discord account. Name the server under `privacy` in your plugin.
 *
 * For Discord's own API use `RestAPI` from `@webpack/common`.
 * @example
 * const answer = await fetch("https://example.com/cats.json");
 * if (answer.ok) console.log(await answer.json());
 */
declare function fetch(input: string | URL | { url: string }, init?: RequestInit): Promise<Response>;

/** Opens a link: in Discord if it leads to a channel or message, otherwise in the browser. */
declare function open(url: string | URL, target?: string, features?: string): null;

/** The answer of `fetch`. */
declare class Response {
    constructor(body?: string | ArrayBuffer | null, init?: { status?: number; statusText?: string; headers?: RequestInit["headers"]; url?: string });
    /** `true` for a status from 200 to 299. */
    readonly ok: boolean;
    readonly status: number;
    readonly statusText: string;
    readonly headers: Headers;
    readonly url: string;
    text(): Promise<string>;
    json(): Promise<any>;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
    blob(): Promise<Blob>;
}

/** The headers of a request or an answer. Capital letters in a name make no difference. */
declare class Headers {
    constructor(init?: RequestInit["headers"]);
    get(name: string): string | null;
    set(name: string, value: string): void;
    append(name: string, value: string): void;
    has(name: string): boolean;
    delete(name: string): void;
    forEach(fn: (value: string, name: string, headers: Headers) => void): void;
    entries(): IterableIterator<[string, string]>;
    [Symbol.iterator](): IterableIterator<[string, string]>;
}

/** An address in its parts. An address that isn't one throws; `URL.canParse` asks first. */
declare class URL {
    constructor(url: string | URL, base?: string | URL);
    static canParse(url: string | URL, base?: string | URL): boolean;
    static parse(url: string | URL, base?: string | URL): URL | null;
    href: string;
    readonly origin: string;
    protocol: string;
    username: string;
    password: string;
    host: string;
    hostname: string;
    port: string;
    pathname: string;
    search: string;
    readonly searchParams: URLSearchParams;
    hash: string;
    toString(): string;
    toJSON(): string;
}

/** The part of an address after the "?". */
declare class URLSearchParams {
    constructor(init?: string | URLSearchParams | Record<string, string> | Iterable<[string, string]>);
    readonly size: number;
    append(name: string, value: string): void;
    delete(name: string, value?: string): void;
    get(name: string): string | null;
    getAll(name: string): string[];
    has(name: string, value?: string): boolean;
    set(name: string, value: string): void;
    sort(): void;
    forEach(fn: (value: string, name: string, params: URLSearchParams) => void, self?: any): void;
    keys(): IterableIterator<string>;
    values(): IterableIterator<string>;
    entries(): IterableIterator<[string, string]>;
    [Symbol.iterator](): IterableIterator<[string, string]>;
    toString(): string;
}

// ---- files and bytes --------------------------------------------------------------------------------

/** Bytes with a type, kept in memory. */
declare class Blob {
    constructor(parts?: Iterable<string | ArrayBuffer | ArrayBufferView | Blob>, options?: { type?: string });
    readonly size: number;
    readonly type: string;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
    text(): Promise<string>;
    slice(start?: number, end?: number, type?: string): Blob;
}

/** A `Blob` with a name. */
declare class File extends Blob {
    constructor(parts: Iterable<string | ArrayBuffer | ArrayBufferView | Blob>, name: string, options?: { type?: string; lastModified?: number });
    readonly name: string;
    readonly lastModified: number;
}

/** A form to send with `fetch`, also with files in it. */
declare class FormData {
    append(name: string, value: string | Blob, fileName?: string): void;
    set(name: string, value: string | Blob, fileName?: string): void;
    get(name: string): string | File | null;
    getAll(name: string): (string | File)[];
    has(name: string): boolean;
    delete(name: string): void;
    forEach(fn: (value: string | File, name: string, form: FormData) => void, self?: any): void;
    keys(): IterableIterator<string>;
    values(): IterableIterator<string | File>;
    entries(): IterableIterator<[string, string | File]>;
    [Symbol.iterator](): IterableIterator<[string, string | File]>;
}

/** Text to bytes, as UTF-8. */
declare class TextEncoder {
    readonly encoding: "utf-8";
    encode(text?: string): Uint8Array<ArrayBuffer>;
}
/** Bytes to text. It only knows UTF-8. */
declare class TextDecoder {
    readonly encoding: "utf-8";
    decode(bytes?: ArrayBuffer | ArrayBufferView | null): string;
}

/** Base64 back to a text with one letter per byte. */
declare function atob(text: string): string;
/** A text with one letter per byte to Base64. Other letters throw. */
declare function btoa(text: string): string;

// ---- events -----------------------------------------------------------------------------------------

/** A click on something that your plugin draws. */
interface MouseEvent {
    /** 0: left, 1: middle, 2: right. */
    readonly button: number;
    /** The keys held during the click, always `false` on macOS. */
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    /** The Windows key. */
    readonly metaKey: boolean;
    preventDefault(): void;
    stopPropagation(): void;
    /** Always `null`: Cinder has no web page with elements in it. */
    readonly target: null;
    /** Always `null`: Cinder has no web page with elements in it. */
    readonly currentTarget: null;
}

/** A key press, as `onKeyDown` of a plugin gets it. */
interface KeyboardEvent {
    readonly type: string;
    /** The key, for example "a", "Enter" or "ArrowUp". */
    readonly key: string;
    readonly code: string;
    readonly keyCode: number;
    readonly which: number;
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    /** Command on macOS, the Windows key on Windows. */
    readonly metaKey: boolean;
    /** `true` while the key is held down. */
    readonly repeat: boolean;
    readonly defaultPrevented: boolean;
    preventDefault(): void;
    stopPropagation(): void;
}

// ---- Vencord's names --------------------------------------------------------------------------------

/** The same as `globalThis`: `window.open` and `window.setTimeout` work. There is no web page behind it. */
declare const window: typeof globalThis & { [name: string]: any };

/** The functions of a plugin's `native.ts`. Each answers with a promise. */
declare const VencordNative: {
    readonly pluginHelpers: { readonly [plugin: string]: { readonly [name: string]: (...args: any[]) => any } };
    readonly native: {
        /** Opens a link, as `openUrl` of @utils/misc does. Fails if it isn't one that can be opened. */
        openExternal(url: string): Promise<void>;
        /** Always empty: there is no Electron and no Chrome here. */
        getVersions(): { [name: string]: string | undefined };
        supportsWindowsMaterial(): false;
        /** @deprecated Not on Cinder: it always fails. */
        getRendererCss(): Promise<never>;
        /** @deprecated Not on Cinder: it never calls you. */
        onRendererCssUpdate(callback: (css: string) => void): void;
    };
    /** Vencord's list of the addresses that a plugin may ask. Cinder has none, so every address is allowed. */
    readonly csp: {
        isDomainAllowed(url: string, directives?: string[]): Promise<true>;
        requestAddOverride(url: string | string[], directives?: string[], callerName?: string): Promise<"ok">;
        removeOverride(url: string): Promise<false>;
    };
    /** @deprecated Not on Cinder: each function of it fails and says so. */
    readonly quickCss: { readonly [name: string]: (...args: any[]) => Promise<never> };
    /** @deprecated Not on Cinder: each function of it fails and says so. For your settings, take @api/Settings. */
    readonly settings: { readonly [name: string]: (...args: any[]) => Promise<never> };
    /** @deprecated Not on Cinder: each function of it fails and says so. */
    readonly themes: { readonly [name: string]: (...args: any[]) => Promise<never> };
    /** @deprecated Not on Cinder: each function of it fails and says so. */
    readonly updater: { readonly [name: string]: (...args: any[]) => Promise<never> };
};

// ---- the constants of Vencord's build ---------------------------------------------------------------
// Only in the user's own plugins. They say what is true in Cinder.

/** `false`: a plugin runs inside the desktop app, not in a browser. */
declare const IS_WEB: boolean, IS_EXTENSION: boolean, IS_USERSCRIPT: boolean;
/** `false`: this means Discord's older desktop app, the one that has a `DiscordNative`. */
declare const IS_DISCORD_DESKTOP: boolean;
/** `false`: the desktop apps that Vencord and Equicord have. */
declare const IS_VESKTOP: boolean, IS_EQUIBOP: boolean;
/** `false`: for people who work on Vencord itself. */
declare const IS_DEV: boolean, IS_REPORTER: boolean, IS_ANTI_CRASH_TEST: boolean;
/** `true`: Cinder doesn't run from a folder with its source, and Vencord's updater isn't there. */
declare const IS_STANDALONE: boolean, IS_UPDATER_DISABLED: boolean;
/** Cinder's version, for example `"1.1.0"`. */
declare const VERSION: string;

// ---- modules without types of their own -------------------------------------------------------------

/** Writes GIF files. Only for the plugins that come with Cinder. */
declare module "gifenc";

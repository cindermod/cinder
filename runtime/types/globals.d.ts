// What a plugin finds without importing it. Cinder's JavaScript engine is QuickJS: the language up to
// ES2023, and of a browser only what is here. No document, no localStorage, no crypto, no Intl but Collator.

declare namespace JSX {
    type Element = import("react").ReactElement;
    type ElementType = string | ((props: any) => import("react").ReactNode);
    interface ElementChildrenAttribute { children: {}; }
    interface IntrinsicAttributes { key?: import("react").Key; }
    interface IntrinsicElements {
        input: import("react").InputHTMLAttributes;
        textarea: import("react").InputHTMLAttributes;
        img: import("react").ImgHTMLAttributes;
        svg: import("react").SVGProps;
        path: import("react").SVGProps;
        g: import("react").SVGProps;
        circle: import("react").SVGProps;
        rect: import("react").SVGProps;
        line: import("react").SVGProps;
        polygon: import("react").SVGProps;
        polyline: import("react").SVGProps;
        ellipse: import("react").SVGProps;
        defs: import("react").SVGProps;
        mask: import("react").SVGProps;
        clipPath: import("react").SVGProps;
        a: import("react").HTMLAttributes & { href?: string; target?: string; rel?: string };
        button: import("react").HTMLAttributes & { disabled?: boolean; type?: string };
        /** Any other tag is a box, a row when its children flow inline. */
        [tag: string]: import("react").HTMLAttributes & { [attribute: string]: any };
    }
}

// ---- timers and console ---------------------------------------------------------------------------
/** A timer belongs to the plugin whose code sets it: Cinder clears it after the plugin's stop(). */
declare function setTimeout<A extends unknown[]>(callback: (...args: A) => void, ms?: number, ...args: A): number;
declare function setInterval<A extends unknown[]>(callback: (...args: A) => void, ms?: number, ...args: A): number;
declare function clearTimeout(id: number | null | undefined): void;
declare function clearInterval(id: number | null | undefined): void;
declare function queueMicrotask(callback: () => void): void;
/** Goes to cindercore.log, and with CINDER_PLUGIN_DEV=1 whole to plugin-dev.log. */
declare const console: Record<"log" | "info" | "warn" | "error" | "debug" | "trace", (...args: unknown[]) => void>;
declare const performance: { now(): number };

// ---- the web's own --------------------------------------------------------------------------------
type BlobPart = string | ArrayBuffer | ArrayBufferView | Blob;
declare class Blob {
    constructor(parts?: readonly BlobPart[], options?: { type?: string });
    readonly size: number;
    readonly type: string;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
    text(): Promise<string>;
    slice(start?: number, end?: number, type?: string): Blob;
}
declare class File extends Blob {
    constructor(parts: readonly BlobPart[], name: string, options?: { type?: string; lastModified?: number });
    readonly name: string;
    readonly lastModified: number;
}
type FormDataEntryValue = File | string;
declare class FormData {
    append(name: string, value: string | Blob, fileName?: string): void;
    set(name: string, value: string | Blob, fileName?: string): void;
    get(name: string): FormDataEntryValue | null;
    getAll(name: string): FormDataEntryValue[];
    has(name: string): boolean;
    delete(name: string): void;
    forEach(callback: (value: FormDataEntryValue, name: string, form: FormData) => void): void;
    keys(): IterableIterator<string>;
    values(): IterableIterator<FormDataEntryValue>;
    entries(): IterableIterator<[string, FormDataEntryValue]>;
    [Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]>;
}
type HeadersInit = Headers | Record<string, string> | readonly (readonly [string, string])[];
declare class Headers {
    constructor(init?: HeadersInit);
    append(name: string, value: string): void;
    set(name: string, value: string): void;
    get(name: string): string | null;
    has(name: string): boolean;
    delete(name: string): void;
    forEach(callback: (value: string, name: string) => void): void;
    entries(): IterableIterator<[string, string]>;
    [Symbol.iterator](): IterableIterator<[string, string]>;
}
type BodyInit = string | ArrayBuffer | ArrayBufferView | Blob | FormData | URLSearchParams;
interface RequestInit {
    method?: string;
    headers?: HeadersInit;
    body?: BodyInit | null;
    /** Only a GET or HEAD without headers of your own follows a redirect. "manual" gives you the 3xx (not on macOS). */
    redirect?: "follow" | "manual";
}
declare class Response {
    constructor(body?: string | ArrayBuffer | null, init?: { status?: number; statusText?: string; headers?: HeadersInit; url?: string });
    readonly ok: boolean;
    readonly status: number;
    readonly statusText: string;
    readonly url: string;
    readonly headers: Headers;
    text(): Promise<string>;
    json(): Promise<any>;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
    blob(): Promise<Blob>;
}
/** The plugin's own web request. Discord's API: use `RestAPI` from @webpack/common, which needs no token. */
declare function fetch(url: string | URL, init?: RequestInit): Promise<Response>;
/** Opens a web link in the browser, or an app link (spotify:, steam://) in its app. */
declare function open(url: string | URL, target?: string, features?: string): null;
declare function btoa(text?: string): string;
declare function atob(base64?: string): string;
declare class TextEncoder {
    readonly encoding: "utf-8";
    encode(text?: string): Uint8Array<ArrayBuffer>;
}
declare class TextDecoder {
    constructor(encoding?: "utf-8" | "utf8");
    readonly encoding: string;
    decode(bytes?: ArrayBuffer | ArrayBufferView): string;
}
type URL = import("cinder/url").URL;
declare const URL: typeof import("cinder/url").URL;
type URLSearchParams = import("cinder/url").URLSearchParams;
declare const URLSearchParams: typeof import("cinder/url").URLSearchParams;
/** The global object: `window.open`, `window.setTimeout`. There is no DOM on it. */
declare const window: typeof globalThis;

/** What an element's handler gets (`import type { MouseEvent } from "react"`): there is no DOM event. */
type MouseEvent = import("react").MouseEvent;
type KeyboardEvent = import("react").KeyboardEvent;

// ---- Cinder's own ---------------------------------------------------------------------------------
/** What a plugin's native.cpp offers: `VencordNative.pluginHelpers.<Plugin>.<function>(...)`. */
declare const VencordNative: {
    readonly pluginHelpers: Record<string, Record<string, (...args: any[]) => any>>;
};
/** Phoenix's side of the runtime (core/js.cpp). Plugins go through @api and @utils; nothing here is promised to stay. */
declare var __native: Record<string, (...args: any[]) => any>;
/** The runtime itself (js/cinder.js). Not for plugins; nothing here is promised to stay. */
declare var __cinder: any;

// ---- what the build makes, as Vencord's does (tools/plugin_syntax.mjs) ------------------------------
/** Left out: Phoenix has no CSS. */
declare module "*.css" { const name: string; export default name; }
declare module "*.css?managed" { const name: string; export default name; }
/** A file's text, or with ?base64 its bytes in Base64: `file://help.txt`. */
declare module "file://*" { const text: string; export default text; }
declare module "~git-hash" { export { gitHash as default } from "cinder/version"; }
/** @deprecated Always empty. */
declare module "~git-remote" { const remote: string; export default remote; }
declare module "~plugins" { export { plugins as default } from "@api/PluginManager"; export const PluginMeta: Record<string, any>, ExcludedPlugins: Record<string, any>; }
/** Another plugin's file. */
declare module "@plugins/*";
declare const IS_DISCORD_DESKTOP: true, IS_STANDALONE: true, IS_UPDATER_DISABLED: true;
declare const IS_WEB: false, IS_VESKTOP: false, IS_EXTENSION: false, IS_USERSCRIPT: false, IS_DEV: false, IS_REPORTER: false, IS_ANTI_CRASH_TEST: false;

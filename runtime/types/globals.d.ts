// What js/cinder.js puts on globalThis for plugins. Only for the type check (tsconfig.json); keep it to what is really there.
declare const __cinder: { h: any; Fragment: any; [name: string]: any };
declare namespace JSX {
    type Element = any;
    interface IntrinsicElements { [name: string]: any }
    interface IntrinsicAttributes { key?: any }
}
declare const console: Record<"log" | "info" | "warn" | "error" | "debug", (...args: any[]) => void>;
declare const VencordNative: any;
declare const window: any;   // = globalThis
declare const URL: any;
declare type URL = any;
declare const URLSearchParams: any;
declare type URLSearchParams = any;
declare const Headers: any;
declare const Response: any;
declare type Response = any;
declare type RequestInit = any;
declare const TextEncoder: any;
declare const TextDecoder: any;
declare const FormData: any;
declare const Blob: any;
declare const File: any;
declare type File = any;
declare type MouseEvent = any;
declare type KeyboardEvent = any;
declare function setTimeout(fn: (...args: any[]) => void, ms?: number, ...args: any[]): any;
declare function setInterval(fn: (...args: any[]) => void, ms?: number, ...args: any[]): any;
declare function clearTimeout(id: any): void;
declare function clearInterval(id: any): void;
declare function queueMicrotask(fn: () => void): void;
declare function fetch(input: any, init?: any): Promise<any>;
declare function open(url: string): null;
declare function atob(text: string): string;
declare function btoa(text: string): string;
declare module "gifenc";
declare module "cinder/version";

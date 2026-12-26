// For a plugin's native.ts, in place of Node's and Electron's modules. index.tsx can use it too.

/** Lets the person at this computer choose a file, or where to save one. */
export { openFile, saveFile } from "@api/Upload";
/** Puts a text on the clipboard. `true` once it is there. */
export function copyText(text: string): Promise<boolean>;
/** Opens a link in the browser. */
export function openLink(url: string): Promise<void>;

/** The text of one of your plugin's own files. `null` if it isn't there. */
export function readText(name: string): Promise<string | null>;
/** The bytes of one of your plugin's own files. `null` if it isn't there. */
export function readBytes(name: string): Promise<Uint8Array | null>;
/**
 * Writes a file into your plugin's own folder. A file can have up to 10 MB, all of them together 50 MB.
 * @example await writeFile("notes.json", JSON.stringify(notes));
 */
export function writeFile(name: string, data: string | ArrayBuffer | Uint8Array): Promise<void>;
/** Deletes one of your plugin's own files. `false` if it wasn't there. */
export function deleteFile(name: string): Promise<boolean>;
/** All of your plugin's own files, with their size in bytes. */
export function listFiles(): Promise<{ name: string; size: number }[]>;

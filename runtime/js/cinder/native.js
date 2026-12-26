// What a plugin's native.ts can do outside of Discord, in place of Node and Electron. Every plugin gets a copy of this module of
// its own: core/js.cpp writes the plugin's name in place of the next line's text, so its files are its own.
const plugin = "this plugin";
import { copyToClipboard } from "@utils/clipboard";
export { openFile, saveFile } from "@api/Upload";

const N = globalThis.__native;
const nameOf = name => { if (typeof name !== "string") throw new TypeError("the name of a file is a text"); return name; };

/** Puts a text on the clipboard. Whether it is there. */
export async function copyText(text) { return !!await copyToClipboard(String(text)); }
/** Opens a link in the browser. */
export async function openLink(url) { globalThis.__cinder.openUrl(String(url)); }

/** The bytes of one of the plugin's files, or null when it isn't there. */
export async function readBytes(name) {
    const bytes = N.pluginData("read", plugin, nameOf(name));
    return bytes ? new Uint8Array(bytes) : null;
}
/** The text of one of the plugin's files, or null when it isn't there. */
export async function readText(name) {
    const bytes = await readBytes(name);
    return bytes && new TextDecoder().decode(bytes);
}
/** Writes a file into the plugin's own folder. */
export async function writeFile(name, data) {
    const problem = N.pluginData("write", plugin, nameOf(name), typeof data === "string" || data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : String(data));
    if (problem !== "") throw new Error(`${name}: ${problem || "the file could not be written"}`);
}
/** Deletes one of the plugin's files. Whether it was there. */
export async function deleteFile(name) { return !!N.pluginData("remove", plugin, nameOf(name)); }
/** The plugin's files. */
export async function listFiles() { return JSON.parse(N.pluginData("list", plugin) || "[]").map(([name, size]) => ({ name, size })); }

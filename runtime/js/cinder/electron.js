// import ... from "electron" in a plugin's native.ts: the few things of it that Cinder allows. The rest says what it is when
// something asks for it.
import { copyText, openLink } from "cinder/native";

// (a refusal: the log has it once, it is no error of the five, and the plugin's page names it. js/cinder.js)
const no = (what, name) => { throw globalThis.__cinder.refusal({ name, text: `This plugin wants to ${what}. Cinder doesn't allow that.` }); };
// (a function, so that new BrowserWindow() says it too)
const without = (of, what, has = {}) => new Proxy(Object.assign(function () { }, has), {
    get: (_, k) => Object.hasOwn(has, k) || typeof k === "symbol" || k === "then" ? has[k] : no(what, `${of}.${k}`),
    apply: () => no(what, of), construct: () => no(what, of),
});

export const clipboard = without("clipboard", "read your clipboard, or put more than text on it", { writeText: text => { copyText(text); } });
export const shell = without("shell", "open files and programs on this computer", { openExternal: openLink });
export const net = without("net", "use Discord's own connection", { fetch: (...a) => fetch(...a) });
export const dialog = without("dialog", "open windows of its own");
const program = of => without(of, "control Discord's program");
export const app = program("app"), session = program("session"), webContents = program("webContents"), BrowserWindow = program("BrowserWindow"), ipcMain = program("ipcMain"), nativeImage = program("nativeImage");
export const desktopCapturer = without("desktopCapturer", "record your screen");
export const webFrameMain = without("webFrameMain", "reach into Discord's windows"), powerMonitor = without("powerMonitor", "see whether you are at your computer"), utilityProcess = without("utilityProcess", "start programs");

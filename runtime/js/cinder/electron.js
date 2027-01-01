// import ... from "electron" in a plugin's native.ts: the few things of it that Cinder allows. The rest says what it is when
// something asks for it.
import { copyText, openLink } from "cinder/native";

// (a refusal: the log has it once, it is no error of the five, and the plugin's page names it. js/cinder.js)
const no = (what, name) => { throw globalThis.__cinder.refusal({ name, text: `This plugin wants to ${what}. Cinder doesn't allow that.` }); };
const without = (of, what, has = {}) => new Proxy(has, { get: (t, k) => k in t || typeof k === "symbol" || k === "then" ? t[k] : no(what, `${of}.${k}`) });

export const clipboard = without("clipboard", "read your clipboard, or put more than text on it", { writeText: text => { copyText(text); } });
export const shell = without("shell", "open files and programs on this computer", { openExternal: openLink });
export const net = without("net", "use Discord's own connection", { fetch: (...a) => fetch(...a) });
export const dialog = without("dialog", "open windows of its own");
export const app = without("app", "control Discord's program");
export const session = app, webContents = app, BrowserWindow = app, ipcMain = app, nativeImage = app, desktopCapturer = without("desktopCapturer", "record your screen");
export const webFrameMain = without("webFrameMain", "reach into Discord's windows"), powerMonitor = without("powerMonitor", "see whether you are at your computer"), utilityProcess = without("utilityProcess", "start programs");

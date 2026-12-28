// import ... from "electron" in a plugin's native.ts: the few things of it that Cinder allows. The rest says what it is when
// something asks for it.
import { copyText, openLink } from "cinder/native";

const no = what => { throw new Error(`This plugin wants to ${what}. Cinder doesn't allow that.`); };
const without = (what, has = {}) => new Proxy(has, { get: (t, k) => k in t || typeof k === "symbol" || k === "then" ? t[k] : no(what) });

export const clipboard = without("read your clipboard, or put more than text on it", { writeText: text => { copyText(text); } });
export const shell = without("open files and programs on this computer", { openExternal: openLink });
export const net = without("use Discord's own connection", { fetch: (...a) => fetch(...a) });
export const dialog = without("open windows of its own");
export const app = without("control Discord's program");
export const session = app, webContents = app, BrowserWindow = app, ipcMain = app, nativeImage = app, desktopCapturer = without("record your screen");

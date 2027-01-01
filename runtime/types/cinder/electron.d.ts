// import ... from "electron" in a plugin's native.ts: the few things of it that Cinder allows.

/** The first argument of every function in native.ts. It is empty here. */
export interface IpcMainInvokeEvent { }
export const clipboard: { writeText(text: string): void };
export const shell: { openExternal(url: string): Promise<void> };
export const net: { fetch: typeof fetch };
/** @deprecated Cinder doesn't allow it. For a file that the user chooses, there is `openFile` in `cinder/native`. */
export const dialog: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const app: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const session: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const webContents: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const BrowserWindow: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const ipcMain: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const nativeImage: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const desktopCapturer: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const webFrameMain: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const powerMonitor: Record<string, never>;
/** @deprecated Cinder doesn't allow it. */
export const utilityProcess: Record<string, never>;

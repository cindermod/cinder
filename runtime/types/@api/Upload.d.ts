// Cinder only: files from plugins, sent the way Discord's client does it.
export type UploadFile = File | { name: string; data: ArrayBuffer | Uint8Array | Blob | string; contentType?: string; /** For the attachment in the message: `{ waveform, duration_secs }`. */ extra?: Record<string, any> };
/** The system's Open dialog. null when it was closed. */
export function openFile(options?: { title?: string }): Promise<{ name: string; data: ArrayBuffer } | null>;
/** Uploads files for a channel, for a message that names them. */
export function uploadFiles(channelId: string, files: readonly UploadFile[]): Promise<any[]>;
/** Sends a message with files. extra goes into the request's body: `{ flags }`. */
export function sendFiles(channelId: string, files: readonly UploadFile[], content?: string, extra?: Record<string, any>): Promise<any>;
/** Adds files to a message of your own. */
export function addFilesToMessage(channelId: string, messageId: string, files: readonly UploadFile[]): Promise<any>;
/** One message from Discord, as it sends it. */
export function fetchMessage(channelId: string, messageId: string): Promise<any>;
/** From the name's ending: "image/png", or "" for one that it doesn't know. */
export function contentTypeOf(name: string): string;

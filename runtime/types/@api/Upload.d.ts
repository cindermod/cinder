/** A file to send. */
export interface UploadFile {
    /** The name with its ending, for example "cat.png". */
    name: string;
    data: ArrayBuffer | Uint8Array | Blob | string;
    /** For example "image/png". Cinder finds it from the name if you leave it out. */
    contentType?: string;
    /** The text for people who can't see the picture. */
    description?: string;
    /** More that Discord's server should know about the file. */
    extra?: Record<string, any>;
}

/** Returns a check for the same uninterrupted login. Call it after waiting and before sending a file. */
export function uploadSession(): () => boolean;
/**
 * Lets the person at this computer choose a file. `null` if they don't, or if the login changes meanwhile.
 * Say `forUpload: false` for a file that you don't send to Discord: then the login doesn't matter.
 */
export function openFile(options?: { title?: string; forUpload?: boolean }): Promise<{ name: string; data: ArrayBuffer } | null>;
/**
 * Lets the person at this computer choose where to save a file. `false` if they don't.
 * @example await saveFile({ name: "notes.txt", data: "Hello!" });
 */
export function saveFile(file: Pick<UploadFile, "name" | "data">, options?: { title?: string }): Promise<boolean>;
/** The type of a file from its name: "image/png" for "cat.png". */
export function contentTypeOf(name: string): string;
/** Loads files up without sending a message. */
export function uploadFiles(channelId: string, files: (UploadFile | File)[]): Promise<any[]>;
/**
 * Sends a message with files.
 * @example await sendFiles(channelId, [{ name: "hello.txt", data: "Hello!" }], "Look:");
 */
export function sendFiles(channelId: string, files: (UploadFile | File)[], content?: string, extra?: Record<string, any>): Promise<any>;
/** Loads a message from Discord's server. */
export function fetchMessage(channelId: string, messageId: string): Promise<any>;
/** Maximum number of attachments after editing a message. */
export const MAX_ATTACHMENTS: 10;
/** Adds files to your own message. Return false from canEdit to stop before the next request. */
export function addFilesToMessage(channelId: string, messageId: string, files: (UploadFile | File)[], canEdit?: () => boolean): Promise<any>;

/** The system's Open dialog: the file that was picked, whatever its type, or null. */
export function chooseFile(mimeTypes?: string): Promise<File | null>;
/** @deprecated Not on Phoenix: saves nothing. */
export function saveFile(file: File): void;

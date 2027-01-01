/** Lets the person at this computer choose where to save a file. */
export function saveFile(file: File): void;
/**
 * Lets the person at this computer choose a file. `null` if they don't.
 * @param mimeTypes Vencord's browser shows these kinds first. Here the window shows every file, so look at `file.type`.
 */
export function chooseFile(mimeTypes: string): Promise<File | null>;

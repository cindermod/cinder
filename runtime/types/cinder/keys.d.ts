/** Whether the platform's main key is held: Cmd on a Mac, Ctrl elsewhere. */
export function primaryKey(event: { ctrlKey?: boolean; metaKey?: boolean } | null | undefined): boolean;
/** Its name, for a description. */
export const PRIMARY_KEY: "Cmd" | "Ctrl";

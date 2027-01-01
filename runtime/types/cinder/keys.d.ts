/** Was Ctrl held, or Cmd on a Mac? */
export function primaryKey(event: { ctrlKey?: boolean; metaKey?: boolean; } | null | undefined): boolean;
/** That key's name, for texts. */
export const PRIMARY_KEY: "Ctrl" | "Cmd";

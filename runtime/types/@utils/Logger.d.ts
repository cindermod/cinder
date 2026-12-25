/**
 * Writes into Cinder's log, with a name in front.
 * @example
 * const logger = new Logger("MyPlugin");
 * logger.error("Couldn't load the list", error);
 */
export class Logger {
    /** @param color only for Vencord's plugins: the log has no colours */
    constructor(name: string, color?: string);
    name: string;
    color?: string;
    log(...values: unknown[]): void;
    info(...values: unknown[]): void;
    warn(...values: unknown[]): void;
    error(...values: unknown[]): void;
    debug(...values: unknown[]): void;
    /** As `error()`: the format is left out. */
    errorCustomFmt(format: string, ...values: unknown[]): void;
}

/** Lines with the plugin's name in front, in cindercore.log. */
export class Logger {
    constructor(name: string, color?: string);
    name: string;
    color?: string;
    log(...args: unknown[]): void;
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
    debug(...args: unknown[]): void;
    errorCustomFmt(format: string, ...args: unknown[]): void;
}

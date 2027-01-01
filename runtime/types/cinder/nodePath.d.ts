// import ... from "path" in a plugin's native.ts: Node's functions for the text of a path. None of them looks at a disk.

export interface ParsedPath { root: string; dir: string; base: string; ext: string; name: string }
export interface Path {
    /** `\\` on Windows, `/` elsewhere. */
    readonly sep: string;
    /** `;` on Windows, `:` elsewhere. */
    readonly delimiter: string;
    normalize(path: string): string;
    isAbsolute(path: string): boolean;
    join(...paths: string[]): string;
    /** Throws when none of the paths is a whole one: Cinder has no folder that a plugin runs in. */
    resolve(...paths: string[]): string;
    basename(path: string, suffix?: string): string;
    dirname(path: string): string;
    extname(path: string): string;
    parse(path: string): ParsedPath;
    format(path: Partial<ParsedPath>): string;
    relative(from: string, to: string): string;
    readonly posix: Path;
    readonly win32: Path;
}
export const sep: string;
export const delimiter: string;
export const normalize: Path["normalize"];
export const isAbsolute: Path["isAbsolute"];
export const join: Path["join"];
export const resolve: Path["resolve"];
export const basename: Path["basename"];
export const dirname: Path["dirname"];
export const extname: Path["extname"];
export const parse: Path["parse"];
export const format: Path["format"];
export const relative: Path["relative"];
export const posix: Path;
export const win32: Path;
declare const path: Path;
export default path;

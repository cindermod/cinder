// Vencord: src/utils/Logger.ts
export class Logger {
    constructor(name, color) { this.name = name; this.color = color; }
    _p(args) { return [`[${this.name}]`, ...args]; }
    log(...a) { console.log(...this._p(a)); }
    info(...a) { console.info(...this._p(a)); }
    warn(...a) { console.warn(...this._p(a)); }
    error(...a) { console.error(...this._p(a)); }
    debug(...a) { console.debug(...this._p(a)); }
    errorCustomFmt(_fmt, ...a) { console.error(...this._p(a)); }
}

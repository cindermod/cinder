/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/Logger.ts
export class Logger {
    constructor(name, color) { this.name = name; this.color = color; }
    _p([first = "", ...args]) { return typeof first === "string" ? [`[${this.name}] ${first}`, ...args] : [`[${this.name}]`, first, ...args]; }
    log(...a) { console.log(...this._p(a)); }
    info(...a) { console.info(...this._p(a)); }
    warn(...a) { console.warn(...this._p(a)); }
    error(...a) { console.error(...this._p(a)); }
    debug(...a) { console.debug(...this._p(a)); }
    errorCustomFmt(_fmt, ...a) { console.error(...this._p(a)); }
}

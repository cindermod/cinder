// An error as a log may have it (errorWords in js/cinder.js).
export const said = e => { try { return globalThis.__cinder.errorWords(e); } catch { return "failed"; } };
// What the native side calls. An error that reaches it goes into the phone's log with its text, so it only gets those words.
export function quietly(object) {
    for (const [name, fn] of Object.entries(object)) if (typeof fn === "function")
        object[name] = function () { try { return fn.apply(this, arguments); } catch (e) { throw new Error(said(e)); } };
    return object;
}

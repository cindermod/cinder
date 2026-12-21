// fetch(id, method, url, headers, body, redirect), then __cinder.fetchDone(id, status, error, headers, body).
// Only text goes to the other side, so bytes go as base64.
const chars = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return s; };

export default host => ({
    native: {
        fetch(id, method, url, headers, body, redirect) {
            const bytes = body instanceof ArrayBuffer ? new Uint8Array(body)
                : ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : new TextEncoder().encode(String(body ?? ""));
            return host.send("start", id, method, String(url), JSON.parse(headers), btoa(chars(bytes)), redirect === "manual");
        },
    },
    from: {
        done(id, status, error, headers, body) {
            const bytes = Uint8Array.from(atob(body), c => c.charCodeAt(0));
            host.cinder("fetchDone", id, String(status), error, headers, bytes.buffer);
        },
    },
});

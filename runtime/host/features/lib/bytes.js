// Only text goes to the other side, so bytes go as base64.
export function toBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
}
export const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer;

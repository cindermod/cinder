import definePlugin from "@utils/types";

const helper = VencordNative.pluginHelpers.ByteCount;

export function byteLength(text: string) {
    let n = 0;
    for (const char of text) {
        const cp = char.codePointAt(0)!;
        n += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    }
    return n;
}

export function measure(text: string) {
    return helper.utf8Size?.(text) ?? byteLength(text);
}

export default definePlugin({
    name: "ByteCount",
    description: "Log the UTF-8 byte count of outgoing text",
    authors: [{ name: "You", id: 0n }],
    privacy: [],
    security: [],
    onBeforeMessageSend(_, msg) {
        console.log("UTF-8 bytes", measure(msg.content ?? ""));
    }
});

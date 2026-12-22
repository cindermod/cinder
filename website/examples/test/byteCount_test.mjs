import { bootCinder, bundle, check, done } from "./harness.mjs";

const native = process.argv.includes("--with-helper");
let calls = 0;
bootCinder({
    nativeHelpers: name => JSON.stringify(
        native && name === "ByteCount" ? ["utf8Size"] : []
    ),
    nativeCall(plugin, name, args) {
        if (plugin !== "ByteCount" || name !== "utf8Size") throw Error(name);
        calls++;
        return JSON.stringify(Buffer.byteLength(JSON.parse(args)[0]));
    }
});
const { measure } = await bundle("plugins/byteCount/index.ts");
for (const [text, expected] of [["", 0], ["hi", 2], ["é", 2], ["水", 3], ["👋", 4]]) {
    check("bytes " + text, measure(text), expected);
}
check("helper calls", calls, native ? 5 : 0);
done();

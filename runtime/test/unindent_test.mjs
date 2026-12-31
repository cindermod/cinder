// A send and a subsequent edit must preserve the text around a fenced block.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const C = bootCinder({
    pluginEnabled: () => true, now: () => 1000,
    settingGet: (_, key) => key === "welcomeSeen" ? "true" : undefined,
});
const { default: plugin } = await bundle("plugins/unindent/index.ts", { imports: BOOT_IMPORTS });
C.sync();
ok("Unindent started", plugin.started);
const fence = "```";
const wrap = code => "before " + fence + "js\n" + code + fence + " after";
const through = (method, content) => {
    const input = JSON.stringify({ content, tts: false, nonce: "7" });
    const output = method === "send"
        ? C.http("req:POST /channels/:id/messages", "/channels/1/messages", 0, input)
        : C.http("req:PATCH /channels/:id/messages/:id", "/channels/1/messages/7", 0, input);
    return JSON.parse(output || input).content;
};
for (const method of ["send", "edit"]) {
    check(method + " keeps relative indentation and blank lines", through(method, wrap("    a\n\n      b\n")), wrap("a\n\n  b\n"));
    check(method + " keeps inline code", through(method, fence + "  inline  " + fence), fence + "  inline  " + fence);
    check(method + " accepts a closing fence on the last code line", through(method, wrap("    a\n      b")), wrap("a\n  b"));
    check(method + " keeps an empty fence empty", through(method, wrap("")), wrap(""));
    check(method + " expands tabs before measuring the common indent", through(method, wrap("\ta\n\t  b\n")), wrap("a\n  b\n"));
    const windows = code => fence + "js\r\n" + code + fence + " after";
    check(method + " preserves CRLF", through(method, windows("  a\r\n    b\r\n")), windows("a\r\n  b\r\n"));
    check(method + " an incomplete block stays untouched", through(method, fence + "js\n  a\n"), fence + "js\n  a\n");
    check(method + " no common indent", through(method, wrap("a\n    b\n")), wrap("a\n    b\n"));
    check(method + " an indented closing fence stays on its own line", through(method, wrap("  a\n  ")), wrap("a\n"));
    const amended = through(method, wrap("   code"));
    check(method + " another pass does not add blank lines", through(method, amended), amended);
    check(method + " each block is independent", through(method, wrap("    a\n") + wrap("  b\n")), wrap("a\n") + wrap("b\n"));
}
done();

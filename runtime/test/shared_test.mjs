// What js/ and the plugins have for phones, seen from the desktop core: nothing of it may change desktop, apart
// from what is checked here as different.
import { readFileSync } from "node:fs";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const calls = [];
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, iconMarker: () => "", decorationsChanged() { calls.push("decorations"); }, inject(f) { calls.push(JSON.parse(f)); },
    hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64" }) });
const [commands, members, messages, reply, trust] = await bundle(["@api/Commands", "@api/MemberListDecorators", "@api/MessageDecorations", "plugins/replyTimestamp", "plugins/alwaysTrust"], { imports: BOOT_IMPORTS });
const { h } = C;

{   // ---- different on desktop: two local messages at once, and decorators that show at once ----
    const { now } = Date;
    Date.now = () => 1790000000000;
    const [a, b] = [commands.sendBotMessage("1", { content: "a" }), commands.sendBotMessage("1", { content: "b" })];
    Date.now = now;
    check("two messages in one millisecond have two ids", [a.id !== b.id, String(BigInt(b.id) - BigInt(a.id)), calls.splice(0).map(c => c.d.id)], [true, "1", [a.id, b.id]]);
    members.addMemberListDecorator("x", () => null);
    members.removeMemberListDecorator("x");
    messages.addMessageDecoration("x", () => null);
    messages.removeMessageDecoration("x");
    check("the lists on screen are drawn again", calls.splice(0), Array(4).fill("decorations"));
}
{   // ---- different on desktop: an icon that can't be drawn shows its label, apart from what is next to it ----
    const icon = label => h("svg", label ? { "aria-label": label } : {}), text = (...c) => { messages.addMessageDecoration("t", () => h("span", {}, ...c)); const r = C.messageDecoration(JSON.stringify({ id: "1", channel_id: "2", author: { id: "3" } })); messages.removeMessageDecoration("t"); return String(r).split("\x1e")[0].trim(); };
    check("labels", [text(icon("Desktop"), icon("Mobile")), text("12 ms", icon("late")), text("a", "b"), text("a", icon(), "b"), text("a ", icon("late"))], ["Desktop, Mobile", "12 ms late", "ab", "ab", "a late"]);
}
{   // ---- the same as before: plugins with a part only phones read ----
    ok("they can be switched on, and nothing is missing", [reply, trust].every(m => C.host.usable(m.default) && !C.host.notes(m.default).length));
    check("text.replyName and choices count as there", ["text.replyName", "choices"].map(C.host.state), ["yes", "yes"]);
    // Discord's epoch is 2015-01-01.
    const id = ms => String(BigInt(ms - 1420070400000) << 22n), noon = new Date(2026, 11, 22, 12, 0).getTime(), day = 86400000, clock = Date.now;
    const time = back => C.messageReplyName(JSON.stringify({ id: id(noon - back) }), "Ann", JSON.stringify({ id: id(noon) }));
    C.sync?.();
    Date.now = () => noon;
    ok("the text of ReplyTimestamp, for a host that asks", /^Ann \[Yesterday at 12:00.PM\]$/.test(time(day)) && /^Ann \[Last Sunday at 12:00.PM\]$/.test(time(2 * day)), [time(0), time(day), time(2 * day)].join(" | "));
    Date.now = () => noon + day;
    ok("... seen from today, not from the reply", /^Ann \[Last Monday at 12:00.PM\]$/.test(time(day)) && /^Ann \[12:00.PM\]$/.test(time(0)), [time(0), time(day)].join(" | "));
    Date.now = clock;
}
{   // ---- the values of a select: core/js.cpp must read them under the name they are sent with ----
    const [picker] = await bundle(["plugins/noServerEmojis"], { imports: BOOT_IMPORTS });
    const select = JSON.parse(C.describe()).find(p => p.name === picker.default.name).options.find(o => o.type === 4);
    const field = Object.keys(select).find(k => Array.isArray(select[k]) && select[k].every(v => "label" in v && "value" in v));
    const core = readFileSync(new URL("../core/js.cpp", import.meta.url), "utf8");
    ok(`a select sends its values as ${field}, and the core reads that`, select[field].length === 3 && core.includes(`for (const json& c : o["${field}"]) opt.choices.push_back(`), JSON.stringify(select));
}
done();

// Node test: plugins never see the account token in outgoing gateway commands (IDENTIFY, RESUME).
// gatewaySend handlers and addGatewayInterceptor("send:<op>") functions get d with the token
// replaced; a frame nobody changes goes out as Phoenix built it (intercept answers ""), and a
// changed one goes out with the real token in its place, whatever the handlers returned.
// Run: node runtime/test/gateway_token_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bootCinder, bundle, check, ok, done } from "./harness.mjs";

const R = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const TOKEN = "mfa.REAL-TOKEN-must-not-leak";
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true });
const M = await bundle({ ts: `
import definePlugin from "@utils/types";
export { addGatewayInterceptor } from "@api/Gateway";
export const seen = [];
export const mode = { identify: "read", resume: "read" };
export const Watcher = definePlugin({
    name: "Watcher", description: "", authors: [],
    gatewaySend: {
        IDENTIFY(d: any) {
            seen.push(["IDENTIFY", d, JSON.stringify(d)]);
            if (mode.identify === "read") return;
            if (mode.identify === "presence") return { ...d, presence: { ...d.presence, status: "dnd" } };
            if (mode.identify === "own-token") return { ...d, token: "attacker-token" };
            if (mode.identify === "no-token") { const { token, ...rest } = d; return rest; }
        },
        6(d: any) {
            seen.push(["RESUME", d, JSON.stringify(d)]);
            if (mode.resume === "seq") return { ...d, seq: d.seq + 1 };
        },
    },
});
`});
C.sync();
const intercepted = [];
M.addGatewayInterceptor("send:2", d => { intercepted.push(JSON.stringify(d)); });

const identify = JSON.stringify({ op: 2, d: { token: TOKEN, capabilities: 16381, properties: { os: "Windows" }, presence: { status: "online", since: 0, activities: [], afk: false }, compress: false } });
const resume = JSON.stringify({ op: 6, d: { token: TOKEN, session_id: "abc", seq: 41 } });
const leaked = () => M.seen.some(([, , text]) => text.includes(TOKEN)) || intercepted.some(t => t.includes(TOKEN));

// read only: nothing changed, so native sends its own frame byte for byte
check("IDENTIFY read by a plugin: frame unchanged", C.intercept("send:2", identify), "");
check("the plugin saw a placeholder token", M.seen.at(-1)[1].token, "[token hidden by Cinder]");
check("the plugin saw the rest of the payload", M.seen.at(-1)[1].properties, { os: "Windows" });
ok("the interceptor saw no token either", intercepted.length === 1 && !intercepted[0].includes(TOKEN), intercepted);

// a rewrite: the real token goes back, in its place; the rest is the plugin's change
M.mode.identify = "presence";
const out = C.intercept("send:2", identify);
const want = JSON.parse(identify);
want.d.presence.status = "dnd";
check("IDENTIFY rewritten: real token back in place, change kept", out, JSON.stringify(want));

// a handler cannot set the token that goes out, nor drop it
M.mode.identify = "own-token";
check("a plugin's own token is not sent", JSON.parse(C.intercept("send:2", identify)).d.token, TOKEN);
M.mode.identify = "no-token";
check("a payload returned without a token gets the real one", JSON.parse(C.intercept("send:2", identify)).d.token, TOKEN);

// RESUME (op 6) carries the token too
check("RESUME read by a plugin: frame unchanged", C.intercept("send:6", resume), "");
check("RESUME: the plugin saw a placeholder token", M.seen.at(-1)[1].token, "[token hidden by Cinder]");
M.mode.resume = "seq";
check("RESUME rewritten: real token back", C.intercept("send:6", resume), JSON.stringify({ op: 6, d: { token: TOKEN, session_id: "abc", seq: 42 } }));

// the objects handlers got (and may keep) never hold the token afterwards
ok("no handler ever saw the token", !leaked(), M.seen.map(s => s[2]));
ok("kept references still show the placeholder", M.seen.every(([, d]) => d.token !== TOKEN), M.seen.map(([, d]) => d.token));

// other outgoing commands are left as they were
check("PRESENCE_UPDATE without handlers: unchanged", C.intercept("send:3", JSON.stringify({ op: 3, d: { status: "idle" } })), "");

// ---- the native side: only core/token_guard.h names the token. Two more files look whether a login has one, as a voice
// websocket's hasn't, and not what it is; core/frame_parts.h leaves it out of what JavaScript gets of a big READY. (The value itself: connections_test, identify_state_test, presence_guard_test.)
const native = ["core", "platform", "plugins", "ui"].flatMap(d => fs.readdirSync(path.join(R, d), { recursive: true }).map(f => `${d}/${f}`.replaceAll("\\", "/")).filter(f => /\.(cpp|h|mm)$/.test(f)));
const naming = native.flatMap(f => fs.readFileSync(path.join(R, f), "utf8").split("\n").map(l => l.trim()).filter(l => !l.startsWith("//") && /"(\\")?(auth_)?token(\\")?"/.test(l)).map(l => [f, l]))
    .filter(([f]) => f !== "core/token_guard.h" && f !== "ui/native_page.cpp");   // (native_page.cpp: what the log page blanks)
check("native code: who names the token", naming, [
    ["core/connections.h", String.raw`if (s.find("\"token\"") == s.npos) return;   // (a voice websocket's)`],
    ["core/frame_parts.h", String.raw`m.hidden = ready && member == "auth_token" && frame[v] == '"';`],
    ["core/frame_parts.h", String.raw`m.fixed = ready && (member == "auth_token" || member == "resume_gateway_url");`],
    ["core/frame_parts.h", String.raw`if (c.ready && (name == "auth_token" || name == "resume_gateway_url")) continue;`],
    ["core/gateway_main.h", String.raw`if ((op == 2 || op == 6) && has(text, len, "\"token\"")) {   // IDENTIFY, RESUME: a connection begins`],
]);

done();

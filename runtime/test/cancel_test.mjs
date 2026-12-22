// Node test: cancelling a message (docs/host-contract.md "Cancelling"). A pre-send or pre-edit
// listener that returns { cancel: true } stops the message where the host can stop a request: the
// answer is CANCEL and the listeners after it aren't asked. The desktop core can't stop one
// (core/http.cpp only replaces the body): there the message is sent exactly as typed, without any
// listener's changes (those before the one that cancelled included, and its own), and logged.
// Run: node runtime/test/cancel_test.mjs (needs npm install in runtime/tools).
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const SEND = "req:POST /channels/:id/messages", EDIT = "req:PATCH /channels/:id/messages/:id";
const body = content => JSON.stringify({ content, tts: false, nonce: "1" });
const sent = text => text === "" ? "(unchanged)" : text === "CANCEL" ? "CANCEL" : JSON.parse(text).content;

async function boot(hostInfo) {
    const logs = [];
    const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, log: (l, t) => logs.push([l, t]), ...(hostInfo ? { hostInfo } : {}) });
    const asked = [];
    // Early changes every message before Stopper sees it; Stopper changes it too before it cancels.
    const { A, B, Raw } = await bundle({ ts: `
        import definePlugin from "@utils/types";
        export const E = definePlugin({ name: "Early", description: "d", authors: [],
            onBeforeMessageSend(_, m) { m.content += " [E]"; },
            onBeforeMessageEdit(_, __, m) { m.content += " [E]"; } });
        export const A = definePlugin({ name: "Stopper", description: "d", authors: [],
            onBeforeMessageSend(_, m) { globalThis.asked.push("Stopper"); if (m.content.includes("stop")) { m.content += " [half]"; return { cancel: true }; } m.content += " [A]"; },
            onBeforeMessageEdit(_, __, m) { globalThis.asked.push("Stopper edit"); if (m.content.includes("stop")) { m.content += " [half]"; return { cancel: true }; } } });
        export const B = definePlugin({ name: "Changer", description: "d", authors: [],
            onBeforeMessageSend(_, m) { globalThis.asked.push("Changer"); m.content += " [B]"; },
            onBeforeMessageEdit(_, __, m) { globalThis.asked.push("Changer edit"); m.content += " [B]"; } });
        export const Raw = definePlugin({ name: "RawStop", description: "d", authors: [],
            httpRequest: { "POST /channels/:id/typing"() { return globalThis.__cinder.CANCEL; } },
            httpResponse: { "GET /users/@me"() { return globalThis.__cinder.CANCEL; } } });
    ` }, { imports: BOOT_IMPORTS });
    globalThis.asked = asked;
    C.sync();
    return { C, logs, asked };
}

// ---- a host that can stop a request (it lists its features) ------------------------------------
{
    const { C, asked, logs } = await boot(() => JSON.stringify({ contract: 1, platform: "ios", client: "react-native",
        features: { "message.send": "yes", "http.request": "yes", "gateway.rewrite": "yes", "gateway.events": "yes" } }));
    check("full host: a message nobody cancels is changed", sent(C.http(SEND, "/channels/1/messages", 0, body("hi"))), "hi [E] [A] [B]");
    asked.length = 0;
    check("full host: cancelled: CANCEL", C.http(SEND, "/channels/1/messages", 0, body("please stop")), "CANCEL");
    check("full host: the listeners after the one that cancelled aren't asked", asked, ["Stopper"]);
    asked.length = 0;
    check("full host: an edit cancelled too", C.http(EDIT, "/channels/1/messages/2", 0, body("stop that")), "CANCEL");
    check("full host: ... nobody asked after it", asked, ["Stopper edit"]);
    check("full host: an http handler's CANCEL", C.http("req:POST /channels/:id/typing", "/channels/1/typing", 0, ""), "CANCEL");
    check("full host: nothing logged as a warning", logs.filter(([l]) => l === "warn" || l === "error"), []);
    check("full host: a response can't be cancelled: left as it is", C.http("res:GET /users/@me", "/users/@me", 200, "{}"), "");
    check("full host: ... and that is said", logs.filter(([l]) => l === "warn").map(([, t]) => t),
        ["[RawStop] http res:GET /users/@me: a response can't be cancelled; left as it is"]);
}

// ---- the desktop core: it can't stop a request ---------------------------------------------------
{
    const { C, asked, logs } = await boot();
    asked.length = 0;
    check("desktop: a message nobody cancels is changed", sent(C.http(SEND, "/channels/1/messages", 0, body("hi"))), "hi [E] [A] [B]");
    asked.length = 0;
    // (what the ones before the canceller did stays: a protecting plugin's change must never be lost
    // to a cancel the host can't carry out; the canceller's own unfinished change is dropped)
    check("desktop: cancelled: sent with the changes made before it, not the canceller's (not half changed)", sent(C.http(SEND, "/channels/1/messages", 0, body("please stop"))), "please stop [E]");
    check("desktop: cancelling is final: the listeners after it aren't asked", asked, ["Stopper"]);
    check("desktop: and it says why", logs.filter(([l]) => l === "warn").map(([, t]) => t),
        ["[interceptor] http req:POST /channels/:id/messages: cancelled, but this host can't stop a request yet; sent with the changes made before the cancel"]);
    check("desktop: an edit cancelled: the same", sent(C.http(EDIT, "/channels/1/messages/2", 0, body("stop that"))), "stop that [E]");
    logs.length = 0;
    check("desktop: an http handler's CANCEL leaves the body", C.http("req:POST /channels/:id/typing", "/channels/1/typing", 0, ""), "");
    check("desktop: ... and says so", logs.filter(([l]) => l === "warn").map(([, t]) => t),
        ["[RawStop] http req:POST /channels/:id/typing: cancelled, but this host can't stop a request yet; sent with the changes made before the cancel"]);
}

done();

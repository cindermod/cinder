// Builds the example for this test only, from this folder.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { check, done } from "../../runtime/test/harness.mjs";
import { startPhone } from "../../runtime/test/phone.mjs";

const directory = path => fileURLToPath(new URL(path, import.meta.url));
const folder = relative(directory("../../runtime/plugins/"), directory("./")).replaceAll("\\", "/");
const phone = await startPhone({
    plugins: [folder],
    settings: { DraftPrefix: { addPrefix: true, label: "Question" } },
    client: ["message.send"],
});
const draft = { kind: "send", channelId: "1", body: { content: "ready?" } };
check("starts without a menu", phone.status("DraftPrefix").started, true);
check("phone bridge returns the edit", phone.client.from("message.send", "message", draft)?.body?.content, "[Question] ready?");
phone.client.state("message.send", "missing");
check("stops when sending becomes unavailable", phone.status("DraftPrefix").started, false);
phone.client.state("message.send", "yes");
check("saved choice survives recovery", phone.client.from("message.send", "message", draft)?.body?.content, "[Question] ready?");
done();

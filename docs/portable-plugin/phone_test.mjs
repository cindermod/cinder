// Run on a checkout containing the phone harness. Register the example for this test
// process only, leaving the built-in plugin catalog and the user's checkout alone.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { check, done } from "../../runtime/test/harness.mjs";
import { startPhone } from "../../runtime/test/phone.mjs";
import { plugins } from "../../runtime/host/build.mjs";

const directory = path => fileURLToPath(new URL(path, import.meta.url));
const folder = relative(directory("../../runtime/plugins/"), directory("./")).replaceAll("\\", "/");
plugins[folder] = { verdict: "as-is", needs: ["message.send"], also: ["menu.message"] };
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

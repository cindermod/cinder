// Phone checkout only. Run node runtime/test/upsideDownText_phone_trial.mjs after applying this port.
// Use the fake phone with synthetic messages only.
import { startPhone } from "./phone.mjs";
import { check, done } from "./harness.mjs";

const name = "UpsideDownText";
const feature = "message.send";
for (const options of [{}, { flipEdits: true }, { flipEdits: true, flipMessages: false }]) {
    const p = await startPhone({ plugins: ["upsideDownText"], settings: { [name]: options }, client: [feature] });
    const [meta] = p.info.plugins;
    const label = JSON.stringify(options);
    const ask = kind => p.client.from(feature, "message", {
        kind, channelId: "1", ...(kind === "edit" ? { messageId: "2" } : {}), body: { content: "abc" }
    })?.body?.content ?? "abc";
    const sent = options.flipMessages === false ? "abc" : "ɔqɐ";
    check("metadata " + label, [meta.authors, meta.enabledByDefault, meta.needs], [["smokeygigabit"], false, [feature]]);
    check("defaults " + label, meta.options.map(o => [o.key, o.default]), [["flipMessages", true], ["flipEdits", false]]);
    p.client.state(feature, "yes");
    check("ready " + label, [p.status(name).started, ask("send"), ask("edit")], [true, sent, options.flipEdits ? sent : "abc"]);
    p.client.state(feature, "missing");
    check("unavailable " + label, [p.status(name).started, p.status(name).missing, ask("send")], [false, [feature], "abc"]);
    p.client.state(feature, "yes");
    check("restored " + label, [p.status(name).started, ask("send")], [true, sent]);
}
done();

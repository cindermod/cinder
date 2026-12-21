// platform/ios/Loader/host.js against a small copy of React Native's module system (Metro).
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../platform/ios/Loader/host.js", import.meta.url), "utf8");

function start({ transform = () => null, factories, bridge = {} }) {
    const calls = { ready: [], failed: [], opened: 0, transform: [], count: {} };
    const ctx = vm.createContext({});
    ctx.__cinderHost = {
        transform: transform && function (text, channel) { calls.transform.push([text, channel]); return transform(text); },
        openSettings() { calls.opened++; },
        ready(part) { calls.ready.push(part); },
        count(what) { calls.count[what] = (calls.count[what] || 0) + 1; },
        failed(why) { calls.failed.push(why); },
        ...bridge
    };
    vm.runInContext(source, ctx);
    assert.equal(ctx.__cinderHost, undefined, "the bridge stays private");
    ctx.factories = factories;
    vm.runInContext(`
        const modules = new Map();
        globalThis.__d = function (factory, id, deps) { if (!modules.has(id)) modules.set(id, { factory, deps }); };
        globalThis.__r = function (id) {
            const m = modules.get(id);
            if (!m.module) {
                m.module = { exports: {} };
                m.factory(globalThis, __r, x => __r(x).default, __r, m.module, m.module.exports, m.deps);
            }
            return m.module.exports;
        };
        for (const [id, f] of Object.entries(factories)) __d(f, id, f.deps || []);
    `, ctx);
    return { r: ctx.__r, calls, ctx };
}

const sent = [];
const factories = () => ({
    config(g, r, d, a, module, exports) {
        exports.SETTING_RENDERER_CONFIG = Object.freeze({ ACCOUNT: { type: "route" }, ADVANCED: { IconComponent: "icon" } });
    },
    lists(g, r, d, a, module, exports) {
        exports.createPressable = x => ({ type: "pressable", ...x });
        exports.createList = x => ({ type: "list", ...x });
    },
    messages(g, r, d, a, module, exports) {
        exports.default = {
            _sendMessage(...args) { return ["inner", ...args]; },
            sendMessage(...args) { sent.push(["send", ...args]); return this === exports.default; },
            editMessage(...args) { sent.push(["edit", ...args]); },
            getSendMessageOptions() {}
        };
    },
    composer: Object.assign(function (g, r, d, a, module, exports) {
        exports.chatInputHandleSendText = () => {};
    }, { deps: ["lists", "messages"] }),
    // Discord's translation tables: a function for every name, own properties included.
    translations(g, r, d, a, module, exports) {
        const any = () => () => [];
        exports.default = new Proxy({}, {
            get: any,
            has: () => true,
            getOwnPropertyDescriptor: () => ({ value: any(), writable: true, enumerable: true, configurable: true })
        });
    },
    lazy(g, r, d, a, module, exports) {
        Object.defineProperty(exports, "default", { get() { throw Error("must not be read"); }, enumerable: true });
    },
    replaced(g, r, d, a, module) { module.exports = null; },
    throws() { throw Error("discord's own error"); }
});
const overview = () => ({ sections: [{ label: "Account Settings", settings: ["ACCOUNT"] }, { settings: ["LOGOUT"] }] });

{
    const { r, calls, ctx } = start({ transform: t => t.replace("/brb", "be right back"), factories: factories() });
    assert.equal(Object.getOwnPropertyDescriptor(ctx, "__d").get, undefined, "__d is a plain function afterwards");
    r("lazy"); r("replaced");
    r("translations");
    assert.deepEqual(calls.ready, [], "a table that has every name is not the module we look for");
    r("composer");
    assert.throws(() => r("throws"), /discord's own error/);

    // The overview without a registered row must not get a section that can't be drawn.
    const { createList } = r("lists");
    assert.equal(createList(overview()).sections.length, 2);

    const config = r("config").SETTING_RENDERER_CONFIG;
    assert.ok(Object.isFrozen(config));
    assert.deepEqual(Object.keys(config), ["ACCOUNT", "ADVANCED", "CINDER"]);
    assert.equal(config.CINDER.useTitle(), "Cinder");
    assert.equal(config.CINDER.IconComponent, "icon");
    config.CINDER.onPress();
    assert.equal(calls.opened, 1);

    const list = createList(overview());
    assert.equal(list.type, "list");
    assert.deepEqual(JSON.parse(JSON.stringify(list.sections[0])), { label: "Cinder", settings: ["CINDER"] });
    assert.equal(list.sections.length, 3);
    assert.equal(createList({ sections: [{ settings: ["ACCOUNT"] }] }).sections.length, 1, "other pages stay as they are");
    assert.equal(createList({ sections: [{ settings: undefined }, null] }).sections.length, 2);
    assert.equal(createList({}).sections, undefined);

    const actions = r("messages").default, options = { nonce: 1 };
    const original = { content: "/brb soon", tts: false };
    assert.equal(actions.sendMessage("1", original, undefined, options), true, "keeps this");
    const [, channel, message, wait, passed] = sent.pop();
    assert.equal(channel, "1");
    assert.deepEqual({ ...message }, { content: "be right back soon", tts: false });
    assert.equal(wait, undefined);
    assert.equal(passed, options);
    assert.equal(original.content, "/brb soon", "Discord's own object is not changed");
    actions.editMessage("1", "2", { content: "/brb" });
    assert.equal(sent.pop()[3].content, "be right back");
    assert.deepEqual(calls.transform, [["/brb soon", "1"], ["/brb", "1"]]);

    // Nothing to change: the same object goes through. No text: the plugins aren't asked.
    const plain = { content: "hello" };
    actions.sendMessage("1", plain);
    assert.equal(sent.pop()[2], plain);
    actions.sendMessage("1", { content: "" });
    actions.editMessage("1", "2", undefined);
    assert.equal(calls.transform.length, 3);

    assert.deepEqual(calls.count, { send: 3, edit: 2 });
    assert.deepEqual([...actions._sendMessage("1", plain)], ["inner", "1", plain], "counted, not changed");
    assert.equal(calls.count.inner, 1);
    assert.equal(calls.transform.length, 3);

    assert.deepEqual(calls.ready.sort(), ["composer", "messages", "section", "setting"]);
    assert.deepEqual(calls.failed, []);
}
{
    // Plugins off or failing (null): messages are sent as written.
    const { r } = start({ factories: factories() });
    r("messages").default.sendMessage("1", { content: "/brb" });
    assert.equal(sent.pop()[2].content, "/brb");
}
{
    // Discord 359.0 as its bytecode has it: the first message to someone makes the channel and then
    // calls sendMessage again with the same message; a retry sends the stored text in a new object.
    const wire = [];
    const discord = {
        messages(g, r, d, a, module, exports) {
            const actions = exports.default = {
                async sendMessage(channel, message, wait = true, options = {}) {
                    if (channel === "placeholder") return actions.sendMessage("2", message, wait, options);
                    return actions._sendMessage(channel, message, options);
                },
                _sendMessage(channel, message, options) { wire.push([channel, message.content, options.location]); },
                editMessage(channel, id, message) { wire.push(["edit", message.content]); },
                getSendMessageOptions() {}
            };
        }
    };
    const { r, calls } = start({ transform: t => t.replace("omw", "omw home"), factories: discord });
    const actions = r("messages").default, typed = { location: "chat_input" };
    await actions.sendMessage("1", { content: "omw" }, undefined, typed);
    await actions.sendMessage("placeholder", { content: "omw" }, undefined, typed);
    assert.deepEqual(wire.splice(0), [["1", "omw home", "chat_input"], ["2", "omw home", "chat_input"]], "changed once");
    assert.equal(calls.transform.length, 2);
    const unchanged = { content: "hello" };
    await actions.sendMessage("placeholder", unchanged, undefined, typed);
    assert.equal(calls.transform.length, 3, "a message the plugins left alone isn't asked about twice either");
    wire.length = 0;

    await actions.sendMessage("1", { content: "omw home" }, undefined, { location: "explicit_retry" });
    await actions.sendMessage("1", { content: "https://tenor.com/omw" }, undefined, { location: "gif_reply" });
    assert.deepEqual(wire.splice(0).map(x => x[1]), ["omw home", "https://tenor.com/omw"], "retries and GIF links stay as they are");
    for (const location of ["thread_creation", "a place of the future", undefined]) await actions.sendMessage("1", { content: "omw" }, undefined, { location });
    await actions.sendMessage("1", { content: "omw" });
    assert.deepEqual(wire.splice(0).map(x => x[1]), Array(4).fill("omw home"), "typed anywhere else");
    actions.editMessage("1", "2", { content: "omw" }, "more");
    assert.deepEqual(wire.splice(0), [["edit", "omw home"]]);
    // Only sendMessage and editMessage change text; what other code hands to the inner one is not typed.
    actions._sendMessage("1", { content: "omw" }, {});
    assert.deepEqual(wire.splice(0).map(x => x[1]), ["omw"]);
}
{
    // Whatever breaks in the bridge, the message goes out and Discord's modules load.
    const broken = () => { throw Error("bridge"); };
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => ["m" + i, () => {}]));
    const { r } = start({ factories: { ...factories(), ...many }, bridge: { transform: broken, count: broken, ready: broken, failed: broken } });
    for (const id in many) r(id);
    r("config"); r("lists");
    r("messages").default.sendMessage("1", { content: "/brb" }, undefined, { nonce: 1 });
    assert.deepEqual({ ...sent.pop()[2] }, { content: "/brb" });
    r("messages").default.editMessage("1", "2", { content: "/brb" }, "extra");
    assert.deepEqual(sent.pop().slice(3).map(x => x.content || x), ["/brb", "extra"], "all arguments arrive");
}
{
    // Something that only looks like the message module loads first, and the message box does not use it.
    const look = { decoy: factories().messages, ...factories() };
    const { r, calls } = start({ transform: t => t.replace("/brb", "back"), factories: look });
    r("decoy");
    r("composer");
    assert.deepEqual(calls.ready, ["messages"], "not confirmed by a module the message box doesn't use");
    r("messages").default.sendMessage("1", { content: "/brb" });
    assert.equal(sent.pop()[2].content, "back");
    assert.deepEqual(calls.ready, ["messages", "composer"]);
    // Confirmed: nothing else is hooked from here on.
    const late = start({ transform: () => "X", factories: { ...factories(), late: factories().messages } });
    late.r("messages"); late.r("composer");
    late.r("late").default.sendMessage("1", { content: "hello" });
    assert.equal(sent.pop()[2].content, "hello");
}
{
    // Message changes switched off: the settings are still there, messages are not touched.
    const { r, calls } = start({ transform: null, factories: factories() });
    for (const id of ["config", "lists", "messages", "composer"]) r(id);
    r("messages").default.sendMessage("1", { content: "/brb" });
    assert.equal(sent.pop()[2].content, "/brb");
    assert.deepEqual([calls.ready, calls.count], [["setting", "section"], {}]);
}
{
    // A module that can't be looked at is reported, and it still loads.
    const odd = { odd(g, r, d, a, module, exports) {
        exports.default = new Proxy({}, { getOwnPropertyDescriptor() { throw Error("no looking"); } });
        exports.works = true;
    } };
    const { r, calls } = start({ factories: odd });
    assert.equal(r("odd").works, true);
    assert.deepEqual(calls.failed, ["no looking"]);
}
{
    // "running" comes once, after Discord has loaded a good number of modules.
    const many = Object.fromEntries(Array.from({ length: 205 }, (_, i) => ["m" + i, () => {}]));
    const { r, calls } = start({ factories: many });
    for (let i = 0; i < 199; i++) r("m" + i);
    assert.deepEqual(calls.ready, []);
    for (let i = 199; i < 205; i++) r("m" + i);
    assert.deepEqual(calls.ready, ["running"]);
}
{
    // Without the bridge the script leaves the page alone.
    const ctx = vm.createContext({});
    vm.runInContext(source, ctx);
    assert.equal(Object.getOwnPropertyDescriptor(ctx, "__d"), undefined);
}
console.log("ios host ok");

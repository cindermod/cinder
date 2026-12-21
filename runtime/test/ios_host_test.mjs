// platform/ios/Loader/host.js against a small copy of React Native's module system (Metro).
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../platform/ios/Loader/host.js", import.meta.url), "utf8");

function start({ transform = () => null, factories }) {
    const calls = { ready: [], failed: [], opened: 0, transform: [], count: {} };
    const ctx = vm.createContext({});
    ctx.__cinderHost = {
        transform(text, channel) { calls.transform.push([text, channel]); return transform(text); },
        openSettings() { calls.opened++; },
        ready(part) { calls.ready.push(part); },
        count(what) { calls.count[what] = (calls.count[what] || 0) + 1; },
        failed(why) { calls.failed.push(why); }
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
    // Without the bridge the script leaves the page alone.
    const ctx = vm.createContext({});
    vm.runInContext(source, ctx);
    assert.equal(Object.getOwnPropertyDescriptor(ctx, "__d"), undefined);
}
console.log("ios host ok");

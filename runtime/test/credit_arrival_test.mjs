// A lookup may finish just before sign-in becomes uncertain. Hold its final callback
// separately from the REST queue so the test does not depend on microtask timing.
import { bundle, check, done } from "./harness.mjs";

const id = "100000000000000001";
let now = 0, generation = 0, certain = true, calls = 0, scheduled = 0;
let provider, answer, refuse;
globalThis.__native = { now: () => now };
const C = globalThis.__cinder = {
    unowned: fn => fn,
    accountCertain: () => certain,
    accountGeneration: () => generation,
    h: (_, props) => props,
    uiSchedule: () => scheduled++,
};
globalThis.creditStubs = {
    addSlotProvider: fn => { provider = fn; },
    fetchUser: () => {
        calls++;
        return new Promise((resolve, reject) => { answer = resolve; refuse = reject; });
    },
};
await bundle("cinder/credits", { plugins: [{
    name: "credit-stubs",
    setup(build) {
        build.onResolve({ filter: /^(cinder\/(stores|userLook|ui)|@components\/UserLook)$/ }, () => ({ path: "mock", namespace: "credit" }));
        build.onLoad({ filter: /.*/, namespace: "credit" }, () => ({ contents: `
            export const { addSlotProvider, fetchUser } = globalThis.creditStubs;
            export const UserStore = { getUser: () => undefined };
            export const UserAvatar = null, StyledName = null;
            export function removeSlotProvider() {}
        ` }));
    },
}] });

const settle = () => new Promise(resolve => setImmediate(resolve));
const show = () => provider().get("credit:0:name")?.().user.username;
C.prepareCredits(id);
show();
certain = false;
answer({ id, username: "late" });
await settle();
now += 61_000;
check("no display or retry while uncertain", [show(), scheduled, calls], [undefined, 0, 1]);
certain = true;
check("retry after confirmation, without displaying the discarded reply", [show(), calls], [undefined, 2]);
answer({ id, username: "fresh" });
await settle();
check("only the confirmed answer appears", [show(), scheduled], ["fresh", 1]);

generation++;
show();
refuse({ status: 403 });
await settle();
now += 601_000;
check("a refusal stays final", [show(), calls], [undefined, 3]);
generation++;
show();
generation++;
answer({ id, username: "obsolete" });
await settle();
check("a switch discards the old reply", [show(), scheduled, calls], [undefined, 1, 5]);
for (let i = 0; i < 2; i++) {
    certain = false;
    answer({ id, username: "uncertain" });
    await settle();
    certain = true;
    now += 61_000;
    check("at most one retry, pass " + (i + 1), [show(), calls], [undefined, 6]);
}
done();

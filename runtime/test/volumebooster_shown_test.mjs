// Node test: VolumeBooster keeps the volume that the menu's slider showed, as Phoenix itself syncs
// everything over 200% as 200 (plugins/volumeBooster/index.ts keepShown, sync.ts boostedIn).
// Run: node runtime/test/volumebooster_shown_test.mjs (needs npm install in runtime/tools).
import { check, done, ok } from "./harness.mjs";
import { client, entry, setting, around, U1, U2, T1, T2, T3, SELF } from "./volumebooster_env.mjs";

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
const people = (v1, at1, v2, at2) => around(entry(1, U1, setting(v1, at1)), entry(1, U2, setting(v2, at2)));
const user = id => ({ id, username: `n${id[0]}`, discriminator: "0", avatar: null });
async function started() {
    const c = await client();
    c.ready(SELF, people(200, T1, 200, T1));
    c.C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { user: user(U1), status: "online" } }));
    return c;
}
const kept = c => c.stored()?.[SELF] ?? {};

{
    const c = await started();
    c.menu(U1); clock += 3000;
    c.draws([360, 900], [200, 2500]);
    check("sent as Phoenix has it", c.patch(1, people(200, T2, 200, T1)), people(200, T2, 200, T1));
    await c.flush();
    check("the volume the slider showed is kept, for that user only", kept(c), { [`u:${U1}`]: { volume: 360, modifiedAt: String(T2) } });
    ok("logged without whose", c.logs.some(l => /kept here what the slider showed: 360%$/.test(l)) && !c.logs.some(l => l.includes(U1)));
    check("Discord's answer: put back", c.answer("PATCH", 1, people(200, T2, 200, T1)), people(360, T2, 200, T1));
    check("after a restart as well", c.ready(SELF, people(200, T2, 200, T1)), people(360, T2, 200, T1));
    clock += 60_000;
    c.draws([360, 60_900]);
    c.patch(1, people(200, T3, 200, T1));
    await c.flush();
    check("what was drawn before doesn't count for a later change", kept(c)[`u:${U1}`].modifiedAt, String(T2));
}
{
    const c = await started();
    c.menu(U1); clock += 2000; c.draws([300, 500]);
    c.menu(U2); clock += 2000; c.draws([450, 100], [300, 2500]);
    c.patch(1, people(200, T2, 200, T3));
    await c.flush();
    check("two menus before one sync: each its own", [kept(c)[`u:${U1}`]?.volume, kept(c)[`u:${U2}`]?.volume], [300, 450]);
}
{
    const c = await started();
    c.menu(U1); clock += 2000; c.draws([200, 100], [300, 140]);
    c.patch(1, people(200, T2, 200, T1));
    await c.flush();
    check("pulled up and back to 200: nothing kept", kept(c), {});
}
{
    const c = await started();
    c.menu(U1); clock += 2000; c.draws([360, 3000]);
    c.patch(1, people(200, T2, 200, T1));
    await c.flush();
    check("drawn before this menu was opened: nothing kept", kept(c), {});
    c.draws();
    c.patch(1, people(200, T3, 200, T1));
    await c.flush();
    check("nothing drawn (no native side): nothing kept", kept(c), {});
}
{
    const c = await started();
    c.menu(U1); clock += 2000; c.draws([360, 100]);
    c.patch(1, people(200, T2, 200, T1));
    c.menu(U1); clock += 2000; c.draws([360, 100]);
    c.update(people(200, T3, 200, T1), true);
    c.draws([360, 100]); clock += 100;
    c.draws([360, 200]);
    c.patch(1, people(200, T3, 200, T1));
    await c.flush();
    check("set to 200 on another device meanwhile: theirs stays", kept(c), {});
}
{
    const c = await started();
    c.menu(U1); clock += 2000; c.draws([360, 100], [200, 1900]);
    for (let i = 0; i < 8; i++) await c.flush();   // (the menu is looked at every 2 s)
    const seen = clock;
    check("at 200 before, nothing sent: kept up to now", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(seen), upTo: true });
    check("after a restart put back, as that entry's", c.ready(SELF, people(200, T2, 200, T1)), people(360, T2, 200, T1));
    await c.flush();
    check("from then on with its modified_at", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(T2) });
    c.draws(); clock += 1000; c.menu(U2); clock += 1000; c.menu(U1); clock += 1000; c.draws([283, 100], [360, 900]);
    c.menu(U2); c.draws();
    await c.flush();
    check("from 360 to 283: seen at the next menu", kept(c)[`u:${U1}`], { volume: 283, modifiedAt: String(T2) });
    c.menu(U1); clock += 2000; c.draws([200, 100], [283, 1900]);
    c.menu(U2); c.draws();
    await c.flush();
    check("back to 200: not kept any longer", kept(c), {});
}
{
    const c = await started();
    c.menu(U1); clock += 2000; c.draws([360, 100], [200, 1900]);
    c.menu(U2); c.draws();
    await c.flush();
    c.patch(1, people(200, T3, 200, T1));
    await c.flush();
    check("the sync for it comes later: its modified_at", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(T3) });
    check("changed on another device since: theirs", [c.update(people(200, clock + 9000, 200, T1)), (await c.flush(), kept(c))], [people(200, clock + 9000, 200, T1), {}]);
}
const { boostedIn } = (await client()).S;
check("a user who streams has two sliders in one frame", [
    boostedIn([[100, 5], [360, 5.5]]), boostedIn([[360, 5], [300, 5.5]]), boostedIn([[360, 5], [300, 5.5]], 300), boostedIn([[300, 5]], 300), boostedIn([]),
], [360, undefined, 360, 300, undefined]);
Date.now = realNow;
done();

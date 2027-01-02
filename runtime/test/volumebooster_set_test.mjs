// Node test: VolumeBooster keeps a volume over 200% as it was set with the menu's slider, as Phoenix
// itself syncs it as 200 (plugins/volumeBooster/index.ts look and settle). One kept for the wrong
// person, slider or account makes somebody suddenly louder, so many of these are about keeping nothing.
// Run: node runtime/test/volumebooster_set_test.mjs (needs npm install in runtime/tools).
import { check, done, ok } from "./harness.mjs";
import { client, entry, setting, around, U1, U2, T1, OTHER, SELF } from "./volumebooster_env.mjs";

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
const people = (v1, at1, v2, at2) => around(entry(1, U1, setting(v1, at1)), entry(1, U2, setting(v2, at2)));
const both = (voice, at1, stream, at2) => around(entry(1, U1, setting(voice, at1)), entry(2, U1, setting(stream, at2)));
const user = id => ({ id, username: `n${id[0]}`, discriminator: "0", avatar: null });
// READY, and the event after it, with which Cinder is sure whose login it is.
function login(c, account, proto) {
    const got = c.ready(account, proto);
    c.C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { user: user(U1), status: "online" } }));
    return got;
}
async function started(proto = people(200, T1, 200, T1)) {
    const c = await client();
    login(c, SELF, proto);
    clock += 10_000;
    return c;
}
const kept = (c, account = SELF) => c.stored()?.[account] ?? {};
const U = `u:${U1}`, S = `s:${U1}`;
const looked = async c => { for (let i = 0; i < 8; i++) await c.flush(); };   // (looked at every 2 s)

{
    const c = await started(), at = clock + 1000;
    c.menu(U1); clock += 3000; c.sets([U1, false, 360, 2000]);
    check("sent as Phoenix has it", c.patch(1, people(200, at, 200, T1)), people(200, at, 200, T1));
    await c.flush();
    check("kept as set, for that person only, with the entry's modified_at", kept(c), { [U]: { volume: 360, modifiedAt: String(at) } });
    ok("logged without whose", c.logs.some(l => /kept here as set: 360%$/.test(l)) && !c.logs.some(l => l.includes(U1)));
    check("Discord's answer: put back", c.answer("PATCH", 1, people(200, at, 200, T1)), people(360, at, 200, T1));
    check("after a restart as well", login(c, SELF, people(200, at, 200, T1)), people(360, at, 200, T1));
}
{
    const c = await started();
    c.menu(U1); clock += 3000; c.sets([U2, false, 450, 100], [U1, false, 300, 2500]);
    c.patch(1, people(200, clock - 2500, 200, clock - 100));
    await c.flush();
    check("two people before one sync: each their own", [kept(c)[U]?.volume, kept(c)[`u:${U2}`]?.volume], [300, 450]);
}

// Nothing is sent from 200 to more, or from one volume over 200 to another.
{
    const c = await started();
    c.menu(U1); clock += 2000; c.sets([U1, false, 360, 500]);
    await looked(c);
    check("at 200 before, nothing sent: kept up to then", kept(c)[U], { volume: 360, modifiedAt: String(clock - 500 + 250), upTo: true });
    check("an answer without an account in it: not put back from that", c.answer("PATCH", 1, people(200, T1, 200, T1)), people(200, T1, 200, T1));
    check("after a restart put back, as that entry's", login(c, SELF, people(200, T1 + 5, 200, T1)), people(360, T1 + 5, 200, T1));
    await c.flush();
    check("from then on with its modified_at", kept(c)[U], { volume: 360, modifiedAt: String(T1 + 5) });
    clock += 1000; c.menu(U1); clock += 1000; c.sets([U1, false, 283, 100]);
    c.menu(U2); await c.flush();
    check("from 360 to 283: seen at the next menu", kept(c)[U]?.volume, 283);
    clock += 1000; c.sets([U1, false, 200, 100]);
    c.menu(U2); await c.flush();
    check("exactly 200: stays 200, nothing kept", kept(c), {});
    check("also after a restart", login(c, SELF, people(200, T1 + 5, 200, T1)), people(200, T1 + 5, 200, T1));
}
{
    const c = await started(people(200, T1, 100, T1));
    c.menu(U1); clock += 2000; c.sets([U1, false, 360, 500]);
    c.menu(U2); await c.flush();
    const at = clock + 9000;
    check("set to 200 on another device since: theirs", c.update(people(200, at, 100, T1)), people(200, at, 100, T1));
    await c.flush();
    check("and no longer kept", kept(c), {});
}
{
    const c = await started(around());
    c.menu(U1); clock += 2000; c.sets([U1, false, 360, 500]);
    c.menu(U2); c.update(around()); await c.flush();
    check("no entry for them yet, another update comes first: still kept", kept(c)[U]?.volume, 360);
}

// Another account.
{
    const c = await started(), at = clock + 1000;
    c.menu(U1); clock += 2000; c.sets([U1, false, 360, 1000]);
    c.patch(1, people(200, at, 200, T1)); await c.flush();
    const first = { [U]: { volume: 360, modifiedAt: String(at) } };
    check("(kept for the first)", kept(c), first);
    clock += 1000; c.sets([U1, false, 380, 10]); clock += 10;   // set just before the switch, not looked at any more
    login(c, OTHER, people(200, T1, 100, T1));
    clock += 1000;
    c.menu(U2); await looked(c);
    c.patch(1, people(200, T1, 50, clock)); await c.flush();
    check("the other account: nothing of the first's", kept(c, OTHER), {});
    check("nor put back there", c.answer("PATCH", 1, people(200, T1, 50, clock)), people(200, T1, 50, clock));
    check("also when the same person is at 200 there by a later change", [c.patch(1, people(200, clock, 50, clock)), (await c.flush(), kept(c, OTHER))], [people(200, clock, 50, clock), {}]);
    check("the first's stays as it was", kept(c), first);
}

// The clock put forward after the switch: what the first account set still isn't the other's.
for (const jump of [0, 3600_000, -3600_000]) {
    const c = await started();
    c.menu(U1); clock += 500; c.sets([U1, false, 360, 100]);
    login(c, OTHER, people(200, T1, 100, T1));
    clock += 5000 + jump;
    c.menu(U2); await looked(c);
    c.patch(1, people(200, T1, 50, clock)); await c.flush();
    check(`clock changed by ${jump / 3600_000} h after the switch: nothing for the other account`, kept(c, OTHER), {});
    c.menu(U1); clock += 1000; c.sets([U1, false, 300, 100]); c.menu(U2); await c.flush();
    check("what is set there from then on is", kept(c, OTHER)[U]?.volume, 300);
}

// Phoenix has more than 200 itself once it was put back: it syncs that with the plugin off as well.
{
    const c = await started(), at = clock + 1000, over = people(360, at, 57, at + 5);
    await c.turn(false);
    check("off, nothing put back before: what is sent isn't touched", c.patch(1, over), over);
    await c.turn(true);
    c.menu(U1); clock += 2000; c.sets([U1, false, 360, 1000]);
    c.patch(1, people(200, at, 200, T1)); await c.flush();
    check("(after a restart put back)", login(c, SELF, people(200, at, 200, T1)), people(360, at, 200, T1));
    const count = () => c.C.httpInterceptors.get("req:PATCH /users/@me/settings-proto/:id")?.size ?? 0;
    c.flip(false);
    check("just switched off, stop() not run yet: nothing over 200 goes out", c.patch(1, over), people(200, at, 57, at + 5));
    await c.turn(false);
    check("turned off, then another person's volume changed: nothing over 200 goes out", c.patch(1, over), people(200, at, 57, at + 5));
    check("another settings proto isn't touched", c.patch(2, over), over);
    check("nor what comes in", c.update(people(200, at, 57, at + 5)), people(200, at, 57, at + 5));
    await c.flush();
    check("and nothing is kept while off", kept(c), {});
    await c.turn(true); await c.turn(false);
    check("on and off once more: the same", c.patch(1, over), people(200, at, 57, at + 5));
    login(c, SELF, people(200, at, 200, T1));
    check("one handler for it, however often", count(), 1);
    await c.turn(true);
    c.patch(1, over); await c.flush();
    check("on again: kept as usual", kept(c)[U]?.volume, 360);
}

// Set while another login begins (IDENTIFY sent, READY not in yet): it isn't sure whose it is.
{
    const c = await started();
    c.menu(U1); clock += 500;
    c.C.intercept("send:2", JSON.stringify({ op: 2, d: {} }));
    c.sets([U1, false, 360, 100]); c.menu(U2); await c.flush();
    login(c, OTHER, people(200, T1, 100, T1));
    c.menu(U2); await looked(c);
    check("set while another login begins: nothing kept, for neither", [kept(c, OTHER), kept(c)], [{}, {}]);
}

// A user who streams: two sliders in one menu.
{
    const c = await started(both(200, T1, 100, T1)), at = clock + 1000;
    c.menu(U1); clock += 2000; c.sets([U1, true, 360, 1000]);
    c.patch(1, both(200, T1, 200, at)); await looked(c);
    check("voice long at 200, stream set to 360: only the stream", kept(c), { [S]: { volume: 360, modifiedAt: String(at) } });
    check("after a restart", login(c, SELF, both(200, T1, 200, at)), both(200, T1, 360, at));
}
{
    const c = await started();
    c.menu(U1); clock += 2000;
    c.patch(1, people(200, clock, 200, T1)); await looked(c);
    check("nothing remembered (another build): nothing kept", kept(c), {});
}
Date.now = realNow;
done();

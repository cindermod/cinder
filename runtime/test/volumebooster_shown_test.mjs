// Node test: VolumeBooster keeps the volume that the menu's slider showed, as Phoenix itself syncs
// everything over 200% as 200 (plugins/volumeBooster/index.ts keepShown and note, sync.ts latestIn).
// A volume kept for the wrong person, slider or account makes somebody suddenly louder, so most of
// these are about keeping nothing.
// Run: node runtime/test/volumebooster_shown_test.mjs (needs npm install in runtime/tools).
import { check, done, ok } from "./harness.mjs";
import { client, entry, setting, around, U1, U2, T1, OTHER, SELF } from "./volumebooster_env.mjs";

const realNow = Date.now;
let clock = realNow();
Date.now = () => clock;
const people = (v1, at1, v2, at2) => around(entry(1, U1, setting(v1, at1)), entry(1, U2, setting(v2, at2)));
const both = (voice, at1, stream, at2) => around(entry(1, U1, setting(voice, at1)), entry(2, U1, setting(stream, at2)));
const user = id => ({ id, username: `n${id[0]}`, discriminator: "0", avatar: null });
const seen = c => c.C.flux("PRESENCE_UPDATE", JSON.stringify({ op: 0, t: "PRESENCE_UPDATE", d: { user: user(U1), status: "online" } }));
async function started(proto = people(200, T1, 200, T1), stream = false) {
    const c = await client();
    c.ready(SELF, proto);
    seen(c);
    c.voice(U1, stream);
    c.voice(U2);
    return c;
}
const kept = (c, account = SELF) => c.stored()?.[account] ?? {};
// A menu of `id`, 3 seconds later drawn so; the time the change was made (after it opened).
function opened(c, id, ...drawn) { c.menu(id); clock += 3000; c.draws(...drawn); return clock - 1000; }
const looked = async c => { for (let i = 0; i < 8; i++) await c.flush(); };   // (the menu is looked at every 2 s)
const closed = c => { c.menu(U2); c.draws(); };

{
    const c = await started(), at = opened(c, U1, [360, 900], [200, 2500]);
    check("sent as Phoenix has it", c.patch(1, people(200, at, 200, T1)), people(200, at, 200, T1));
    await c.flush();
    check("the volume the slider showed is kept, for that user only", kept(c), { [`u:${U1}`]: { volume: 360, modifiedAt: String(at) } });
    ok("logged without whose", c.logs.some(l => /kept here what the slider shows: 360%$/.test(l)) && !c.logs.some(l => l.includes(U1)));
    check("Discord's answer: put back", c.answer("PATCH", 1, people(200, at, 200, T1)), people(360, at, 200, T1));
    check("after a restart as well", c.ready(SELF, people(200, at, 200, T1)), people(360, at, 200, T1));
}
{
    const c = await started(), one = opened(c, U1, [300, 500]), two = opened(c, U2, [450, 100]);
    c.patch(1, people(200, one, 200, two));
    await c.flush();
    check("two menus before one sync: each its own", [kept(c)[`u:${U1}`]?.volume, kept(c)[`u:${U2}`]?.volume], [300, 450]);
}
{
    const c = await started(), at = opened(c, U1, [200, 100], [300, 140]);
    c.patch(1, people(200, at, 200, T1));
    await c.flush();
    check("pulled up and back to 200: nothing kept", kept(c), {});
}
{
    const c = await started(), at = opened(c, U1, [360, 2900]);
    c.patch(1, people(200, at, 200, T1));
    await c.flush();
    check("drawn only as the menu opened (perhaps the one before it): nothing kept", kept(c), {});
    c.draws();
    c.patch(1, people(200, at + 1, 200, T1));
    await c.flush();
    check("nothing drawn (no native side): nothing kept", kept(c), {});
}
{
    const c = await started(), at = opened(c, U1);
    c.update(people(200, at, 200, T1), true);
    c.C.flux("VOICE_STATE_UPDATE", JSON.stringify({ op: 0, t: "VOICE_STATE_UPDATE", d: { guild_id: "700000000000000001", channel_id: null, user_id: U1, session_id: "s1" } }));
    c.draws([360, 100]);
    c.patch(1, people(200, at, 200, T1));
    await c.flush();
    check("set to 200 on another device meanwhile: theirs stays", kept(c), {});
}

// Nothing is sent from 200 to more, or from one volume over 200 to another.
{
    const c = await started();
    opened(c, U1, [360, 100], [200, 2500]);
    await looked(c);
    check("at 200 before, nothing sent: kept up to now", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(clock), upTo: true });
    check("after a restart put back, as that entry's", c.ready(SELF, people(200, T1 + 5, 200, T1)), people(360, T1 + 5, 200, T1));
    await c.flush();
    check("from then on with its modified_at", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(T1 + 5) });
    seen(c); c.voice(U1);
    opened(c, U1, [283, 100], [360, 900]);
    closed(c);
    await c.flush();
    check("from 360 to 283: seen at the next menu", kept(c)[`u:${U1}`], { volume: 283, modifiedAt: String(T1 + 5) });
    opened(c, U1, [200, 100], [283, 1900]);
    closed(c);
    await c.flush();
    check("back to 200: not kept any longer", kept(c), {});
}
{
    const c = await started(), at = opened(c, U1, [360, 100], [200, 1900]);
    closed(c);
    await c.flush();
    c.patch(1, people(200, at, 200, T1));
    await c.flush();
    check("its sync comes after all: with its modified_at", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(at) });
    check("changed on another device since: theirs", [c.update(people(200, clock + 9000, 200, T1)), (await c.flush(), kept(c))], [people(200, clock + 9000, 200, T1), {}]);
}

// Another account.
{
    const c = await started(), at = opened(c, U1, [360, 500]);
    c.patch(1, people(200, at, 200, T1));
    await c.flush();
    opened(c, U1, [360, 500]);   // only looked at
    c.ready(OTHER, people(200, T1, 100, T1));
    seen(c); c.voice(U1);
    await looked(c);
    c.patch(1, people(200, T1, 50, clock));
    await c.flush();
    check("the other account's menus don't count: nothing kept", kept(c, OTHER), {});
    check("nor put back there", c.answer("PATCH", 1, people(200, T1, 50, clock)), people(200, T1, 50, clock));
    check("also with a change made after that menu opened", (c.patch(1, people(200, clock, 50, clock)), await c.flush(), kept(c, OTHER)), {});
    check("the first account's stays as it was", kept(c)[`u:${U1}`], { volume: 360, modifiedAt: String(at) });
    c.ready(SELF, people(200, at, 200, T1));
    seen(c); c.voice(U1);
    await looked(c);
    check("and back: still that", kept(c), { [`u:${U1}`]: { volume: 360, modifiedAt: String(at) } });
}

// A user who streams: two sliders in one menu.
{
    const c = await started(both(200, T1, 100, T1), true), at = opened(c, U1, [360, 100], [200, 100.5]);
    c.patch(1, both(200, T1, 200, at));
    await looked(c);
    check("voice long at 200, stream set to 360: can't be told which, nothing kept", kept(c), {});
}
{
    const c = await started(both(200, T1, 100, T1), true), at = opened(c, U1, [360, 100]);
    c.patch(1, both(200, T1, 200, at));
    await looked(c);
    check("both show 360, one changed: only that one", kept(c), { [`s:${U1}`]: { volume: 360, modifiedAt: String(at) } });
}
{
    const c = await started(both(200, T1, 200, T1), true);
    opened(c, U1, [360, 100]);
    await looked(c);
    check("nothing sent: not known whose, nothing kept", kept(c), {});
    c.voice(U1, false);
    await looked(c);
    check("also when the stream ends while the menu is open", kept(c), {});
}
{
    const c = await started(), at = opened(c, U1, [360, 100]);
    c.patch(1, people(200, T1, 200, at));
    await c.flush();
    check("somebody else changed in the same sync: not them", kept(c)[`u:${U2}`], undefined);
}
Date.now = realNow;
done();

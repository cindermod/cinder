// Node test: VolumeBooster's settings answers (REST) when their requests can't all be known: one
// that never got an answer, or the plugin turned on during a session (requests from before it
// were not seen). Then no REST answer of that kind is changed until Discord restarts; READY and
// live updates still put volumes back. Each part starts a new client (a Discord restart).
// Run: node runtime/test/volumebooster_restart_test.mjs (needs npm install in runtime/tools).
import { check, done, ok } from "./harness.mjs";
import { client, entry, setting, around, U1, U2, T3, SELF, OTHER } from "./volumebooster_env.mjs";

const u2 = (v, at) => around(entry(1, U2, setting(v, at)));
// An answer marked with a second volume, to tell whose it is (A's 61, B's 87).
const answerOf = mark => around(entry(1, U2, setting(200, T3)), entry(1, U1, setting(mark, T3)));
const realNow = Date.now;
const told = (c, re) => c.logs.filter(l => re.test(l)).length;

// (Turned off, the plugin forgets what it kept: A's volume is set again after.)
const again = c => { c.ready(SELF, around()); c.patch(1, u2(290, T3)); c.ready(OTHER, around()); };

// ---- A's request at 0 s, a switch to B, B's at 119 s, A's answer at 120.001 s.
{
    const c = await client();
    let clock = realNow();
    Date.now = () => clock;
    c.ready(SELF, around());
    c.patch(1, u2(290, T3));
    check("A's answer in time: put back", c.answer("PATCH", 1, u2(200, T3)), u2(290, T3));
    c.patch(1, u2(290, T3));
    c.ready(OTHER, around(entry(1, U2, setting(200, T3))));
    clock += 119_000; c.patch(1, u2(330, T3));
    clock += 1_001;
    check("A's answer after A's request expired: left alone, not given B's volume", c.answer("PATCH", 1, answerOf(61)), answerOf(61));
    check("logged once", told(c, /PATCH settings: a request got no answer in 2 minutes; its answers are left as they are until Discord restarts/), 1);
    c.patch(1, u2(330, T3));
    check("then B's answers, even in time, are left alone (A's late answer could still come)", [c.answer("PATCH", 1, u2(200, T3)), c.answer("PATCH", 1, u2(200, T3))], [u2(200, T3), u2(200, T3)]);
    c.patch(1, u2(330, T3)); clock += 121_000; c.patch(1, u2(330, T3)); c.answer("PATCH", 1, u2(200, T3));
    check("another one lost: still logged once", told(c, /no answer in 2 minutes/), 1);
    c.getReq(1);
    check("GET answers are counted on their own: one in time is put back", c.answer("GET", 1, u2(200, T3)), u2(330, T3));
    await c.turn(false); await c.turn(true); again(c);
    c.patch(1, u2(330, T3));
    check("off and on does not bring it back", c.answer("PATCH", 1, u2(200, T3)), u2(200, T3));
    check("READY still puts B's volume back", c.ready(OTHER, u2(200, T3)), u2(330, T3));
    check("and A's", c.ready(SELF, u2(200, T3)), u2(290, T3));
    check("so do live updates", c.update(u2(200, T3), true), u2(290, T3));
    Date.now = realNow;
}

// ---- Requests of A and B in flight, B's answer first, the plugin turned off and
// on, B sends again, then A's answer comes before B's.
{
    const c = await client();
    c.ready(SELF, around());
    c.patch(1, u2(290, T3));
    check("this client puts answers back before the toggle", c.answer("PATCH", 1, u2(200, T3)), u2(290, T3));
    c.patch(1, u2(290, T3)); c.ready(OTHER, around()); c.patch(1, u2(330, T3));
    check("B's answer first (mixed): left alone", c.answer("PATCH", 1, answerOf(87)), answerOf(87));
    await c.turn(false); await c.turn(true);
    ok("turned on during a session: logged", told(c, /turned on during a session: settings answers are left as they are until Discord restarts/) === 1);
    again(c);
    c.patch(1, u2(330, T3));
    check("A's answer, then B's: both left alone", [c.answer("PATCH", 1, answerOf(61)), c.answer("PATCH", 1, answerOf(87))], [answerOf(61), answerOf(87)]);
    c.patch(1, u2(330, T3));
    check("and later ones too", c.answer("PATCH", 1, u2(200, T3)), u2(200, T3));
    c.getReq(1);
    check("GET answers as well", c.answer("GET", 1, u2(200, T3)), u2(200, T3));
    check("READY puts both back", [c.ready(OTHER, u2(200, T3)), c.ready(SELF, u2(200, T3))], [u2(330, T3), u2(290, T3)]);
    await c.turn(false); await c.turn(true);
    check("logged once a client", told(c, /turned on during a session/), 1);
    check("capping still works after", c.patch(1, u2(300, T3)), u2(200, T3));
}

// ---- Turned on for the first time during a session (requests before were never seen).
{
    const c = await client();
    await c.turn(false);
    c.ready(SELF, around());
    await c.turn(true);
    c.patch(1, u2(290, T3));
    check("on mid-session: answers left alone", c.answer("PATCH", 1, u2(200, T3)), u2(200, T3));
    await c.flush();
    check("but what is sent is kept", c.stored()[SELF][`u:${U2}`], { volume: 290, modifiedAt: String(T3) });
    check("and READY puts it back", c.ready(SELF, u2(200, T3)), u2(290, T3));
}

// ---- Off and on before any READY (at Discord's start): no session yet, answers are still paired.
{
    const c = await client();
    await c.turn(false); await c.turn(true);
    c.ready(SELF, around());
    c.patch(1, u2(290, T3));
    check("off and on before signing in: answers put back", c.answer("PATCH", 1, u2(200, T3)), u2(290, T3));
    ok("nothing logged about it", told(c, /turned on during a session/) === 0);
}

done();

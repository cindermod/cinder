// The brake for looking somebody up by id: GET /users/:id and GET /users/:id/profile. Every such request that Cinder or a
// plugin makes comes through here (cinder/rest), as Discord may take many of them for a scraper and the account pays for it.
//   - one after the other, with a gap, and only while it is sure who is signed in
//   - the same question isn't asked twice within 10 minutes, whether the answer was a person or a no
//   - after a refusal nobody is asked about for a while, longer each time. That survives a restart. Only a profile that
//     this account may not see is no reason for it
//   - whoever asks meanwhile gets an error at once (paused: true), so nothing hangs and nothing is asked later by itself
//   - a person who clicks (clicked: true) may still ask once about somebody who wasn't refused in this pause, if it was a 403
// Only these requests wait, no others. Answers are kept in memory only; the pause on disk names nobody.
import * as DataStore from "@api/DataStore";
import { setTimeout } from "cinder/timers";

const C = globalThis.__cinder;
const N = globalThis.__native;
const KEPT = 600_000, MOST = 2000;
const GAP = 500, MOST_WAITING = 100, SIGN_IN = 10_000, ANSWER = 45_000, READ = 3000;
const HOUR = 3_600_000;
const REFUSED = [60_000, 300_000, 1_800_000, HOUR];   // 401, 403, 429
const SILENT = [10_000, 30_000, 60_000];               // no answer: offline, and also how a rate limit arrives (core/rest.cpp), or a 5xx
const KEY = "cinder-lookups-pause";

const LOOKUP = /^\/users\/\d+(?:\/profile)?\/?(?:\?|$)/;
export const isLookup = (method, url) => method === "GET" && LOOKUP.test(url);

const answers = new Map();   // account and address -> { at, promise }
let line = Promise.resolve(), waiting = 0, lastAt = -Infinity;
let silent = 0, silentUntil = -Infinity;
let pause = { until: -Infinity, step: 0 }, loaded;   // (N.now()'s clock. Only the file has the time of day)
const refused = new Set();   // who was refused since the shortest pause: in memory only
const whoIn = url => url.split("?")[0].split("/")[2];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const no = (why, more) => Object.assign(new Error(`looking somebody up: ${why}`), { ok: false, status: 0, ...more });

// From the last start; without it if it can't be read in time. A clock that was set must not make it longer than the longest one.
const load = () => loaded ??= Promise.race([sleep(READ), DataStore.get(KEY).then(kept => {
    if (!(kept?.until > 0)) return;
    const step = Math.min(Math.max(Math.trunc(kept.step) || 0, 0), REFUSED.length);
    const until = N.now() + Math.min(kept.until - Date.now(), REFUSED[REFUSED.length - 1]);
    if (until > pause.until) pause = { until, step, status: kept.status };   // (read too late, there can be a newer one)
}).catch(() => { })]);

function checkPause(url, clicked) {
    const mayAsk = clicked && pause.status === 403 && !refused.has(whoIn(url));
    const left = Math.max(mayAsk ? -Infinity : pause.until, silentUntil) - N.now();
    if (left > 0) throw no(`not now, Discord refused or didn't answer (${Math.ceil(left / 1000)} s left)`, { paused: true, transient: pause.until <= N.now() });
}

// "Missing Access" to a profile is about that one person: no server or friend in common. Any other refusal pauses, also
// the same code for /users/:id, which everybody may ask for, and one without a code.
const aboutThem = (url, e) => e.status === 403 && e.body?.code === 50001 && /^\/users\/\d+\/profile/.test(url);

function learn(url, e) {
    const status = e?.status, now = N.now();
    if (aboutThem(url, e)) { silent = 0; return; }
    if ([401, 403, 429].includes(status)) {
        // An hour without one, and it starts with the shortest again.
        const step = now - pause.until > HOUR ? 0 : Math.min(pause.step, REFUSED.length - 1);
        const asked = Number(e.body?.retry_after) * 1000 || 0;
        const ms = Math.max(REFUSED[step], Math.min(asked, HOUR));
        if (!step) refused.clear();
        refused.add(whoIn(url));
        pause = { until: now + ms, step: step + 1, status };
        void DataStore.set(KEY, { until: Date.now() + ms, step: pause.step, status }).catch(() => { });
        const code = Number.isInteger(e.body?.code) ? `, code ${e.body.code}` : "";
        console.warn(`Discord refused to look somebody up (HTTP ${status}${code}): nobody is looked up for ${ms / 1000} s`);
    } else if (status === 0 || status === 408 || status >= 500) silentUntil = now + SILENT[Math.min(silent++, SILENT.length - 1)];
    else silent = 0;
}

// A profile can include mutual friends and servers. A switch may start before READY changes
// the generation. Withhold the body then, including errors. A refusal must not become a retry.
function confirmAccount(gen, error) {
    if (gen !== C.accountGeneration()) throw no("another account signed in");
    if (!C.accountCertain?.()) throw no("not sure who is signed in", error?.status >= 400 && error.status < 500 && error.status !== 408
        ? { paused: true, transient: false } : {});
}

// signedIn: until when to wait for that, from when it was asked: who waits in line doesn't wait for it again.
async function turn(gen, signedIn, url, send, clicked) {
    await load();
    checkPause(url, clicked);
    const gap = lastAt + GAP - N.now();
    if (gap > 0) await sleep(gap);
    // Sign-in and the stored pause can both change during the gap. Check again at dispatch.
    while (gen === C.accountGeneration() && !C.accountCertain?.()) {
        if (N.now() >= signedIn) throw no("not sure who is signed in");
        await sleep(250);
    }
    if (gen !== C.accountGeneration()) throw no("another account signed in");
    checkPause(url, clicked);
    const same = () => gen === C.accountGeneration();
    let answer;
    try {
        // (the core gives up after 30 s itself: this is for an answer that never comes, so that nobody behind it hangs)
        answer = await Promise.race([send(), sleep(ANSWER).then(() => { throw no("no answer"); })]);
        silent = 0;
    } catch (e) {
        // Signed out is only the old account. Any other refusal can be about this address, whoever is signed in now.
        if (same() || e?.status !== 401) learn(url, e);
        confirmAccount(gen, e);
        throw e;
    } finally { lastAt = N.now(); }
    confirmAccount(gen);
    return answer;
}

// A no about this person, which is as good as an answer. Not one: signed out, no answer, a pause.
const isNo = e => e?.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);

export function parsed(text) {
    try { return text ? JSON.parse(text) : undefined; } catch { return text; }
}
// Of its own for everybody who asked: what one plugin changes in it, the others don't get.
const own = (promise, gen) => promise.then(answer => {
    confirmAccount(gen);
    return { ...answer, body: parsed(answer.text), headers: { ...answer.headers } };
}, e => {
    if (e.status) confirmAccount(gen, e);
    throw Object.assign(new Error(e.message), e, e.text !== undefined && { body: parsed(e.text) });
});

// send() makes the request. clicked: a person asked for it just now.
export function lookup(url, send, clicked = false) {
    const gen = C.accountGeneration(), key = `${gen} ${url}`;
    const hit = answers.get(key);
    if (hit && (hit.at === null || N.now() - hit.at < KEPT)) return own(hit.promise, gen);
    // No request was sent. A card can try once later, but never treat a known refusal as a busy queue.
    if (waiting >= MOST_WAITING) return Promise.reject(no("too many at once", { paused: true, transient: pause.until <= N.now() }));
    waiting++;
    const entry = { at: null };   // (null: still on its way)
    const signedIn = N.now() + SIGN_IN, mine = line.then(() => turn(gen, signedIn, url, send, clicked));
    line = mine.catch(() => { });
    entry.promise = mine.then(answer => { entry.at = N.now(); return answer; }, e => {
        if (isNo(e)) entry.at = N.now();
        else if (answers.get(key) === entry) answers.delete(key);
        throw e;
    }).finally(() => waiting--);
    entry.promise.catch(() => { });
    answers.delete(key);
    answers.set(key, entry);
    if (answers.size > MOST) for (const [k, old] of answers) if (old.at !== null) { answers.delete(k); break; }
    return own(entry.promise, gen);
}

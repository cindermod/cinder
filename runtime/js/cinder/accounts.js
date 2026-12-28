// Two accounts connected at once (Discord can keep one connected while another is shown). Phoenix's REST client is for one
// of them, and Cinder can't tell yet which one is shown: a change a plugin asks for could happen as the other account. So
// the core refuses every request but a GET then (core/js.cpp n_rest). When one has left, it goes on refusing until Phoenix
// sent a request of its own, which very likely shows Cinder the REST client of the one that is left (core/connections.h).
// And what isn't done is said here: once per plugin and text, until changes go out again. The log has no word about the accounts.
import { addHttpInterceptor } from "@api/Http";
import { currentNotice, NoticeColors, noticeAccount, noticesQueue, popNotice, showNotice } from "@api/Notices";

const C = globalThis.__cinder;
const N = globalThis.__native;
const told = new Set(), listeners = new Set();

// A notice with something about one account doesn't stay for the next one (another's sign-in: cinder/stores.js).
addHttpInterceptor("request", "POST /auth/logout", () => { noticeAccount(null); });

// Whether changes are refused now: two accounts are connected, one of them just left, or one may be
// about to come.
export const twoAccounts = () => N.changesHeld?.() === true;

// Whether account `id` is connected, as far as Cinder knows (yes when it doesn't know).
export const isConnected = id => N.accountConnected?.(String(id)) !== false;

C.removed?.add(name => { for (const fn of [...listeners]) if (C.isOf(fn, name)) listeners.delete(fn); });

// fn() runs, under the plugin that added it, each time that changes. Returns the function that removes it.
export function onAccountsChange(fn) {
    C.claim(fn);
    listeners.add(fn);
    return () => listeners.delete(fn);
}

// Whose answers a plugin sees: Phoenix's request can go out before an account switch and be answered after it.
// sent(path) goes into the httpRequest handler; answered(path), in the httpResponse one, is false when the answer
// may be for an account that isn't the one now, or was asked for while somebody signed in or two were connected. The answers don't say, so once
// requests of two accounts wait for the same path, none of their answers counts until all are answered, or until
// 2 minutes after the other account's last request (it gets no answer any more). An answer without a request
// seen (sent before the plugin was on) counts.
const ANSWER_MS = 120_000;
export function requestTracker() {
    const open = new Map();   // path -> { sent: [{ gen, at }], mixedUntil }; gen: null while it isn't certain whose it is
    return {
        sent(path) {
            for (const [p, o] of open) if (!o.sent.some(r => N.now() - r.at < ANSWER_MS)) open.delete(p);
            if (!open.has(path)) open.set(path, { sent: [], mixedUntil: -Infinity });
            open.get(path).sent.push({ gen: C.accountCertain() ? C.accountGeneration() : null, at: N.now() });
        },
        answered(path) {
            const o = open.get(path);
            if (!o) return true;
            o.sent = o.sent.filter(r => N.now() - r.at < ANSWER_MS);
            for (const r of o.sent) if (r.gen !== C.accountGeneration()) o.mixedUntil = Math.max(o.mixedUntil, r.at + ANSWER_MS);
            o.sent.shift();   // (which one was answered isn't known)
            if (!o.sent.length) open.delete(path);
            return N.now() >= o.mixedUntil;
        },
    };
}

// Says that plugin `who` (null: not known) couldn't do something. text: in its own words, else a general one.
// In the notice bar, or as a toast where there is none, or while another notice is in it.
export function tellRefused(who, text) {
    text ??= `${who ?? "A plugin"} couldn't make a change: Cinder isn't sure yet which account this is. That happens while you sign in or while two accounts are connected, and ends soon after.`;
    const key = `${who}\n${text}`;
    if (told.has(key)) return;
    told.add(key);
    console.warn(`not sure yet which account this is: a change by ${who ?? "a plugin"} was not made`);
    C.runAs(null, () => {
        let shown = false;
        showNotice({ message: text, color: NoticeColors.DANGER, toast: true, twoAccounts: true, onShown() { shown = true; } });
        if (shown) return;
        const i = noticesQueue.findIndex(n => n.twoAccounts && n.message === text);   // (else said again when the bar is free)
        if (N.toast?.(text, 0) && i >= 0) noticesQueue.splice(i, 1);
    });
}

C.accountsChanged = () => {
    if (twoAccounts()) C.dropLoginKeys?.();
    if (!twoAccounts()) {
        told.clear();
        for (let i = noticesQueue.length; i--;) if (noticesQueue[i].twoAccounts) noticesQueue.splice(i, 1);
        if (currentNotice?.twoAccounts) void popNotice();
    }
    for (const fn of [...listeners]) {
        try { C.callOwned(fn); } catch (e) { C.report("accounts", e); }
    }
};

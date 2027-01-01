/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's ReviewDB (Devs.mantikafasi, Devs.Ven). "View Reviews" in the user and
 * server menus and in a profile's "..." menu opens the reviews modal: ReviewDB's reviews of that
 * user or server, 50 a page, system messages first, reviews by users you blocked left out (setting), with the author's avatar,
 * name, ReviewDB badges, date and text ("Read more" past 200 characters).
 * Logged in, the modal also writes a review, votes, deletes and reports, as Vencord's.
 * The login is Vencord's: an OAuth grant of the identify scope to ReviewDB's Discord app, its code
 * traded for a ReviewDB token. Vencord shows Discord's authorize modal; Cinder has none, so it asks
 * in the reviews modal or the plugin's settings itself (naming the app and the scope) and nothing is
 * granted without that click. The grant goes through Phoenix's REST client (Cinder never reads the
 * Discord token), and the code only to ReviewDB's own redirect URL. The ReviewDB token is kept as
 * Vencord keeps it: in DataStore ("rdb-auth", per Discord account), which backups and settings
 * exports never include, read again when the account changes; never logged. A login that comes back
 * after the account changed is dropped. Log out clears it, and so does ReviewDB answering 401 to it
 * (expired or revoked; Vencord keeps sending a dead one). Its requests don't follow redirects (where
 * Cinder's fetch can refuse them), so the token can't be carried to another host. Without a login
 * the plugin is read-only.
 * Beyond Vencord: reviews are capped at 1000 characters (as Unbound's client), and Delete, Report
 * and Submit run once however fast they're clicked (votes too, as Vencord's).
 * Confirms are inline (no modal over the modal), so where the reviews modal can't open, neither can
 * writing.
 * Also as Vencord's: blocking review authors on your profile (a Blocked tag on their reviews, the list
 * with Unblock in the settings, inline rather than Vencord's modal), "You have new reviews" at start,
 * and ReviewDB's notifications (a modal, else Cinder's notice bar, whose button closes it). Your
 * ReviewDB account is asked for once the login is known (start, CONNECTION_OPEN; the reviews modal
 * asks if it isn't yet), and an answer for an account you've since switched away from is dropped.
 * "New reviews" is tracked per account. Vencord's website and ban-appeal links carry the token in the
 * URL; here the website opens as is and Appeal opens the appeal page, which has its own Discord login.
 * Review and notification text has Discord's markdown, as in Vencord, as far as Cinder's Parser draws
 * it. Parser hides a spoiler for good, so a review with one gets "Show spoilers": the text as written.
 * Not ported: the "User Reviews" card in profile popouts (Phoenix's profile is native).
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { showNotice } from "@api/Notices";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { closeModal, hasModalOpen, openModalWhenReady } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { cutText } from "cinder/markdown";
import { accountCertain, accountGeneration } from "cinder/stores";
import { clickRevision } from "cinder/ui";
import { Button, Menu, Modal, openModal, Parser, RelationshipStore, RestAPI, showToast, TextArea, Toasts, Tooltip, UserStore, useEffect, useMemo, useRef, useState } from "@webpack/common";

const API_URL = "https://manti.vendicated.dev/api/reviewdb";
// Vencord's authorize modal's values: ReviewDB's Discord app, the identify scope, ReviewDB's redirect.
export const CLIENT_ID = "915703782174752809";
export const REDIRECT_URI = `${API_URL}/auth`;
const CLIENT_MOD = "cinder";   // Vencord sends "vencord": ReviewDB records which mod a login came from
export const REVIEWS_PER_PAGE = 50;
// The longest review: what Unbound's ReviewDB client allows (COMMENT_MAX_LENGTH); Vencord has no limit.
export const COMMENT_MAX_LENGTH = 1000;
const WarningFlag = 0b00000010;

export const enum ReviewType {
    User = 0,
    Server = 1,
    Support = 2,
    System = 3
}

export interface Review {
    comment: string;
    id: number;
    star: number;
    score?: number;
    userVote?: boolean | null;
    sender: { id: number; discordID: string; username: string; profilePhoto: string; badges: { name: string; description: string; icon: string; }[]; };
    timestamp: number;
    type?: ReviewType;
}

export interface UserReviewsData {
    message: string;
    reviews: Review[];
    updated: boolean;
    hasNextPage: boolean;
    reviewCount: number;
    hasOptedOut: boolean;
}

const settings = definePluginSettings({
    notifyReviews: {
        type: OptionType.BOOLEAN,
        description: "Notify about new reviews on startup",
        default: true,
    },
    showWarning: {
        type: OptionType.BOOLEAN,
        description: "Display warning to be respectful at the top of the reviews list",
        default: true,
    },
    hideTimestamps: {
        type: OptionType.BOOLEAN,
        description: "Hide timestamps on reviews",
        default: false,
    },
    hideBlockedUsers: {
        type: OptionType.BOOLEAN,
        description: "Hide reviews from blocked users",
        default: true,
    },
    // Where test builds of this branch kept the login (never on main): emptied at start, not moved,
    // since it can't be told whose it was (settings.json goes into backups). Never shown or logged.
    token: {
        type: OptionType.STRING,
        description: "ReviewDB login",
        default: "",
        hidden: true,
    },
    account: {
        type: OptionType.COMPONENT,
        component: () => <AccountSettings />
    },
    website: {
        type: OptionType.COMPONENT,
        component: () => (
            <div style={{ display: "flex", gap: 8 }}>
                <Button onClick={() => open("https://reviewdb.mantikafasi.dev")}>ReviewDB website</Button>
                <Button onClick={() => open("https://github.com/sponsors/mantikafasi")}>Support ReviewDB development</Button>
            </div>
        )
    },
});

const defaultAvatar = (id: string) => {
    let n = 0;
    try { n = Number((BigInt(id) >> 22n) % 6n); } catch { }
    return `https://cdn.discordapp.com/embed/avatars/${n}.png`;
};

// As Vencord's getReviews: on failure a toast, and the message as a review from ReviewDB. With
// fetchVotes (logged in), your own votes are put on the reviews as userVote.
export async function getReviews(id: string, { limit, offset = 0, fetchVotes = false }: { limit?: number; offset?: number; fetchVotes?: boolean; } = {}): Promise<UserReviewsData> {
    let flags = 0;
    if (!settings.store.showWarning) flags |= WarningFlag;
    const params = new URLSearchParams();
    if (flags) params.append("flags", String(flags));
    if (offset) params.append("offset", String(offset));
    if (limit) params.append("limit", String(limit));

    const votes = fetchVotes ? getReviewVotes(id).catch(() => []) : Promise.resolve([]);
    let req: Response | null = null;
    try {
        req = await fetch(`${API_URL}/users/${id}/reviews?${params}`);
    } catch { }
    if (req?.ok) {
        let res: UserReviewsData | null = null;
        try { res = await req.json() as UserReviewsData; } catch { }
        if (res) {
            const mine = new Map<number, boolean>();
            for (const v of await votes) mine.set(v.reviewID, v.isUpvote);
            if (mine.size) res.reviews = (res.reviews ?? []).map(r => ({ ...r, userVote: mine.get(r.id) ?? null }));
            return res;
        }
    }
    const message = !req ? "Network error: Failed to connect to ReviewDB."
        : req.status === 429 ? "You are sending requests too fast. Wait a few seconds and try again."
            : "An Error occured while fetching reviews. Please try again later.";
    showToast(message, Toasts.Type.FAILURE);
    return {
        message, updated: false, hasNextPage: false, reviewCount: 0, hasOptedOut: false,
        reviews: [{
            id: 0, comment: message, star: 0, timestamp: 0, type: ReviewType.System,
            sender: {
                id: 0, username: "ReviewDB", discordID: "1134864775000629298", badges: [],
                profilePhoto: "https://cdn.discordapp.com/avatars/1134864775000629298/3f87ad315b32ee464d84f1270c8d1b37.png?size=256",
            }
        }]
    };
}

// As ReviewsView's onSuccess: blocked users' reviews out (setting), system reviews first.
export function arrange(reviews: Review[]) {
    const shown = settings.store.hideBlockedUsers ? reviews.filter(r => !RelationshipStore.isBlocked(r.sender?.discordID)) : reviews;
    return [...shown.filter(r => r.type === ReviewType.System), ...shown.filter(r => r.type !== ReviewType.System)];
}

// ---- the login: Vencord's "rdb-auth" DataStore entry, { [discord user id]: { token } }.
const AUTH_KEY = "rdb-auth";
let token = "";        // the current Discord account's, in memory only
let tokenUser = "";    // whose it is
let loads = 0;         // the latest loadToken: an older one that finishes later doesn't win

type AuthEntry = { token?: string; };
// Sets (or, with "", removes) uid's token. With onlyIf, only while the stored one is still that
// (an expired login is cleared without wiping a newer one).
async function saveToken(uid: string, value: string, onlyIf?: string) {
    await DataStore.update(AUTH_KEY, (all: Record<string, AuthEntry> | undefined) => {
        all ??= {};
        if (onlyIf !== undefined && (all[uid]?.token ?? "") !== onlyIf) return all;
        if (value) all[uid] = { ...all[uid], token: value };
        else delete all[uid];
        return all;
    });
}

// The current account's token, at start and whenever the account may have changed (CONNECTION_OPEN).
export async function loadToken() {
    const load = ++loads;
    if (settings.store.token) settings.store.token = "";
    const uid = myId();
    if (!uid) { token = tokenUser = ""; return; }
    const all = (await DataStore.get<Record<string, AuthEntry>>(AUTH_KEY)) ?? {};
    if (load !== loads || myId() !== uid) return;   // the account changed meanwhile: the newer load decides
    // Another Discord account: the ReviewDB account fetched for the last one is not this one's.
    if (uid !== tokenUser) rdbUser = null;
    token = all[uid]?.token ?? "";
    tokenUser = uid;
    return true;
}

export const loggedIn = () => !!token && tokenUser === myId();

export async function logout() {
    const uid = tokenUser || myId();
    token = "";
    rdbUser = null;
    if (uid) await saveToken(uid, "");
    showToast("Logged out of ReviewDB", Toasts.Type.SUCCESS);
}

// ReviewDB answered 401 to a request with this account's token: the login is gone (expired or
// revoked; ReviewDB answers {"message":"Unauthorized"}). Forget it, unless it was replaced meanwhile.
async function expire(uid: string, sent: string, current?: () => boolean) {
    if (tokenUser === uid && token === sent) token = "";
    await saveToken(uid, "", sent);
    if (!current || current()) showToast("Your ReviewDB login has expired. Log in again.", Toasts.Type.FAILURE);
}

const accountChanged = () => showToast("Your Discord account changed while logging in to ReviewDB. Log in again.", Toasts.Type.FAILURE);

// Vencord's authorize modal's flow, run only from the Authorize button of AuthorizePrompt: Discord
// grants ReviewDB's app the identify scope and answers with ReviewDB's redirect URL and a code;
// ReviewDB trades that for its token. The token is saved for the account that was current when
// Authorize was clicked, and dropped if the account changed before it came back.
let authorizing = false;
export async function login(): Promise<boolean> {
    if (authorizing) return false;
    const uid = myId();
    if (!uid) return false;
    authorizing = true;
    try {
        let location: unknown;
        try {
            const res = await RestAPI.post({
                url: "/oauth2/authorize",
                query: { client_id: CLIENT_ID, response_type: "code", redirect_uri: REDIRECT_URI, scope: "identify" },
                body: { permissions: "0", authorize: true, integration_type: 0 },
            });
            location = res.body?.location;
        } catch { }
        // The code may be another account's: not traded at all.
        if (myId() !== uid) { accountChanged(); return false; }
        let url: URL | null = null;
        try { url = new URL(String(location)); } catch { }
        // The code goes only to ReviewDB's own redirect, whatever came back.
        if (!url || `${url.origin}${url.pathname}` !== REDIRECT_URI || !url.searchParams.get("code")) {
            showToast("Discord didn't authorize ReviewDB. Try again later.", Toasts.Type.FAILURE);
            return false;
        }
        url.searchParams.append("clientMod", CLIENT_MOD);
        const res = await rdbFetch(url.toString(), { headers: { Accept: "application/json" } }).catch(() => null);
        const data = await res?.json().catch(() => null);
        if (!res?.ok || typeof data?.token !== "string" || !data.token) {
            showToast(data?.message ?? "An error occured while authorizing", Toasts.Type.FAILURE);
            return false;
        }
        if (myId() !== uid) { accountChanged(); return false; }
        token = data.token;
        tokenUser = uid;
        loads++;   // a load still running for this account would read the store from before
        await saveToken(uid, data.token);
        showToast("Logged in to ReviewDB", Toasts.Type.SUCCESS);
        await refreshUser();
        return true;
    } finally {
        authorizing = false;
    }
}

// ReviewDB's requests don't follow redirects: a redirect could carry the Authorization header to
// another host (WinHTTP keeps added headers on one), and ReviewDB's API never redirects, so a 3xx
// is a failed request. macOS's fetch can't do that ("manual" rejects there): it follows, as before.
let manualRedirects = true;
async function rdbFetch(url: string, init: RequestInit): Promise<Response> {
    if (manualRedirects) {
        try {
            return await fetch(url, { ...init, redirect: "manual" });
        } catch (e) {
            if (!String(e).includes("manual not supported")) throw e;
            manualRedirects = false;
        }
    }
    return fetch(url, init);
}

// ---- writing (Vencord's reviewDbApi): with the token; failures are toasts, null.
// Only an automatic check ends with its run. A request the user made still completes.
async function rdbRequest<T = any>(path: string, options: { method?: string; body?: unknown; } = {}, current?: () => boolean): Promise<T | null> {
    const sent = loggedIn() ? token : "", who = tokenUser;
    const headers: Record<string, string> = { Accept: "application/json", Authorization: sent };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await rdbFetch(API_URL + path, {
        method: options.method ?? "GET", headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }).catch(() => null);
    if (current && !current()) return null;
    if (!res) {
        showToast("Network error: Failed to connect to ReviewDB.", Toasts.Type.FAILURE);
        return null;
    }
    if (res.status === 401 && sent) {
        await expire(who, sent, current);
        return null;
    }
    const data = await res.json().catch(() => null);
    if (current && !current()) return null;
    if (!res.ok) {
        showToast(data?.message ?? `ReviewDB: Request failed with status ${res.status}`, Toasts.Type.FAILURE);
        return null;
    }
    return data as T;
}

export async function addReview(userid: string, comment: string) {
    if (!loggedIn() || !comment || comment.length > COMMENT_MAX_LENGTH) return null;
    const data = await rdbRequest(`/users/${userid}/reviews`, { method: "PUT", body: { userid, comment } });
    if (data?.message) showToast(data.message);
    return data;
}

// As Vencord's (the review's id in the path, ReviewDB goes by the body).
export async function deleteReview(id: number) {
    const data = await rdbRequest(`/users/${id}/reviews`, { method: "DELETE", body: { reviewid: id } });
    if (data?.message) showToast(data.message);
    return data;
}

export async function reportReview(id: number) {
    const data = await rdbRequest("/reports", { method: "PUT", body: { reviewid: id } });
    if (data?.message) showToast(data.message);
    return data;
}

export async function voteReview(id: number, isUpvote: boolean) {
    return !!await rdbRequest(`/reviews/${id}/vote`, { method: "POST", body: { isUpvote } });
}
export async function deleteReviewVote(id: number) {
    return !!await rdbRequest(`/reviews/${id}/vote`, { method: "DELETE" });
}

export async function getReviewVotes(id: string): Promise<{ reviewID: number; isUpvote: boolean; }[]> {
    if (!loggedIn()) return [];
    // A missing or unreadable vote must not take the reviews down with it.
    const rows: unknown = (await rdbRequest(`/users/${id}/reviews/votes`))?.votes;
    if (!Array.isArray(rows)) return [];
    return rows.filter(v => Number.isSafeInteger(v?.reviewID) && typeof v?.isUpvote === "boolean");
}

// ---- your ReviewDB account (Vencord's Auth.user): asked at start and after logging in, kept in
// memory only.
export interface ReviewDBUser { discordID: string; username: string; profilePhoto: string; }
export interface ReviewDBCurrentUser extends ReviewDBUser {
    type: number;   // -1 banned, 0 normal, 1 admin
    lastReviewID: number;
    blockedUsers?: string[];
    notification: { id: number; title: string; content: string; type: number; } | null;
}
let rdbUser: ReviewDBCurrentUser | null = null;
export const currentRdbUser = () => rdbUser;

// An answer that comes back after the Discord account changed (or after a newer ask) is the old
// account's: dropped, so its admin rights, blocks and notices never become the new account's.
let userAsks = 0;
export async function refreshUser(current?: () => boolean) {
    const uid = myId(), ask = ++userAsks;
    if (!loggedIn() || !uid) return (rdbUser = null);
    const user = await rdbRequest<ReviewDBCurrentUser>("/users", { method: "POST" }, current);
    if ((current && !current()) || ask !== userAsks || myId() !== uid || !loggedIn()) return null;
    return (rdbUser = user);
}

const NotificationBan = 1;
// ReviewDB's appeal page. Vencord opens /api/redirect with the token in the URL; without one that
// answers 400 "You did not provide a token", so this is the page itself, which has its own
// "Login with Discord".
export const APPEAL_URL = "https://reviewdb.mantikafasi.dev/dashboard/appeal";

// Vencord's lastReviewId (the newest review of you seen), per Discord account here: the check now
// runs on every CONNECTION_OPEN, so after a switch one account's number would read as news for the
// other. In DataStore, beside the login.
const SEEN_KEY = "rdb-last-review";

// Vencord's start(): "You have new reviews" past the last one seen, and ReviewDB's notification
// (a ban, a warning, news) in a modal, read once it was closed. Run when the login is known: at start and on
// CONNECTION_OPEN (READY, and an account switch), after loadToken.
export async function checkAccount() {
    const uid = myId(), session = reviewSession();
    const current = () => session === reviewSession() && myId() === uid;
    const user = await refreshUser(current);
    if (!user || !uid || !current() || !loggedIn()) return;
    await DataStore.update(SEEN_KEY, (seen: Record<string, number> | undefined) => {
        seen ??= {};
        if (!current() || !loggedIn()) return seen;
        const last = seen[uid] ?? 0;
        if (settings.store.notifyReviews && last && last < user.lastReviewID) {
            seen[uid] = user.lastReviewID;
            // Report it in the same turn that marks it seen. Stop can run while the save finishes.
            if (user.lastReviewID !== 0) showToast("You have new reviews on your profile!");
        }
        if (!last) seen[uid] = user.lastReviewID ?? 0;
        return seen;
    });
    if (!current() || !loggedIn()) return;
    const n = user.notification;
    if (n) showNotification(n, uid);
}

// The login (and so the account) is known again: start and CONNECTION_OPEN.
async function accountReady() {
    const session = reviewSession();
    if (await loadToken() && session === reviewSession() && loggedIn()) await checkAccount();
}

const shownNotifications = new Set<string>();   // account and id: once per session, also after a reconnect
function showNotification(n: NonNullable<ReviewDBCurrentUser["notification"]>, uid: string) {
    const which = `${uid}|${n.id}`;
    if (shownNotifications.has(which)) return;
    const ban = n.type === NotificationBan;
    const mine = () => myId() === uid && tokenUser === uid;
    const read = () => { if (mine()) void readNotification(n.id); };
    // Discord may not take a window yet this early.
    openModalWhenReady(props => (
        <Modal {...props} size="sm" title={n.title}>
            <div style={{ fontSize: 14 }}>{Parser.parse(n.content, false)}</div>
            <div style={{ display: "flex", gap: 8, paddingTop: 12 }}>
                <Button size="small" onClick={props.onClose}>OK</Button>
                {ban && <Button size="small" variant="secondary" onClick={() => { open(APPEAL_URL); props.onClose(); }}>Appeal</Button>}
            </div>
        </Modal>
    ), {
        modalKey: `reviewdb-notification-${n.id}`,
        stillWanted: mine,
        onOpen() { shownNotifications.add(which); },
        onSeen: read,
        // No modals on this build: Cinder's notice bar. Its button closes it, as the modal's buttons do.
        onUnavailable() {
            shownNotifications.add(which);
            showNotice({
                message: `ReviewDB: ${n.title}: ${Parser.inlineText(n.content)}`,
                buttonText: ban ? "Appeal" : "OK",
                callback({ dismiss }: { dismiss: () => void; }) {
                    read();
                    if (ban) open(APPEAL_URL);
                    dismiss();
                },
                onClosed: read,
            });
        },
    });
}

export const readNotification = (id: number) => rdbRequest(`/notifications?id=${id}`, { method: "PATCH" });

// ---- blocks (Vencord's patchBlock / fetchBlocks): they can't review you any more.
// An answer that comes back after the Discord account changed was the old account's block: it
// stands on ReviewDB, but it isn't shown as this account's (no success, no change to its list).
async function patchBlock(action: "block" | "unblock", discordId: string) {
    const uid = myId();
    const data = await rdbRequest("/blocks", { method: "PATCH", body: { action, discordId } });
    if (!data) return false;
    if (!uid || myId() !== uid || tokenUser !== uid) {
        console.info(`[ReviewDB] ${action} for the previous account finished after an account switch; not shown`);
        return false;
    }
    showToast(`Successfully ${action}ed user`, Toasts.Type.SUCCESS);
    if (rdbUser) {
        const list = (rdbUser.blockedUsers ?? []).filter(id => id !== discordId);
        rdbUser.blockedUsers = action === "block" ? [...list, discordId] : list;
    }
    return true;
}
export const blockUser = (id: string) => patchBlock("block", id);
export const unblockUser = (id: string) => patchBlock("unblock", id);
// null: ReviewDB couldn't be asked (not "nobody blocked"), or the Discord account changed while it
// was asked (the list was the old account's).
export async function fetchBlocks() {
    const uid = myId();
    const list = await rdbRequest<ReviewDBUser[]>("/blocks");
    return uid && myId() === uid && tokenUser === uid ? list : null;
}
export const isBlocked = (id: string) => rdbUser?.blockedUsers?.includes(id) ?? false;

// Vencord's utils: who may delete (the profile's owner, the author, a ReviewDB admin), block (the
// profile's owner, not their own) or report (not the author).
const myId = () => UserStore.getCurrentUser()?.id;
const UserTypeAdmin = 1;
export const canDeleteReview = (profileId: string, review: Review) =>
    review.type !== ReviewType.System && (myId() === profileId || review.sender.discordID === myId() || rdbUser?.type === UserTypeAdmin);
// Only once your ReviewDB account (and so your block list) is known: before, a blocked author would
// show no tag and offer Block.
export const canBlockReviewAuthor = (profileId: string, review: Review) =>
    !!rdbUser && review.type !== ReviewType.System && profileId === myId() && review.sender.discordID !== myId();
export const canReportReview = (review: Review) => review.type !== ReviewType.System && review.sender.discordID !== myId();

// ---- the login prompt: the explicit confirm, naming the app and what it gets.
// Native close is asynchronous. Reject clicks queued before a switch, logout or plugin stop.
let reviewEpoch = 0;
const reviewSession = () => `${accountGeneration()}:${reviewEpoch}`;
const canAct = (generation: string) => generation === reviewSession() && accountCertain() && loggedIn();

function AuthorizePrompt({ onDone, onCancel }: { onDone?: () => void; onCancel?: () => void; }) {
    const [busy, setBusy] = useState(false);
    const generation = reviewSession();
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12, borderRadius: 8, background: "var(--background-secondary)" }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Log in to ReviewDB?</span>
            <span style={{ fontSize: 14 }}>
                {"This authorizes ReviewDB's Discord app (ReviewDB, application " + CLIENT_ID + ") with the identify scope: it can see your username, avatar and id, nothing else. ReviewDB puts your name on the reviews you write. You can remove it any time under Authorized Apps in Discord's settings, and Log out here forgets the login."}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
                <Button size="small" disabled={busy} onClick={async () => {
                    if (generation !== reviewSession() || !accountCertain()) return;
                    setBusy(true);
                    const ok = await login();
                    setBusy(false);
                    if (ok) onDone?.();
                }}>{busy ? "Authorizing..." : "Authorize"}</Button>
                {onCancel && <Button size="small" variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Button>}
            </div>
        </div>
    );
}

// Vencord's Manage Blocked Users, inline: the list from ReviewDB, each with Unblock.
// The list is the account's it was opened for: after a switch it closes, and a load still running
// for the old account (or an older load) is dropped.
function BlockedUsers() {
    const [shownFor, setShownFor] = useState<string | null>(null);
    const [blocks, setBlocks] = useState<ReviewDBUser[] | null | "failed">(null);
    const [busy, setBusy] = useState(false);
    const pending = useRef(new WeakSet<ReviewDBUser>()).current;
    const generation = reviewSession();
    const loads = useRef(0);
    const load = (uid: string) => {
        const n = ++loads.current;
        setBlocks(null);
        fetchBlocks().then(b => { if (n === loads.current && myId() === uid) setBlocks(b ?? "failed"); });
    };
    const uid = myId();
    if (!uid || shownFor !== uid) return <Button variant="secondary" onClick={() => { if (uid) { setShownFor(uid); load(uid); } }}>Manage Blocked Users</Button>;
    if (blocks === "failed") return (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ color: "var(--text-muted)" }}>Couldn't load your blocked users from ReviewDB.</span>
            <Button size="small" variant="secondary" onClick={() => load(uid)}>Retry</Button>
        </div>
    );
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Blocked Users</span>
            {!blocks && <span style={{ color: "var(--text-muted)" }}>Loading...</span>}
            {blocks?.length === 0 && <span style={{ color: "var(--text-muted)" }}>No blocked users.</span>}
            {blocks?.map(b => (
                <div key={b.discordID} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <img src={b.profilePhoto || defaultAvatar(b.discordID)} width={24} height={24} style={{ borderRadius: "50%" }} />
                    <span style={{ fontSize: 14, flexGrow: 1 }}>{b.username}</span>
                    <Button size="small" variant="dangerSecondary" disabled={busy} data-click-revision={-clickRevision(b)} onClick={async () => {
                        if (pending.has(b) || !canAct(generation)) return;
                        pending.add(b);
                        setBusy(true);
                        try {
                            if (await unblockUser(b.discordID))
                                setBlocks(list => Array.isArray(list) ? list.filter(x => x !== b) : list);
                            else pending.delete(b);
                        } finally { setBusy(false); }
                    }}>Unblock</Button>
                </div>
            ))}
        </div>
    );
}

function AccountSettings() {
    const [, setTick] = useState(0);
    const [asking, setAsking] = useState(false);
    const refresh = () => setTick(t => t + 1);
    if (loggedIn()) return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8 }}>
                <Button onClick={() => { logout(); refresh(); }}>Log out of ReviewDB</Button>
            </div>
            <BlockedUsers />
        </div>
    );
    if (asking) return <AuthorizePrompt onDone={() => { setAsking(false); refresh(); }} onCancel={() => setAsking(false)} />;
    return <Button onClick={() => setAsking(true)}>Log in to ReviewDB</Button>;
}


// useState for one review. Cinder keeps a component's state by its place in the list, not by `key`: after
// "Next" the review in that place is another one, and must not find a spoiler opened or a question asked.
function useStateOf<T>(id: number | string, init: T): [T, (v: T | ((old: T) => T)) => void] {
    const [kept, keep] = useState<{ id: number | string; value: T; }>({ id, value: init });
    const of = (k: { id: number | string; value: T; }) => k.id === id ? k.value : init;
    return [of(kept), v => keep(k => ({ id, value: typeof v === "function" ? (v as (old: T) => T)(of(k)) : v }))];
}

// A row can move or gain a button between frames. Distinguish the action as well as the
// review, and keep these numbers separate from the positive revisions of the draft.
function useActionRevision(id: number, action: string) {
    return useMemo(() => -clickRevision({}), [id, action]);
}

// An action that asks first, inline: "Delete" becomes "Delete this review? Yes / No".
// One run at a time: a second click on Yes before the first answer is ignored (state changes only
// show on the next render, so the ref guards it).
function ConfirmAction({ id, label, question, run }: { id: number; label: string; question: string; run: () => Promise<unknown>; }) {
    const [asking, setAsking] = useStateOf(id + label, false);
    const [busy, setBusy] = useStateOf(id + label, false);
    const running = useRef(false);
    const generation = reviewSession();
    // Opening the question, confirming it and cancelling it are three different clicks.
    const choice = useMemo(() => ({ answered: false, no: {} }), [id, label, asking]);
    const yes = async () => {
        if (choice.answered || running.current || !canAct(generation)) return;
        choice.answered = true;
        running.current = true;
        setAsking(false);
        setBusy(true);
        try { await run(); } finally { running.current = false; setBusy(false); }
    };
    if (busy) return <span style={{ color: "var(--text-muted)", fontSize: 12, opacity: 0.6 }}>{label}</span>;
    if (!asking) return <span data-click-revision={-clickRevision(choice)} style={{ color: "var(--text-muted)", fontSize: 12 }} onClick={() => setAsking(true)}>{label}</span>;
    return (
        <span style={{ display: "flex", gap: 6, fontSize: 12 }}>
            <span>{question}</span>
            <span style={{ color: "var(--text-danger, #f23f43)" }} data-click-revision={-clickRevision(choice)} onClick={yes}>Yes</span>
            <span style={{ color: "var(--text-muted)" }} data-click-revision={-clickRevision(choice.no)} onClick={() => { choice.answered = true; setAsking(false); }}>No</span>
        </span>
    );
}

// As Vencord's: one vote request at a time (a fast double click counts once), and the shown vote and
// score follow the review again when it is fetched anew.
// An action without a confirm (Unblock), also once per click burst.
function OnceAction({ id, label, run }: { id: number; label: string; run: () => Promise<unknown>; }) {
    const [busy, setBusy] = useStateOf(id + label, false);
    const running = useRef(false);
    const generation = reviewSession();
    const revision = useActionRevision(id, label);
    const go = async () => {
        if (running.current || !canAct(generation)) return;
        running.current = true;
        setBusy(true);
        try { await run(); } finally { running.current = false; setBusy(false); }
    };
    return <span style={{ color: "var(--text-muted)", fontSize: 12, opacity: busy ? 0.6 : 1 }} data-click-revision={revision} onClick={busy ? undefined : go}>{label}</span>;
}

function Votes({ review }: { review: Review; }) {
    const [vote, setVote] = useStateOf<boolean | null>(review.id, review.userVote ?? null);
    const [score, setScore] = useStateOf(review.id, review.score ?? 0);
    const up = useActionRevision(review.id, "up"), down = useActionRevision(review.id, "down");
    const voting = useRef(false);
    const generation = reviewSession();
    useEffect(() => {
        setVote(review.userVote ?? null);
        setScore(review.score ?? 0);
    }, [review.id, review.score, review.userVote]);
    async function submit(isUpvote: boolean) {
        if (voting.current || !canAct(generation)) return;
        if (review.sender.discordID === myId()) return showToast("You cannot vote on your own review.", Toasts.Type.FAILURE);
        voting.current = true;
        try {
            if (vote === isUpvote) {
                if (await deleteReviewVote(review.id)) { setVote(null); setScore(s => s + (isUpvote ? -1 : 1)); }
                return;
            }
            if (await voteReview(review.id, isUpvote)) {
                setScore(s => s + (vote == null ? (isUpvote ? 1 : -1) : (isUpvote ? 2 : -2)));
                setVote(isUpvote);
            }
        } finally {
            voting.current = false;
        }
    }
    return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, fontSize: 12 }}>
            <span style={{ color: vote === true ? "#23a55a" : "var(--text-muted)" }} data-click-revision={up} onClick={() => submit(true)}>▲</span>
            <span style={{ color: score > 0 ? "#23a55a" : score < 0 ? "#f23f43" : "var(--text-muted)" }}>{String(score)}</span>
            <span style={{ color: vote === false ? "#f23f43" : "var(--text-muted)" }} data-click-revision={down} onClick={() => submit(false)}>▼</span>
        </div>
    );
}

const SPOILER = /\|\|[\s\S]+?\|\|/;

// A review's text, cut at 200 characters until "Read more". The dots go in before parsing: after it
// they would be a line of their own. "Show spoilers" shows all of it.
function ReviewText({ id, comment }: { id: number; comment: string; }) {
    const [showAll, setShowAll] = useStateOf(id, false);
    const [showSpoilers, setShowSpoilers] = useStateOf(id, false);
    const more = useActionRevision(id, "more"), spoilers = useActionRevision(id, "spoilers");
    const long = comment.length > 200 && !showAll && !showSpoilers;
    const text = long ? cutText(comment, 200) + "..." : comment;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 14 }}>
            {showSpoilers ? <span>{text}</span> : Parser.parseGuildEventDescription(text)}
            {long && <span style={{ color: "var(--text-link)" }} data-click-revision={more} onClick={() => setShowAll(true)}>Read more</span>}
            {!showSpoilers && SPOILER.test(text) && <span style={{ color: "var(--text-link)" }} data-click-revision={spoilers} onClick={() => setShowSpoilers(true)}>Show spoilers</span>}
        </div>
    );
}

function ReviewComponent({ review, profileId, refetch }: { review: Review; profileId: string; refetch: () => void; }) {
    const signedIn = loggedIn() && review.type !== ReviewType.System;
    const [, setTick] = useState(0);   // block / unblock change rdbUser's list: draw again
    const blocked = isBlocked(review.sender.discordID);
    return (
        <div style={{ display: "flex", gap: 12, paddingTop: 8, paddingBottom: 8 }}>
            {signedIn && <Votes review={review} />}
            <img src={review.sender.profilePhoto || defaultAvatar(review.sender.discordID)} width={40} height={40} style={{ borderRadius: "50%" }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 14 }}>{review.sender.username}</span>
                    {review.type === ReviewType.System && (
                        <span style={{ background: "var(--brand-500, #5865f2)", color: "#ffffff", fontSize: 10, fontWeight: 600, borderRadius: 3, paddingLeft: 4, paddingRight: 4 }}>SYSTEM</span>
                    )}
                    {(review.sender.badges ?? []).map((badge, i) => (
                        <Tooltip key={i} text={badge.name}>
                            {tooltipProps => <img {...tooltipProps} src={badge.icon} width={18} height={18} />}
                        </Tooltip>
                    ))}
                    {signedIn && blocked && (
                        <span style={{ background: "#da373c", color: "#ffffff", fontSize: 10, fontWeight: 600, borderRadius: 3, paddingLeft: 4, paddingRight: 4 }}>BLOCKED</span>
                    )}
                    {!settings.store.hideTimestamps && review.type !== ReviewType.System && (
                        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{new Date(review.timestamp * 1000).toLocaleDateString()}</span>
                    )}
                </div>
                <ReviewText id={review.id} comment={review.comment} />
                {signedIn && (
                    <div style={{ display: "flex", gap: 12 }}>
                        {canDeleteReview(profileId, review) && (
                            <ConfirmAction id={review.id} label="Delete" question="Delete this review?" run={async () => { if (await deleteReview(review.id)) refetch(); }} />
                        )}
                        {canReportReview(review) && <ConfirmAction id={review.id} label="Report" question="Report this review?" run={() => reportReview(review.id)} />}
                        {canBlockReviewAuthor(profileId, review) && (blocked
                            ? <OnceAction id={review.id} label="Unblock" run={async () => { if (await unblockUser(review.sender.discordID)) setTick(t => t + 1); }} />
                            : <ConfirmAction id={review.id} label="Block" question="Block this user? They won't be able to review you again."
                                run={async () => { if (await blockUser(review.sender.discordID)) setTick(t => t + 1); }} />)}
                    </div>
                )}
            </div>
        </div>
    );
}

// Vencord's ReviewsInputComponent: your review of this user or server (ReviewDB keeps one per
// author, so a second one replaces it: "Update review" then, as Vencord's placeholder says). At most
// COMMENT_MAX_LENGTH characters, counted near the limit. Logged out, the login prompt instead.
let nextDraftRevision = 0;
interface ReviewDraft {
    generation: string;
    text: string;
    revision: number;
    busy: boolean;
}

function ReviewInput({ profileId, name, isAuthor, refetch, draft }: {
    profileId: string; name: string; isAuthor: boolean; refetch: () => void; draft: ReviewDraft;
}) {
    const [, setTick] = useState(0);
    const [asking, setAsking] = useState(false);
    const { text, revision, busy } = draft;
    const setText = (value: string) => {
        if (draft.generation !== reviewSession()) return;
        draft.revision = ++nextDraftRevision;
        draft.text = value;
        setTick(t => t + 1);
    };
    if (!loggedIn()) {
        if (asking) return <AuthorizePrompt onDone={() => { setAsking(false); setTick(t => t + 1); refetch(); }} onCancel={() => setAsking(false)} />;
        return <Button size="small" onClick={() => setAsking(true)}>Log in to ReviewDB to write a review</Button>;
    }
    const comment = text.trim();
    const tooLong = comment.length > COMMENT_MAX_LENGTH;
    const submit = async () => {
        if (!canAct(draft.generation)) return;
        if (!comment || tooLong || draft.busy || draft.revision !== revision) return;
        draft.busy = true;
        setTick(t => t + 1);
        try {
            if (await addReview(profileId, comment)) {
                if (draft.revision === revision) setText("");
                refetch();
            }
        } finally {
            draft.busy = false;
            setTick(t => t + 1);
        }
    };
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <div style={{ flexGrow: 1 }}>
                    <TextArea rows={1} id={`review-draft-${draft.generation}`} value={text} onChange={setText}
                        placeholder={isAuthor ? `Update review for @${name}` : `Review @${name}`} />
                </div>
                <Button data-click-revision={revision} size="small" disabled={busy || !comment || tooLong} onClick={submit}>{busy ? "Sending..." : isAuthor ? "Update" : "Submit"}</Button>
            </div>
            {comment.length > COMMENT_MAX_LENGTH - 100 && (
                <span style={{ fontSize: 12, color: tooLong ? "var(--text-danger, #f23f43)" : "var(--text-muted)" }}>
                    {`${comment.length}/${COMMENT_MAX_LENGTH}${tooLong ? " (too long)" : ""}`}
                </span>
            )}
        </div>
    );
}

function ReviewsModal({ modalProps, discordId, name, type }: { modalProps: any; discordId: string; name: string; type: ReviewType; }) {
    // The pager can appear or disappear on refetch. Keep the draft with this modal,
    // since Cinder keeps a component's own state by its position among the children.
    const saved = useRef<ReviewDraft | null>(null);
    const generation = reviewSession();
    if (saved.current?.generation !== generation) {
        saved.current = { generation, text: "", revision: ++nextDraftRevision, busy: false };
    }
    const draft = saved.current;
    const [page, setPage] = useState(1);
    const previous = useActionRevision(page, "previous"), next = useActionRevision(page, "next");
    const [data, setData] = useState<UserReviewsData | null>(null);
    const [fetches, setFetches] = useState(0);
    const refetch = () => setFetches(n => n + 1);
    const [, setUserTick] = useState(0);
    // Opened before your ReviewDB account came back (or its fetch failed): ask now, so the Blocked
    // tags and Block show.
    useEffect(() => {
        let live = true;
        if (loggedIn() && !currentRdbUser()) refreshUser().then(u => { if (live && u) setUserTick(t => t + 1); });
        return () => { live = false; };
    }, []);
    useEffect(() => {
        let live = true;
        getReviews(discordId, { offset: (page - 1) * REVIEWS_PER_PAGE, limit: REVIEWS_PER_PAGE, fetchVotes: loggedIn() }).then(d => {
            if (!live || draft.generation !== reviewSession()) return;
            const last = Math.ceil(d.reviewCount / REVIEWS_PER_PAGE);
            // Deleting the only review on the last page can remove that page.
            // Look at the server's count before hiding blocked reviews.
            if (last > 0 && page > last && !d.hasOptedOut) {
                setData(null);
                setPage(last);
                return;
            }
            setData({ ...d, reviews: arrange(d.reviews ?? []) });
        });
        return () => { live = false; };
    }, [page, fetches]);

    const reviewCount = data?.reviewCount ?? 0;
    const pages = Math.max(1, Math.ceil(reviewCount / REVIEWS_PER_PAGE));
    return (
        <Modal {...modalProps} size="lg" title={`${name}'s Reviews${reviewCount ? ` (${reviewCount} Reviews)` : ""}`}>
            <div style={{ display: "flex", flexDirection: "column", maxHeight: 480, overflowY: "auto" }}>
                {!data && <span style={{ color: "var(--text-muted)" }}>Loading reviews...</span>}
                {data?.reviews.map(review => <ReviewComponent key={review.id} review={review} profileId={discordId} refetch={refetch} />)}
                {data && data.reviews.length === 0 && (
                    <span style={{ color: "var(--text-muted)" }}>
                        {data.hasOptedOut ? "This user opted out of ReviewDB."
                            : reviewCount > 0 ? "No visible reviews on this page."
                                : `Looks like nobody reviewed this ${type === ReviewType.User ? "user" : "server"} yet. You could be the first!`}
                    </span>
                )}
            </div>
            {pages > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, paddingTop: 12 }}>
                    <Button size="small" disabled={page <= 1} data-click-revision={previous} onClick={() => setPage(page - 1)}>Previous</Button>
                    <span style={{ color: "var(--text-muted)" }}>{`Page ${page} of ${pages}`}</span>
                    <Button size="small" disabled={page >= pages} data-click-revision={next} onClick={() => setPage(page + 1)}>Next</Button>
                </div>
            )}
            {data && !data.hasOptedOut && (
                <div style={{ paddingTop: 12 }}>
                    <ReviewInput draft={draft} profileId={discordId} name={name} isAuthor={data.reviews.some(r => r.type !== ReviewType.System && r.sender?.discordID === myId())} refetch={refetch} />
                </div>
            )}
        </Modal>
    );
}

// Votes, hidden reviews, permissions and unsent text all belong to the account that opened the window.
const reviewWindows = new Map<string, string>();
function dismissReviews(all = false) {
    if (all) {
        reviewEpoch++;
        loads++;
    }
    for (const [key, generation] of reviewWindows) {
        if (all || generation !== reviewSession()) {
            reviewWindows.delete(key);
            closeModal(key);
        }
    }
}

export function openReviewsModal(discordId: string, name: string, type: ReviewType) {
    const generation = reviewSession();
    const key = openModal(props => generation === reviewSession()
        ? <ReviewsModal modalProps={props} discordId={discordId} name={name} type={type} />
        : null, { onCloseCallback: () => { reviewWindows.delete(key); } });
    if (hasModalOpen(key)) reviewWindows.set(key, generation);
}

const UserContext: NavContextMenuPatchCallback = (children, { user }) => {
    if (!user?.id) return;
    children.push(
        <Menu.MenuItem
            id="vc-rdb-user-reviews"
            label="View Reviews"
            icon="WindowLaunch"
            freshNavAction action={() => openReviewsModal(user.id, user.username ?? user.id, ReviewType.User)}
        />
    );
};

export default definePlugin({
    name: "ReviewDB",
    description: "Choose View Reviews from a user or server menu. Sign in to ReviewDB to write a review.",
    tags: ["Friends", "Servers"],
    authors: [Devs.mantikafasi, Devs.Ven],
    privacy: [
        { text: "Asks ReviewDB for the reviews of a person or server when you open them.",
          contacts: ["manti.vendicated.dev"] },
        { text: "Sends the reviews you write to ReviewDB, where others see them with your name." },
        { text: "When you are logged in, asks ReviewDB for your account and new reviews each time Discord connects." },
    ],
    security: [
        { text: "Keeps your ReviewDB login on this computer." },
    ],
    requires: ["signin"],
    uses: ["image.paint", "notice"],
    settings,

    // Vencord waits 4 s after start; here the account is checked once the login is known: at start
    // when Discord is already connected, else on CONNECTION_OPEN (which an account switch fires too).
    start() { accountReady(); },
    stop() { dismissReviews(true); },
    flux: {
        CONNECTION_OPEN() { dismissReviews(); accountReady(); },
        LOGOUT() { dismissReviews(true); },
    },

    contextMenus: {
        "user-context": UserContext,
        "user-profile-actions": UserContext,
        "guild-context"(children, { guild }) {
            if (!guild?.id) return;
            children.push(
                <Menu.MenuItem
                    id="vc-rdb-server-reviews"
                    label="View Reviews"
                    icon="WindowLaunch"
                    freshNavAction action={() => openReviewsModal(guild.id, guild.name ?? guild.id, ReviewType.Server)}
                />
            );
        },
    },
});

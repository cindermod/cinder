/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's ReviewDB (Devs.mantikafasi, Devs.Ven). "View Reviews" in the user and
 * server menus opens the reviews modal: ReviewDB's reviews of that user or server, 50 a page,
 * system messages first, reviews by users you blocked left out (setting), with the author's avatar,
 * name, ReviewDB badges, date and text ("Read more" past 200 characters).
 * Logged in, the modal also writes a review, votes, deletes and reports, as Vencord's.
 * The login is Vencord's: an OAuth grant of the identify scope to ReviewDB's Discord app, its code
 * traded for a ReviewDB token. Vencord shows Discord's authorize modal; Cinder has none, so it asks
 * in the reviews modal or the plugin's settings itself (naming the app and the scope) and nothing is
 * granted without that click. The grant goes through Phoenix's REST client (Cinder never reads the
 * Discord token), and the code only to ReviewDB's own redirect URL. The ReviewDB token is kept as
 * Vencord keeps it: in DataStore ("rdb-auth", per Discord account), which backups and settings
 * exports never include, read again when the account changes; never logged. Log out clears it. Without a login the plugin is read-only.
 * Confirms are inline (no modal over the modal), so where the reviews modal can't open, neither can
 * writing.
 * Not ported: blocking review authors, the new-review notice and ban notices; the "User Reviews"
 * card in profile popouts (Phoenix's profile is native). Review text is shown as written, without
 * Discord's markdown.
 */

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Button, Menu, Modal, openModal, RelationshipStore, RestAPI, showToast, TextArea, Toasts, UserStore, useEffect, useState } from "@webpack/common";

const API_URL = "https://manti.vendicated.dev/api/reviewdb";
// Vencord's authorize modal's values: ReviewDB's Discord app, the identify scope, ReviewDB's redirect.
export const CLIENT_ID = "915703782174752809";
export const REDIRECT_URI = `${API_URL}/auth`;
const CLIENT_MOD = "cinder";   // Vencord sends "vencord": ReviewDB records which mod a login came from
export const REVIEWS_PER_PAGE = 50;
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
        description: "Notify about new reviews on startup (not on Cinder yet)",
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
    // Where earlier builds kept the login: moved to DataStore at start and emptied (settings.json
    // goes into backups). Never shown or logged.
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
            const mine = new Map((await votes).map(v => [v.reviewID, v.isUpvote]));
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

async function saveToken(uid: string, value: string) {
    const all = (await DataStore.get<Record<string, { token: string; }>>(AUTH_KEY)) ?? {};
    if (value) all[uid] = { token: value };
    else delete all[uid];
    await DataStore.set(AUTH_KEY, all);
}

// The current account's token, at start and whenever the account may have changed
// (CONNECTION_OPEN); a token an earlier build left in settings.json moves to DataStore first.
export async function loadToken() {
    const uid = myId();
    if (!uid) { token = tokenUser = ""; return; }
    const legacy = settings.store.token;
    if (legacy) {
        await saveToken(uid, legacy);
        settings.store.token = "";
    }
    const all = (await DataStore.get<Record<string, { token: string; }>>(AUTH_KEY)) ?? {};
    token = all[uid]?.token ?? "";
    tokenUser = uid;
}

export const loggedIn = () => !!token && tokenUser === myId();

export async function logout() {
    const uid = tokenUser || myId();
    token = "";
    if (uid) await saveToken(uid, "");
    showToast("Logged out of ReviewDB", Toasts.Type.SUCCESS);
}

// Vencord's authorize modal's flow, run only from the Authorize button of AuthorizePrompt: Discord
// grants ReviewDB's app the identify scope and answers with ReviewDB's redirect URL and a code;
// ReviewDB trades that for its token.
let authorizing = false;
export async function login(): Promise<boolean> {
    if (authorizing) return false;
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
        let url: URL | null = null;
        try { url = new URL(String(location)); } catch { }
        // The code goes only to ReviewDB's own redirect, whatever came back.
        if (!url || `${url.origin}${url.pathname}` !== REDIRECT_URI || !url.searchParams.get("code")) {
            showToast("Discord didn't authorize ReviewDB. Try again later.", Toasts.Type.FAILURE);
            return false;
        }
        url.searchParams.append("clientMod", CLIENT_MOD);
        const res = await fetch(url.toString(), { headers: { Accept: "application/json" } }).catch(() => null);
        const data = await res?.json().catch(() => null);
        if (!res?.ok || typeof data?.token !== "string" || !data.token) {
            showToast(data?.message ?? "An error occured while authorizing", Toasts.Type.FAILURE);
            return false;
        }
        const uid = myId();
        if (!uid) return false;
        token = data.token;
        tokenUser = uid;
        await saveToken(uid, data.token);
        showToast("Logged in to ReviewDB", Toasts.Type.SUCCESS);
        return true;
    } finally {
        authorizing = false;
    }
}

// ---- writing (Vencord's reviewDbApi): with the token; failures are toasts, null.
async function rdbRequest<T = any>(path: string, options: { method?: string; body?: unknown; } = {}): Promise<T | null> {
    const headers: Record<string, string> = { Accept: "application/json", Authorization: loggedIn() ? token : "" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(API_URL + path, {
        method: options.method ?? "GET", headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }).catch(() => null);
    if (!res) {
        showToast("Network error: Failed to connect to ReviewDB.", Toasts.Type.FAILURE);
        return null;
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
        showToast(data?.message ?? `ReviewDB: Request failed with status ${res.status}`, Toasts.Type.FAILURE);
        return null;
    }
    return data as T;
}

export async function addReview(userid: string, comment: string) {
    if (!loggedIn()) return null;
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
    return (await rdbRequest(`/users/${id}/reviews/votes`))?.votes ?? [];
}

// Vencord's utils: who may delete (the profile's owner, the author) or report (not the author).
// ReviewDB admins are not known here (Vencord reads them from the login's user).
const myId = () => UserStore.getCurrentUser()?.id;
export const canDeleteReview = (profileId: string, review: Review) =>
    review.type !== ReviewType.System && (myId() === profileId || review.sender.discordID === myId());
export const canReportReview = (review: Review) => review.type !== ReviewType.System && review.sender.discordID !== myId();

// ---- the login prompt: the explicit confirm, naming the app and what it gets.
function AuthorizePrompt({ onDone, onCancel }: { onDone?: () => void; onCancel?: () => void; }) {
    const [busy, setBusy] = useState(false);
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12, borderRadius: 8, background: "var(--background-secondary)" }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Log in to ReviewDB?</span>
            <span style={{ fontSize: 14 }}>
                {"This authorizes ReviewDB's Discord app (ReviewDB, application " + CLIENT_ID + ") with the identify scope: it can see your username, avatar and id, nothing else. ReviewDB puts your name on the reviews you write. You can remove it any time under Authorized Apps in Discord's settings, and Log out here forgets the login."}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
                <Button size="small" disabled={busy} onClick={async () => {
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

function AccountSettings() {
    const [, setTick] = useState(0);
    const [asking, setAsking] = useState(false);
    const refresh = () => setTick(t => t + 1);
    if (loggedIn()) return <Button onClick={() => { logout(); refresh(); }}>Log out of ReviewDB</Button>;
    if (asking) return <AuthorizePrompt onDone={() => { setAsking(false); refresh(); }} onCancel={() => setAsking(false)} />;
    return <Button onClick={() => setAsking(true)}>Log in to ReviewDB</Button>;
}


// An action that asks first, inline: "Delete" becomes "Delete this review? Yes / No".
function ConfirmAction({ label, question, run }: { label: string; question: string; run: () => Promise<unknown>; }) {
    const [asking, setAsking] = useState(false);
    if (!asking) return <span style={{ color: "var(--text-muted)", fontSize: 12 }} onClick={() => setAsking(true)}>{label}</span>;
    return (
        <span style={{ display: "flex", gap: 6, fontSize: 12 }}>
            <span>{question}</span>
            <span style={{ color: "var(--text-danger, #f23f43)" }} onClick={async () => { setAsking(false); await run(); }}>Yes</span>
            <span style={{ color: "var(--text-muted)" }} onClick={() => setAsking(false)}>No</span>
        </span>
    );
}

function Votes({ review }: { review: Review; }) {
    const [vote, setVote] = useState<boolean | null>(review.userVote ?? null);
    const [score, setScore] = useState(review.score ?? 0);
    async function submit(isUpvote: boolean) {
        if (review.sender.discordID === myId()) return showToast("You cannot vote on your own review.", Toasts.Type.FAILURE);
        if (vote === isUpvote) {
            if (await deleteReviewVote(review.id)) { setVote(null); setScore(s => s + (isUpvote ? -1 : 1)); }
            return;
        }
        if (await voteReview(review.id, isUpvote)) {
            setScore(s => s + (vote == null ? (isUpvote ? 1 : -1) : (isUpvote ? 2 : -2)));
            setVote(isUpvote);
        }
    }
    return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, fontSize: 12 }}>
            <span style={{ color: vote === true ? "#23a55a" : "var(--text-muted)" }} onClick={() => submit(true)}>▲</span>
            <span style={{ color: score > 0 ? "#23a55a" : score < 0 ? "#f23f43" : "var(--text-muted)" }}>{String(score)}</span>
            <span style={{ color: vote === false ? "#f23f43" : "var(--text-muted)" }} onClick={() => submit(false)}>▼</span>
        </div>
    );
}

function ReviewComponent({ review, profileId, refetch }: { review: Review; profileId: string; refetch: () => void; }) {
    const [showAll, setShowAll] = useState(false);
    const long = review.comment.length > 200 && !showAll;
    const signedIn = loggedIn() && review.type !== ReviewType.System;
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
                    {(review.sender.badges ?? []).map((badge, i) => <img key={i} src={badge.icon} width={18} height={18} />)}
                    {!settings.store.hideTimestamps && review.type !== ReviewType.System && (
                        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{new Date(review.timestamp * 1000).toLocaleDateString()}</span>
                    )}
                </div>
                <span style={{ fontSize: 14 }}>{long ? review.comment.substring(0, 200) + "..." : review.comment}</span>
                {long && <span style={{ color: "var(--text-link)", fontSize: 14 }} onClick={() => setShowAll(true)}>Read more</span>}
                {signedIn && (
                    <div style={{ display: "flex", gap: 12 }}>
                        {canDeleteReview(profileId, review) && (
                            <ConfirmAction label="Delete" question="Delete this review?" run={async () => { if (await deleteReview(review.id)) refetch(); }} />
                        )}
                        {canReportReview(review) && <ConfirmAction label="Report" question="Report this review?" run={() => reportReview(review.id)} />}
                    </div>
                )}
            </div>
        </div>
    );
}

// Vencord's ReviewsInputComponent: your review of this user or server (ReviewDB keeps one per
// author, so a second one replaces it). Logged out, the login prompt instead.
function ReviewInput({ profileId, name, refetch }: { profileId: string; name: string; refetch: () => void; }) {
    const [, setTick] = useState(0);
    const [asking, setAsking] = useState(false);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    if (!loggedIn()) {
        if (asking) return <AuthorizePrompt onDone={() => { setAsking(false); setTick(t => t + 1); refetch(); }} onCancel={() => setAsking(false)} />;
        return <Button size="small" onClick={() => setAsking(true)}>Log in to ReviewDB to write a review</Button>;
    }
    const submit = async () => {
        const comment = text.trim();
        if (!comment || busy) return;
        setBusy(true);
        const res = await addReview(profileId, comment);
        setBusy(false);
        if (res) { setText(""); refetch(); }
    };
    return (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <div style={{ flexGrow: 1 }}>
                <TextArea value={text} onChange={setText} placeholder={`Review @${name}`} />
            </div>
            <Button size="small" disabled={busy || !text.trim()} onClick={submit}>{busy ? "Sending..." : "Submit"}</Button>
        </div>
    );
}

function ReviewsModal({ modalProps, discordId, name, type }: { modalProps: any; discordId: string; name: string; type: ReviewType; }) {
    const [page, setPage] = useState(1);
    const [data, setData] = useState<UserReviewsData | null>(null);
    const [fetches, setFetches] = useState(0);
    const refetch = () => setFetches(n => n + 1);
    useEffect(() => {
        let live = true;
        getReviews(discordId, { offset: (page - 1) * REVIEWS_PER_PAGE, limit: REVIEWS_PER_PAGE, fetchVotes: loggedIn() }).then(d => {
            if (live) setData({ ...d, reviews: arrange(d.reviews ?? []) });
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
                        {data.hasOptedOut ? "This user opted out of ReviewDB." : `Looks like nobody reviewed this ${type === ReviewType.User ? "user" : "server"} yet.`}
                    </span>
                )}
            </div>
            {pages > 1 && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, paddingTop: 12 }}>
                    <Button size="small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                    <span style={{ color: "var(--text-muted)" }}>{`Page ${page} of ${pages}`}</span>
                    <Button size="small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
                </div>
            )}
            {data && !data.hasOptedOut && (
                <div style={{ paddingTop: 12 }}>
                    <ReviewInput profileId={discordId} name={name} refetch={refetch} />
                </div>
            )}
        </Modal>
    );
}

export function openReviewsModal(discordId: string, name: string, type: ReviewType) {
    openModal(props => <ReviewsModal modalProps={props} discordId={discordId} name={name} type={type} />);
}

export default definePlugin({
    name: "ReviewDB",
    description: "Review other users (Adds a new settings to profiles)",
    tags: ["Friends", "Servers"],
    authors: [Devs.mantikafasi, Devs.Ven],
    settings,

    start() { loadToken(); },
    flux: { CONNECTION_OPEN() { loadToken(); } },

    contextMenus: {
        "user-context"(children, { user }) {
            if (!user?.id) return;
            children.push(
                <Menu.MenuItem
                    id="vc-rdb-user-reviews"
                    label="View Reviews"
                    icon="Quote"
                    action={() => openReviewsModal(user.id, user.username ?? user.id, ReviewType.User)}
                />
            );
        },
        "guild-context"(children, { guild }) {
            if (!guild?.id) return;
            children.push(
                <Menu.MenuItem
                    id="vc-rdb-server-reviews"
                    label="View Reviews"
                    icon="Quote"
                    action={() => openReviewsModal(guild.id, guild.name ?? guild.id, ReviewType.Server)}
                />
            );
        },
    },
});

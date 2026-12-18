/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's ReviewDB (Devs.mantikafasi, Devs.Ven), read-only. "View Reviews" in the
 * user and server menus opens the reviews modal: ReviewDB's reviews of that user or server, 50 a
 * page, system messages first, reviews by users you blocked left out (setting), with the author's
 * avatar, name, ReviewDB badges, date and text ("Read more" past 200 characters).
 * Not ported: writing, voting on, reporting and deleting reviews, blocking review authors and the
 * new-review notice, which all need a ReviewDB login (an OAuth grant to ReviewDB's Discord app,
 * done in Vencord's authorize modal); the "User Reviews" card in profile popouts (Phoenix's profile
 * is native). Review text is shown as written, without Discord's markdown.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Button, Menu, Modal, openModal, RelationshipStore, showToast, Toasts, useEffect, useState } from "@webpack/common";

const API_URL = "https://manti.vendicated.dev/api/reviewdb";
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
        description: "Notify about new reviews on startup (needs a ReviewDB login, not on Cinder yet)",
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

// As Vencord's getReviews (without votes, which need a login): on failure a toast, and the
// message as a review from ReviewDB.
export async function getReviews(id: string, { limit, offset = 0 }: { limit?: number; offset?: number; } = {}): Promise<UserReviewsData> {
    let flags = 0;
    if (!settings.store.showWarning) flags |= WarningFlag;
    const params = new URLSearchParams();
    if (flags) params.append("flags", String(flags));
    if (offset) params.append("offset", String(offset));
    if (limit) params.append("limit", String(limit));

    let req: Response | null = null;
    try {
        req = await fetch(`${API_URL}/users/${id}/reviews?${params}`);
    } catch { }
    if (req?.ok) {
        try { return await req.json() as UserReviewsData; } catch { }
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

const dateFormat = new Intl.DateTimeFormat();

function ReviewComponent({ review }: { review: Review; }) {
    const [showAll, setShowAll] = useState(false);
    const long = review.comment.length > 200 && !showAll;
    return (
        <div style={{ display: "flex", gap: 12, paddingTop: 8, paddingBottom: 8 }}>
            <img src={review.sender.profilePhoto || defaultAvatar(review.sender.discordID)} width={40} height={40} style={{ borderRadius: "50%" }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontWeight: 600, fontSize: 14 }}>{review.sender.username}</span>
                    {review.type === ReviewType.System && (
                        <span style={{ background: "var(--brand-500, #5865f2)", color: "#ffffff", fontSize: 10, fontWeight: 600, borderRadius: 3, paddingLeft: 4, paddingRight: 4 }}>SYSTEM</span>
                    )}
                    {(review.sender.badges ?? []).map((badge, i) => <img key={i} src={badge.icon} width={18} height={18} />)}
                    {!settings.store.hideTimestamps && review.type !== ReviewType.System && (
                        <span style={{ color: "var(--text-muted)", fontSize: 12 }}>{dateFormat.format(review.timestamp * 1000)}</span>
                    )}
                </div>
                <span style={{ fontSize: 14 }}>{long ? review.comment.substring(0, 200) + "..." : review.comment}</span>
                {long && <span style={{ color: "var(--text-link)", fontSize: 14 }} onClick={() => setShowAll(true)}>Read more</span>}
            </div>
        </div>
    );
}

function ReviewsModal({ modalProps, discordId, name, type }: { modalProps: any; discordId: string; name: string; type: ReviewType; }) {
    const [page, setPage] = useState(1);
    const [data, setData] = useState<UserReviewsData | null>(null);
    useEffect(() => {
        let live = true;
        getReviews(discordId, { offset: (page - 1) * REVIEWS_PER_PAGE, limit: REVIEWS_PER_PAGE }).then(d => {
            if (live) setData({ ...d, reviews: arrange(d.reviews ?? []) });
        });
        return () => { live = false; };
    }, [page]);

    const reviewCount = data?.reviewCount ?? 0;
    const pages = Math.max(1, Math.ceil(reviewCount / REVIEWS_PER_PAGE));
    return (
        <Modal {...modalProps} size="lg" title={`${name}'s Reviews${reviewCount ? ` (${reviewCount} Reviews)` : ""}`}>
            <div style={{ display: "flex", flexDirection: "column", maxHeight: 480, overflowY: "auto" }}>
                {!data && <span style={{ color: "var(--text-muted)" }}>Loading reviews...</span>}
                {data?.reviews.map(review => <ReviewComponent key={review.id} review={review} />)}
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

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Vencord: src/plugins/serverInfo/GuildInfoModal.tsx, on Cinder's element trees. Phoenix's guild
 * records keep Discord's own (snake_case) field names; the camelCase ones are tried first.
 */

import { Settings } from "@api/Settings";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { getGuildAcronym, openImageModal } from "@utils/discord";
import { useAwaiter } from "@utils/react";
import { ChannelStore, GuildMemberStore, GuildRoleStore, IconUtils, Modal, openModal, PermissionsBits, PermissionStore, RelationshipStore, SnowflakeUtils, TabBar, Timestamp, useEffect, UserStore, UserUtils, useState } from "@webpack/common";

import { UserRow } from "./UserRow";

export function openGuildInfoModal(guild: any) {
    openModal(props => <GuildInfoModal guild={guild} modalProps={props} />);
}

const enum Tabs {
    ServerInfo,
    Friends,
    BlockedUsers,
    IgnoredUsers
}

const field = (guild: any, camel: string, snake: string) => guild[camel] ?? guild[snake];

function renderTimestamp(timestamp: number) {
    return <Timestamp timestamp={new Date(timestamp)} />;
}

function GuildInfoModal({ guild, modalProps }: { guild: any; modalProps: any; }) {
    const [friendCount, setFriendCount] = useState<number>();
    const [blockedCount, setBlockedCount] = useState<number>();
    const [ignoredCount, setIgnoredCount] = useState<number>();

    const [currentTab, setCurrentTab] = useState(Tabs.ServerInfo);

    const banner = field(guild, "banner", "banner");
    const bannerUrl = banner
        ? `https://cdn.discordapp.com/banners/${guild.id}/${banner}.${String(banner).startsWith("a_") ? "gif" : "png"}?size=1024`
        : null;
    const icon = field(guild, "icon", "icon");
    const iconUrl = icon
        ? `https://cdn.discordapp.com/icons/${guild.id}/${icon}.${String(icon).startsWith("a_") ? "gif" : "png"}?size=128`
        : null;

    return (
        <Modal
            {...modalProps}
            size="lg"
            title={
                <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 16 }}>
                    {iconUrl
                        ? <img
                            src={iconUrl}
                            alt="Server icon"
                            style={{ width: 48, height: 48, borderRadius: "50%" }}
                            onClick={() => openImageModal({
                                url: iconUrl.replace(/size=\d+/, "size=512"),
                                height: 512,
                                width: 512,
                            })}
                        />
                        : <div style={{ width: 48, height: 48, borderRadius: 24, background: "#1e1f22", color: "#f2f3f5", fontSize: 16, display: "flex", justifyContent: "center", alignItems: "center" }}>
                            {getGuildAcronym(guild)}
                        </div>
                    }
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <Heading>{guild.name}</Heading>
                        {guild.description && <Paragraph>{guild.description}</Paragraph>}
                    </div>
                </div>
            }
            input={
                <TabBar
                    type="top"
                    look="brand"
                    selectedItem={currentTab}
                    onItemSelect={setCurrentTab}
                >
                    <TabBar.Item id={Tabs.ServerInfo}>
                        Server Info
                    </TabBar.Item>
                    <TabBar.Item id={Tabs.Friends}>
                        Friends{friendCount !== undefined ? ` (${friendCount})` : ""}
                    </TabBar.Item>
                    <TabBar.Item id={Tabs.BlockedUsers}>
                        Blocked Users{blockedCount !== undefined ? ` (${blockedCount})` : ""}
                    </TabBar.Item>
                    <TabBar.Item id={Tabs.IgnoredUsers}>
                        Ignored Users{ignoredCount !== undefined ? ` (${ignoredCount})` : ""}
                    </TabBar.Item>
                </TabBar>
            }
        >
            {bannerUrl && currentTab === Tabs.ServerInfo && (
                // Vencord: 334px high, 240:135 (the banner's own 16:9, so nothing is cropped).
                <img
                    src={bannerUrl}
                    alt="Server banner"
                    style={{ width: 594, height: 334 }}
                    onClick={() => openImageModal({ url: bannerUrl, width: 1024, height: 576 })}
                />
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {currentTab === Tabs.ServerInfo && <ServerInfoTab guild={guild} />}
                {currentTab === Tabs.Friends && <UserList guild={guild} ids={RelationshipStore.getFriendIDs()} setCount={setFriendCount} />}
                {currentTab === Tabs.BlockedUsers && <UserList guild={guild} ids={RelationshipStore.getBlockedIDs()} setCount={setBlockedCount} />}
                {currentTab === Tabs.IgnoredUsers && <UserList guild={guild} ids={RelationshipStore.getIgnoredIDs()} setCount={setIgnoredCount} />}
            </div>
        </Modal>
    );
}

// The owner can come from UserUtils without a matching UserStore entry.
function Owner({ owner, guildId }: { owner: any; guildId: string; }) {
    const avatar = GuildMemberStore.getMember(guildId, owner.id)?.avatar;
    const avatarUrl = (size: number) => avatar
        ? IconUtils.getGuildMemberAvatarURLSimple({ guildId, userId: owner.id, avatar, size, canAnimate: true })
        : IconUtils.getUserAvatarURL(owner, true, size);
    return (
        <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 3 }}>
            <img
                src={avatarUrl(128)}
                alt="Server owner avatar"
                style={{ width: 20, height: 20, borderRadius: "50%" }}
                onClick={() => openImageModal({ url: avatarUrl(512), height: 512, width: 512 })}
            />
            <span style={{ background: "var(--mention-background, rgba(88, 101, 242, 0.3))", color: "var(--mention-foreground, #c9cdfb)", borderRadius: 3, padding: "0 2px" }}>
                @{owner.globalName ?? owner.global_name ?? owner.username}
            </span>
        </div>
    );
}

function ServerInfoTab({ guild }: { guild: any; }) {
    const ownerId = field(guild, "ownerId", "owner_id");
    const [owner, , loading] = useAwaiter(() => ownerId ? UserUtils.getUser(ownerId) : Promise.resolve(null), {
        deps: [ownerId],
        fallbackValue: null
    });

    const joinedAt = field(guild, "joinedAt", "joined_at");
    const vanity = field(guild, "vanityURLCode", "vanity_url_code");
    // Vencord counts GuildChannelStore's channels: the ones you can see (all of them with
    // ShowHiddenChannels), threads not included. Vencord shows one less, taking off a category Discord no longer counts.
    const showHidden = Settings.plugins.ShowHiddenChannels?.enabled;
    const channels = Object.values(ChannelStore.getMutableGuildChannelsForGuild(guild.id) ?? {})
        .filter((c: any) => !c.isThread?.() && (showHidden || PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c))).length;

    const roles = GuildRoleStore.getSortedRoles(guild.id);
    const Fields = {
        "Server Owner": owner && (owner.username || owner.globalName || owner.global_name) ? <Owner owner={owner} guildId={guild.id} /> : loading ? "Loading..." : "Couldn't load",
        "Created At": renderTimestamp(SnowflakeUtils.extractTimestamp(guild.id)),
        "Joined At": joinedAt ? renderTimestamp(new Date(joinedAt).getTime()) : "-", // Not available in lurked guild
        "Vanity Link": vanity ? <span style={{ color: "var(--text-link)" }}>{`discord.gg/${vanity}`}</span> : "-",
        "Preferred Locale": field(guild, "preferredLocale", "preferred_locale") || "-",
        "Verification Level": ["None", "Low", "Medium", "High", "Highest"][field(guild, "verificationLevel", "verification_level")] || "?",
        "Server Boosts": `${field(guild, "premiumSubscriberCount", "premium_subscription_count") ?? 0} (Level ${field(guild, "premiumTier", "premium_tier") ?? 0})`,
        "Channels": String(channels || "?"),
        "Roles": roles.length ? String(roles.filter(role => role.id !== guild.id).length) : "?",
    };

    // Vencord's grid: three pairs to a row.
    const pairs = Object.entries(Fields);
    const rows = [] as (typeof pairs)[];
    for (let i = 0; i < pairs.length; i += 3) rows.push(pairs.slice(i, i + 3));

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {rows.map(row => (
                <div style={{ display: "flex", flexDirection: "row", gap: 16 }}>
                    {row.map(([name, node]) => (
                        <div style={{ display: "flex", flexDirection: "column", width: 240 }} key={name}>
                            <Heading className={Margins.bottom8}>{name}</Heading>
                            {typeof node === "string" ? <span>{node}</span> : node}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}

function UserList({ guild, ids, setCount }: { guild: any; ids: string[]; setCount(count: number): void; }) {
    const members = ids.filter(id => GuildMemberStore.isMember(guild.id, id) && UserStore.getUser(id));

    // The same list renders for several tabs. Equal totals still need to update the new tab.
    useEffect(() => setCount(members.length), [setCount, members.length]);

    return <>{members.map(id => <UserRow key={id} id={id} guildId={guild.id} />)}</>;
}

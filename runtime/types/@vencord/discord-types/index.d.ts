// Discord's objects as Cinder delivers them: the fields of Discord's own data (snake_case), and what
// runtime/js/cinder/stores.js adds to them in Vencord's names. A field that Discord can leave out is optional.
// What only Vencord has is listed as "Not on Cinder", with what to use instead.
// Names and shapes after Vencord's packages/discord-types (LGPL-3.0-or-later), see THIRD_PARTY_NOTICES.md.
import type {
    ActivityFlags, ActivityStatusDisplayType, ActivityType, ChannelFlags, ChannelType, ForumLayout, GuildDefaultMessageNotifications,
    GuildExplicitContentFilter, GuildMFALevel, GuildMemberFlags, GuildNSFWLevel, GuildPremiumTier, GuildVerificationLevel,
    MessageFlags, MessageReferenceType, MessageType, PermissionOverwriteType, PremiumType, RelationshipType, RoleFlags,
    StickerFormatType, StickerType, SystemChannelFlags, UserFlags, VideoQualityMode,
} from "./enums";
export * from "./enums";

/** The decoration around a person's picture. */
export interface AvatarDecorationData {
    asset: string;
    sku_id?: string;
    skuId?: string;
    /** In seconds: when it ends, if it does. */
    expires_at?: number | null;
}

/** The colours and the font that a person chose for their name. */
export interface DisplayNameStyles {
    colors: number[];
    effect_id: number;
    font_id: number;
}

/** The server tag next to a person's name. */
export interface PrimaryGuild {
    identity_guild_id: string | null;
    identity_enabled: boolean | null;
    tag: string | null;
    badge: string | null;
}

/** A person as Discord sends them, without Cinder's additions. */
export interface UserJSON {
    id: string;
    username: string;
    /** `"0"` for everyone with a new username. */
    discriminator?: string;
    global_name?: string | null;
    /** The picture's hash, or `null`. For its address use `getAvatarURL()`. */
    avatar?: string | null;
    banner?: string | null;
    accent_color?: number | null;
    avatar_decoration_data?: AvatarDecorationData | null;
    display_name_styles?: DisplayNameStyles | null;
    primary_guild?: PrimaryGuild | null;
    /** `true` for a bot. */
    bot?: boolean;
    system?: boolean;
    public_flags?: UserFlags;
    /** Only for the account that is signed in. */
    flags?: UserFlags;
    /** Only for the account that is signed in: its kind of Nitro. */
    premium_type?: PremiumType;
}

/** The picture behind a person in lists. */
export interface Nameplate {
    /** The start of its address at Discord. */
    asset?: string;
    skuId?: string;
    [field: string]: any;
}

/** The server tag of a person, in the names that `user.primaryGuild` has. */
export interface UserPrimaryGuild {
    tag?: string | null;
    badge?: string | null;
    identityEnabled?: boolean | null;
    identityGuildId?: string | null;
}

/** A person or a bot. `UserStore.getUser(id)` gives one. */
export interface User extends UserJSON {
    /** The name that the person chose to show, or `null`. */
    globalName: string | null;
    avatarDecorationData: AvatarDecorationData | null;
    /** The look of the name, or `null`. `StyledName` from @components/UserLook draws it. */
    readonly displayNameStyles: DisplayNameStyles | null;
    /** The picture behind the person in lists, or `null`. */
    readonly nameplate: Nameplate | null;
    /** The server tag, or `null`. It is only shown when `identityEnabled` is `true`. */
    readonly primaryGuild: UserPrimaryGuild | null;
    /** @deprecated Not on Cinder. Use `avatarDecorationData`. */
    avatarDecoration?: undefined;
    /** The username, with `#1234` behind it for a bot. */
    readonly tag: string;
    isBot(): boolean;
    /** The cached server picture, then the account picture or default. Size defaults to 128. Pass false for a still picture. */
    getAvatarURL(guildId?: string | null, size?: number, canAnimate?: boolean): string;
    /** Whether Cinder knows a custom avatar for this person in that server. */
    hasAvatarForGuild(guildId?: string): boolean;
    /** @deprecated Not on Cinder. Use `public_flags`. */
    publicFlags?: undefined;
    /** @deprecated Not on Cinder. Use `premium_type`. */
    premiumType?: undefined;
    /** @deprecated Not on Cinder. */
    createdAt?: undefined;
}

/** What a role or a person may do or not in one channel. The numbers are strings: `BigInt(overwrite.allow)`. */
export interface PermissionOverwrite {
    id: string;
    type: PermissionOverwriteType;
    allow: string;
    deny: string;
}

/** The state of a thread. */
export interface ThreadMetadata {
    archived: boolean;
    auto_archive_duration: number;
    archive_timestamp: string;
    create_timestamp?: string | null;
    locked: boolean;
    invitable?: boolean;
}

/** A tag that posts of a forum can have. */
export interface ForumTag {
    id: string;
    name: string;
    moderated: boolean;
    emoji_id: string | null;
    emoji_name: string | null;
}

/** A channel, a thread, a DM or a group. `ChannelStore.getChannel(id)` gives one. */
export interface Channel {
    id: string;
    type: ChannelType;
    /** A DM has none. */
    name?: string;
    /** The server; `undefined` in a DM or group. */
    guild_id?: string;
    guildId?: string;
    /** The category, or for a thread its channel. */
    parent_id?: string | null;
    position?: number;
    topic?: string | null;
    nsfw?: boolean;
    flags?: ChannelFlags;
    icon?: string | null;
    owner_id?: string;
    last_message_id?: string | null;
    last_pin_timestamp?: string | null;
    permission_overwrites?: PermissionOverwrite[];
    /** Slow mode, in seconds. */
    rate_limit_per_user?: number;
    bitrate?: number;
    /** How many people a voice channel takes; 0 is no limit. */
    user_limit?: number;
    rtc_region?: string | null;
    video_quality_mode?: VideoQualityMode;
    /** Threads only. */
    thread_metadata?: ThreadMetadata;
    /** Threads only, about. */
    message_count?: number;
    /** Threads only, about. */
    member_count?: number;
    /** Threads only: the ids of the post's tags. */
    applied_tags?: string[];
    /** Forums only. */
    available_tags?: ForumTag[];
    default_forum_layout?: ForumLayout;
    /** DMs and groups: the ids of the other people. */
    recipients?: string[];
    /** DMs and groups: the other people. Someone unknown has only `id` and `username`. */
    readonly rawRecipients: (UserJSON & Partial<User>)[];
    isDM(): boolean;
    isGroupDM(): boolean;
    /** A DM or a group. */
    isPrivate(): boolean;
    isThread(): boolean;
    isForumPost(): boolean;
    getGuildId(): string | undefined;
    /** The other person's id in a DM. */
    getRecipientId(): string | undefined;
    /** A group (`isGroupDM()` is the same). */
    isMultiUserDM(): boolean;
    /** Discord's own messages to you. */
    isSystemDM(): boolean;
    isCategory(): boolean;
    isGuildVoice(): boolean;
    isGuildStageVoice(): boolean;
    /** A voice or a stage channel. */
    isGuildVocal(): boolean;
    isDirectory(): boolean;
    isForumChannel(): boolean;
    isMediaChannel(): boolean;
    /** A forum or a media channel. */
    isForumLikeChannel(): boolean;
    isArchivedThread(): boolean;
    isActiveThread(): boolean;
    isLockedThread(): boolean;
    /** With an age limit; a thread is like its channel. */
    isNSFW(): boolean;
    isOwner(userId: string): boolean;
    // The same as the raw fields above, under the names that the web client has. They aren't in a copy made with `{ ...channel }`.
    parentId?: string | null;
    ownerId?: string;
    /** `null`: none that Cinder knows. */
    lastMessageId: string | null;
    lastPinTimestamp?: string | null;
    userLimit?: number;
    rtcRegion?: string | null;
    rateLimitPerUser: number;
    messageCount?: number;
    memberCount?: number;
    appliedTags: string[];
    availableTags: ForumTag[];
    /** Who may do what here, by the id of the role (0) or person (1). */
    permissionOverwrites: Record<string, { id: string; type: 0 | 1; allow: bigint; deny: bigint; }>;
    /** Threads only. */
    threadMetadata?: { archived: boolean; locked: boolean; invitable: boolean; autoArchiveDuration?: number; archiveTimestamp?: string; createTimestamp?: string | null; };
}

/** A role of a server. */
export interface Role {
    id: string;
    name: string;
    /** The colour as a number, 0 for none. */
    color?: number;
    /** The colour as `"#rrggbb"`, or `null`. */
    colorString?: string | null;
    colors?: { primary_color: number; secondary_color?: number | null; tertiary_color?: number | null; } | null;
    position?: number;
    /** What the role may do, as a string: `BigInt(role.permissions)`. */
    permissions: string;
    /** Its people have a group of their own in the member list. */
    hoist?: boolean;
    managed?: boolean;
    mentionable?: boolean;
    icon?: string | null;
    unicode_emoji?: string | null;
    flags?: RoleFlags;
    description?: string | null;
    tags?: { bot_id?: string; integration_id?: string; premium_subscriber?: null; subscription_listing_id?: string; available_for_purchase?: null; };
    /** @deprecated Not on Cinder. */
    guildId?: undefined;
}

/** A server's emoji. */
export interface CustomEmoji {
    id: string;
    name: string;
    animated?: boolean;
    available?: boolean;
    managed?: boolean;
    require_colons?: boolean;
    /** Only these roles may use it; empty means everyone. */
    roles?: string[];
}

/** What a sticker is in a message. */
export interface StickerItem {
    id: string;
    name: string;
    format_type: StickerFormatType;
}

/** A sticker, of a server or from one of Discord's packs. */
export interface Sticker extends StickerItem {
    description?: string | null;
    /** Words for the search, with commas between them. */
    tags?: string;
    type?: StickerType;
    available?: boolean;
    guild_id?: string;
    pack_id?: string;
}

/** A server. `GuildStore.getGuild(id)` gives one. */
export interface Guild {
    id: string;
    name: string;
    /** The picture's hash, or `null`. */
    icon?: string | null;
    banner?: string | null;
    splash?: string | null;
    discovery_splash?: string | null;
    description?: string | null;
    owner_id: string;
    ownerId: string;
    /** The roles by id. `GuildRoleStore.getSortedRoles(id)` has them in order. */
    roles: Record<string, Role>;
    emojis?: CustomEmoji[];
    stickers?: Sticker[];
    /** What Discord switched on for this server, for example `"COMMUNITY"`. A list, not a `Set`. */
    features?: string[];
    member_count?: number;
    joined_at?: string;
    premium_tier?: GuildPremiumTier;
    premium_subscription_count?: number;
    vanity_url_code?: string | null;
    verification_level?: GuildVerificationLevel;
    default_message_notifications?: GuildDefaultMessageNotifications;
    explicit_content_filter?: GuildExplicitContentFilter;
    mfa_level?: GuildMFALevel;
    nsfw_level?: GuildNSFWLevel;
    preferred_locale?: string;
    afk_channel_id?: string | null;
    afk_timeout?: number;
    rules_channel_id?: string | null;
    system_channel_id?: string | null;
    system_channel_flags?: SystemChannelFlags;
    public_updates_channel_id?: string | null;
    /** Discord can't reach the server at the moment. */
    unavailable?: boolean;
    getRole(id: string): Role | undefined;
    /** Is it this person's server? Takes a person or an id. */
    isOwner(user: { id: string; } | string): boolean;
    /** @deprecated Not on Cinder. Use `premium_tier`. */
    premiumTier?: undefined;
    /** @deprecated Not on Cinder. Use `premium_subscription_count`. */
    premiumSubscriberCount?: undefined;
    /** @deprecated Not on Cinder. Use `vanity_url_code`. */
    vanityURLCode?: undefined;
    /** @deprecated Not on Cinder. Use `joined_at`. */
    joinedAt?: undefined;
}

/** A person in one server. `GuildMemberStore.getMember(guildId, userId)` gives one. */
export interface GuildMember {
    userId: string;
    guildId: string;
    /** The name in this server, or `null`. */
    nick: string | null;
    /** The ids of the person's roles. */
    roles: string[];
    /** `undefined` when Discord sent the member without the person. */
    user?: User;
    avatar?: string | null;
    joinedAt?: string;
    joined_at?: string;
    /** Until when the person can't write, or `null`. It can be over already. */
    communicationDisabledUntil: string | null;
    /** The same under Discord's name for it. */
    communication_disabled_until?: string | null;
    premium_since?: string | null;
    flags?: GuildMemberFlags;
    pending?: boolean;
    /** The role that gives the name its colour. */
    readonly colorRoleId: string | null;
    /** The colour of the name as `"#rrggbb"`, or `null`. */
    readonly colorString: string | null;
    readonly colorStrings: { primaryColor: string; secondaryColor: string | null; tertiaryColor: string | null; } | null;
    /** @deprecated Not on Cinder. Use `premium_since`. */
    premiumSince?: undefined;
    /** @deprecated Not on Cinder. Use `pending`. */
    isPending?: undefined;
}

/** What a person does in voice at the moment. */
export interface VoiceState {
    userId: string;
    channelId: string;
    /** `null` in a call. */
    guildId: string | null;
    sessionId?: string;
    /** Muted by a moderator. */
    mute: boolean;
    deaf: boolean;
    /** Muted by themselves. */
    selfMute: boolean;
    selfDeaf: boolean;
    selfVideo: boolean;
    selfStream: boolean;
    suppress: boolean;
    requestToSpeakTimestamp: string | null;
    /** When they joined, in seconds, or `null` if Cinder didn't see it. */
    connectedAt: number | null;
}

/** Somebody's shared screen. */
export interface Stream {
    streamType: "guild" | "call";
    guildId: string | null;
    channelId: string;
    ownerId: string;
}

export type OnlineStatus = "online" | "idle" | "dnd" | "offline" | "invisible" | "streaming" | "unknown";
export type ActivityPlatform = "desktop" | "mobile" | "web" | "embedded" | "xbox" | "playstation" | "samsung" | "ios" | "android" | "vr";

export interface ActivityAssets {
    large_image?: string;
    large_text?: string;
    large_url?: string;
    small_image?: string;
    small_text?: string;
    small_url?: string;
}

export interface ActivityButton {
    label: string;
    url: string;
}

/** What a person plays, listens to or wrote as their status. */
export interface Activity {
    name: string;
    type: ActivityType;
    id?: string;
    created_at?: number;
    application_id?: string;
    session_id?: string;
    /** Spotify: the track's id. */
    sync_id?: string;
    emoji?: { name: string; id?: string; animated?: boolean; } | null;
    state?: string | null;
    state_url?: string | null;
    details?: string | null;
    details_url?: string | null;
    url?: string | null;
    flags?: ActivityFlags;
    status_display_type?: ActivityStatusDisplayType | null;
    /** In milliseconds. */
    timestamps?: { start?: number; end?: number; };
    assets?: ActivityAssets;
    /** The buttons' texts. */
    buttons?: string[];
    metadata?: { button_urls?: string[]; };
    platform?: ActivityPlatform;
    party?: { id?: string; size?: [number, number]; };
}

/** If a person is online, where, and what they do. */
export interface Presence {
    status: OnlineStatus;
    activities: Activity[];
    clientStatus: ClientStatus;
}
/** The devices where a person is online. */
export type ClientStatus = { [device in "desktop" | "mobile" | "web" | "embedded" | "vr"]?: OnlineStatus; };

/** The emoji of a reaction. A normal emoji has no id: its name is the emoji itself. */
export interface ReactionEmoji {
    id: string | null;
    name: string | null;
    animated?: boolean;
}

/** One emoji under a message. */
export interface MessageReaction {
    emoji: ReactionEmoji;
    count: number;
    count_details?: { burst: number; normal: number; };
    /** Did you react with it? */
    me: boolean;
    me_burst?: boolean;
    burst_colors?: string[];
}

/** A file in a message. */
export interface MessageAttachment {
    id: string;
    filename: string;
    /** In bytes. */
    size: number;
    url: string;
    proxy_url: string;
    content_type?: string;
    width?: number | null;
    height?: number | null;
    /** The alternative text. */
    description?: string;
    title?: string;
    /** Voice messages: the length in seconds. */
    duration_secs?: number;
    /** Voice messages: the picture of the sound, as Base64. */
    waveform?: string;
    flags?: number;
}

export interface EmbedMedia {
    url: string;
    proxy_url?: string;
    width?: number;
    height?: number;
    content_type?: string;
}

/** The preview of a link, or the card of a bot. */
export interface Embed {
    /** `"rich"`, `"image"`, `"video"`, `"gifv"`, `"article"`, `"link"`… */
    type?: string;
    title?: string;
    description?: string;
    url?: string;
    color?: number;
    timestamp?: string;
    author?: { name: string; url?: string; icon_url?: string; proxy_icon_url?: string; };
    footer?: { text: string; icon_url?: string; proxy_icon_url?: string; };
    provider?: { name?: string; url?: string; };
    thumbnail?: EmbedMedia;
    image?: EmbedMedia;
    video?: EmbedMedia;
    fields?: { name: string; value: string; inline?: boolean; }[];
    /** @deprecated Not on Cinder. Use `title`. */
    rawTitle?: undefined;
    /** @deprecated Not on Cinder. Use `description`. */
    rawDescription?: undefined;
}

/** Which message a reply or a forwarded message points to. */
export interface MessageReference {
    type?: MessageReferenceType;
    message_id?: string;
    channel_id?: string;
    guild_id?: string;
}

/** A message as Discord sends it, without Cinder's additions. */
export interface MessageJSON {
    id: string;
    channel_id: string;
    guild_id?: string;
    type: MessageType;
    content: string;
    author: UserJSON;
    /** The author in this server; only in messages that come in live. */
    member?: { nick?: string | null; roles: string[]; joined_at?: string | null; avatar?: string | null; };
    /** As text: `new Date(message.timestamp)`. */
    timestamp: string;
    edited_timestamp?: string | null;
    flags?: MessageFlags;
    attachments: MessageAttachment[];
    embeds: Embed[];
    mentions: (UserJSON | string)[];
    mention_roles?: string[];
    mention_everyone?: boolean;
    reactions?: MessageReaction[];
    sticker_items?: StickerItem[];
    /** The buttons and menus of bots. */
    components?: unknown[];
    pinned?: boolean;
    /** Whether it is deleted. Cinder keeps it for a while. */
    deleted?: boolean;
    tts?: boolean;
    nonce?: string | number;
    webhook_id?: string;
    application_id?: string;
    message_reference?: MessageReference;
    /** The message that this one answers. */
    referenced_message?: MessageJSON | null;
    /** A forwarded message's content. */
    message_snapshots?: { message: Partial<MessageJSON>; }[];
    poll?: unknown;
    call?: { participants: string[]; ended_timestamp?: string | null; };
}

/** A message. `MessageStore.getMessage(channelId, messageId)` gives one. */
export interface Message extends Omit<MessageJSON, "author" | "mentions"> {
    author: User;
    channelId: string;
    editedTimestamp: string | null;
    /** The ids of the people it mentions. */
    mentions: string[];
    /** @deprecated Not on Cinder. Use `message_reference`. */
    messageReference?: undefined;
    /** @deprecated Not on Cinder. Use `sticker_items`. */
    stickerItems?: undefined;
    /** @deprecated Not on Cinder. Use `mention_roles`. */
    mentionRoles?: undefined;
    /** @deprecated Not on Cinder. Use `mention_everyone`. */
    mentionEveryone?: undefined;
    /** @deprecated Not on Cinder. Use `webhook_id`. */
    webhookId?: undefined;
    /** @deprecated Not on Cinder. Use `message_snapshots`. */
    messageSnapshots?: undefined;
}

/** A friend, a blocked person or a request. */
export interface Relationship {
    id: string;
    type: RelationshipType;
    nickname?: string | null;
    since?: string;
    user?: UserJSON;
}

/** What Discord's stores have in common: tell me when something in you changes. */
export interface FluxStore {
    addChangeListener(callback: () => void): void;
    removeChangeListener(callback: () => void): void;
    emitChange(): void;
}

export * from "./fluxEvents";

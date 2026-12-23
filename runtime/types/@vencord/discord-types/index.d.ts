// Discord's objects as Cinder's stores hold them (js/cinder/stores.js): what the gateway sent, and the
// camelCase fields of Discord's own client that ported plugins read. A raw field that isn't listed can
// be read too, by its snake_case name.
import type { ActivityType, ChannelType, MessageType, RelationshipType } from "./enums";

type Raw = { [field: `${string}_${string}`]: any };

export interface User extends Raw {
    id: string;
    username: string;
    discriminator: string;
    /** The display name, or null: `UsernameUtils.getName(user)` falls back to the username. */
    globalName: string | null;
    avatar: string | null;
    bot?: boolean;
    system?: boolean;
    flags?: number;
    premiumType?: number;
    avatarDecorationData?: { asset: string; sku_id?: string; [field: string]: any } | null;
    clan?: any;
    collectibles?: any;
    /** The username, with `#1234` for an account that still has a number. */
    tag: string;
    isBot(): boolean;
    hasAvatarForGuild(guildId: string): boolean;
    getAvatarURL(guildId?: string | null, size?: number, animated?: boolean): string;
}

export interface Channel extends Raw {
    id: string;
    type: ChannelType;
    name: string;
    topic?: string | null;
    /** The server's id, missing in a private chat. */
    guild_id?: string;
    guildId?: string;
    parent_id?: string | null;
    position?: number;
    nsfw?: boolean;
    icon?: string | null;
    last_message_id?: string | null;
    owner_id?: string;
    permission_overwrites?: any[];
    /** The other people's ids in a private chat or a group. */
    recipients?: string[];
    readonly rawRecipients: User[];
    isDM(): boolean;
    isGroupDM(): boolean;
    /** A private chat or a group. */
    isPrivate(): boolean;
    isThread(): boolean;
    isForumPost(): boolean;
    getGuildId(): string | undefined;
    getRecipientId(): string | undefined;
}

export interface Role extends Raw {
    id: string;
    name: string;
    color: number;
    /** `#rrggbb`, null for a role without a colour. */
    colorString: string | null;
    colors?: { primary_color: number; secondary_color: number | null; tertiary_color: number | null };
    position: number;
    permissions: string;
    hoist: boolean;
    managed: boolean;
    mentionable: boolean;
    icon?: string | null;
    tags?: any;
}

export interface Guild extends Raw {
    id: string;
    name: string;
    icon: string | null;
    ownerId: string;
    description?: string | null;
    features: string[];
    roles: Record<string, Role>;
    emojis?: GuildEmoji[];
    stickers?: Sticker[];
    banner?: string | null;
    splash?: string | null;
    getRole(id: string): Role | undefined;
    isOwner(user: User | string): boolean;
}

export interface GuildMember extends Raw {
    userId: string;
    guildId: string;
    nick: string | null;
    avatar?: string | null;
    /** The ids of the member's roles, without @everyone. */
    roles: string[];
    joinedAt?: string;
    communicationDisabledUntil: string | null;
    flags?: number;
    readonly colorRoleId: string | null;
    readonly colorString: string | null;
    readonly colorStrings: { primaryColor: string; secondaryColor: string | null; tertiaryColor: string | null } | null;
}

export interface MessageAttachment extends Raw {
    id: string;
    filename: string;
    size: number;
    url: string;
    proxy_url: string;
    content_type?: string;
    description?: string;
    title?: string;
    width?: number;
    height?: number;
    flags?: number;
    waveform?: string;
}

export interface MessageReaction extends Raw {
    emoji: ReactionEmoji;
    count: number;
    count_details: { burst: number; normal: number };
    me: boolean;
}
export interface ReactionEmoji { id: string | null; name: string | null; animated?: boolean; }

export interface Message extends Raw {
    id: string;
    type: MessageType;
    channel_id: string;
    channelId: string;
    guild_id?: string;
    content: string;
    author: User;
    /** ISO 8601, as Discord sends it. */
    timestamp: string;
    editedTimestamp: string | null;
    /** The ids of the people it mentions. */
    mentions: string[];
    attachments: MessageAttachment[];
    embeds: Embed[];
    reactions?: MessageReaction[];
    components?: any[];
    stickers?: any[];
    poll?: any;
    pinned: boolean;
    tts: boolean;
    flags: number;
    nonce?: string;
    webhook_id?: string;
    application_id?: string;
    message_reference?: { channel_id: string; message_id?: string; guild_id?: string; type?: number };
    referenced_message?: any;
    /** MessageLogger's: the message was deleted, and what it said before each edit. */
    deleted?: boolean;
    editHistory?: { content: string; timestamp: string | Date }[];
}

export interface Embed extends Raw {
    type?: string;
    url?: string;
    title?: string;
    description?: string;
    color?: number;
    timestamp?: string;
    provider?: { name?: string; url?: string };
    author?: { name: string; url?: string; icon_url?: string };
    footer?: { text: string; icon_url?: string };
    image?: { url: string; proxy_url?: string; width?: number; height?: number };
    thumbnail?: { url: string; proxy_url?: string; width?: number; height?: number };
    video?: { url?: string; proxy_url?: string; width?: number; height?: number };
    fields?: { name: string; value: string; inline?: boolean }[];
}

export interface GuildEmoji extends Raw {
    id: string;
    name: string;
    animated: boolean;
    available?: boolean;
    managed?: boolean;
    require_colons?: boolean;
    roles?: string[];
}
export interface CustomEmoji extends GuildEmoji { guildId: string; }

export interface Sticker extends Raw {
    id: string;
    name: string;
    description?: string | null;
    tags?: string;
    type: number;
    format_type: number;
    guild_id?: string;
}

export interface Activity extends Raw {
    type: ActivityType;
    name: string;
    id?: string;
    state?: string;
    details?: string;
    url?: string | null;
    flags?: number;
    created_at?: number;
    application_id?: string;
    session_id?: string;
    sync_id?: string;
    timestamps?: { start?: number; end?: number };
    assets?: { large_image?: string; large_text?: string; small_image?: string; small_text?: string; [field: string]: any };
    party?: { id?: string; size?: [number, number] };
    emoji?: { name: string; id?: string; animated?: boolean };
    buttons?: string[];
    metadata?: any;
}
export type OnlineStatus = "online" | "idle" | "dnd" | "invisible" | "offline" | "streaming";
export type ClientStatus = Partial<Record<"desktop" | "mobile" | "web" | "embedded" | "vr", OnlineStatus>>;

export interface VoiceState {
    userId: string;
    channelId: string;
    guildId: string | null;
    sessionId?: string;
    mute: boolean;
    deaf: boolean;
    selfMute: boolean;
    selfDeaf: boolean;
    selfVideo: boolean;
    selfStream: boolean;
    suppress: boolean;
    requestToSpeakTimestamp: string | null;
    /** When the user joined the channel, in seconds; null where nobody knows. */
    connectedAt: number | null;
}

export interface Session extends Raw {
    sessionId: string;
    status: OnlineStatus;
    active: boolean;
    activities: Activity[];
    clientInfo: { client: string; os: string; version: number };
}

export interface Stream { streamType: "guild" | "call"; guildId: string | null; channelId: string; ownerId: string; state?: string; }

export interface Relationship { id: string; type: RelationshipType; nickname?: string | null; }

/** What a store has. `useStateFromStores([Store], () => ...)` reads one in an element. */
export interface FluxStore {
    addChangeListener(listener: () => void): void;
    removeChangeListener(listener: () => void): void;
    emitChange?(): void;
}

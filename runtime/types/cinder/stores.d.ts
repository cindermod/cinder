import type {
    Activity, Channel, ClientStatus, CustomEmoji, FluxStore, Guild, GuildMember, Message, MessageJSON, OnlineStatus, Role,
    RelationshipType, Sticker, Stream, User, VoiceState,
} from "@vencord/discord-types";

// What Cinder knows about people, servers, channels and messages. A store answers at once, from what Discord has
// sent so far: `undefined` means that Cinder hasn't seen it, not that it doesn't exist.

/**
 * People. Cinder knows the ones it has seen: friends, members, authors of messages.
 * @example
 * const me = UserStore.getCurrentUser();
 * const name = UserStore.getUser(userId)?.globalName;
 */
export const UserStore: FluxStore & {
    /** The account that is signed in; `undefined` until Discord is connected. */
    getCurrentUser(): User | undefined;
    getUser(id: string): User | undefined;
    /** Everyone Cinder knows, by id. */
    getUsers(): Record<string, User>;
    findByTag(username: string, discriminator?: string | null): User | undefined;
};

/** Channels, threads, DMs and groups. */
export const ChannelStore: FluxStore & {
    getChannel(id: string): Channel | undefined;
    hasChannel(id: string): boolean;
    /** The id of your DM with somebody, if there is one. */
    getDMFromUserId(userId: string): string | undefined;
    getDMChannelFromUserId(userId: string): Channel | undefined;
    /** Your DMs and groups, in the order in which Cinder heard of them. */
    getSortedPrivateChannels(): Channel[];
    /** A server's channels and threads by id. */
    getMutableGuildChannelsForGuild(guildId: string): Record<string, Channel>;
    /** The channels of all servers by id. */
    getMutableGuildChannels(): Record<string, Channel>;
};

/** Your servers. */
export const GuildStore: FluxStore & {
    getGuild(id: string): Guild | undefined;
    getGuilds(): Record<string, Guild>;
    getGuildCount(): number;
    /** The roles by id; empty for a server that Cinder doesn't know. */
    getRoles(guildId: string): Record<string, Role>;
    getRole(guildId: string, roleId: string): Role | undefined;
};

/** Which of your servers Discord can't reach at the moment (an outage). You are still in them. */
export const GuildAvailabilityStore: FluxStore & {
    /** All servers you are in, with the unavailable ones. */
    readonly totalGuilds: number;
    readonly totalUnavailableGuilds: number;
    /** Their ids. */
    readonly unavailableGuilds: string[];
    isUnavailable(guildId: string): boolean;
};

/** People in a server. Discord sends only some members of a big server. */
export const GuildMemberStore: FluxStore & {
    getMember(guildId: string, userId: string): GuildMember | undefined;
    getMembers(guildId: string): GuildMember[];
    getMemberIds(guildId: string): string[];
    /** The name in that server, or `null`. */
    getNick(guildId: string, userId: string): string | null;
    isMember(guildId: string, userId: string): boolean;
};

/** How many people a server has. */
export const GuildMemberCountStore: FluxStore & {
    getMemberCount(guildId: string): number | undefined;
    getMemberCounts(): Record<string, number | undefined>;
    /** `undefined` until Discord has shown that server's member list once. */
    getOnlineCount(guildId: string): number | undefined;
};

/** A server's roles. */
export const GuildRoleStore: FluxStore & {
    /** A copy, by id. */
    getRolesSnapshot(guildId: string): Record<string, Role>;
    /** The object itself, by id. Don't change it. */
    getUnsafeMutableRoles(guildId: string): Record<string, Role>;
    /** The highest role first, @everyone last. */
    getSortedRoles(guildId: string): Role[];
    getRole(guildId: string, roleId: string): Role | undefined;
    /** Leaves out the ones that don't exist. */
    getManyRoles(guildId: string, roleIds: string[]): Role[];
    getEveryoneRole(guild: { id: string; } | string): Role | undefined;
    getNumRoles(guildId: string): number;
};

/** Who is in voice. For a call leave the server out (`null`). */
export const VoiceStateStore: FluxStore & {
    /** By server (`"@me"` for calls), then by person. */
    getAllVoiceStates(): Record<string, Record<string, VoiceState>>;
    /** By person. */
    getVoiceStates(guildId?: string | null): Record<string, VoiceState>;
    getVoiceState(guildId: string | null | undefined, userId: string): VoiceState | undefined;
    /** By person. */
    getVoiceStatesForChannel(channelId: string): Record<string, VoiceState>;
    /** Somebody's state if they are in that channel. Without a person: yours. */
    getVoiceStateForChannel(channelId: string, userId?: string): VoiceState | undefined;
    getVoiceStateForUser(userId: string): VoiceState | undefined;
    getUserVoiceChannelId(guildId: string | null | undefined, userId: string): string | undefined;
    isInChannel(channelId: string, userId?: string): boolean;
};

/** Who shares their screen. */
export const ApplicationStreamingStore: FluxStore & {
    getAnyStreamForUser(userId: string): Stream | null;
    getStreamForUser(userId: string, guildId?: string | null): Stream | null;
    getAllApplicationStreams(): Stream[];
    getAllApplicationStreamsForChannel(channelId: string): Stream[];
    /** Always `null`: Cinder doesn't know which stream you watch. */
    getActiveStreamForApplicationStream(...args: unknown[]): null;
    /** Your own stream. */
    getCurrentUserActiveStream(): Stream | null;
    getName(): string;
};
/** The text by which Discord names a stream, like `guild:1:2:3`. */
export function encodeStreamKey(stream: { guildId?: string | null; channelId: string; ownerId: string; }): string;
/** The small picture of a stream. Other than in Vencord it is fetched each time, so `await` it. */
export const ApplicationStreamPreviewStore: FluxStore & {
    /** The picture's address, or `null` if there is none. */
    getPreviewURL(guildId: string | null, channelId: string, ownerId: string): Promise<string | null>;
    getPreviewURLForStreamKey(key: string): Promise<string | null>;
    getIsPreviewLoading(...args: unknown[]): false;
    getName(): string;
};

/** The names of what people can be allowed to do. */
export type PermissionName =
    | "CREATE_INSTANT_INVITE" | "KICK_MEMBERS" | "BAN_MEMBERS" | "ADMINISTRATOR" | "MANAGE_CHANNELS" | "MANAGE_GUILD" | "ADD_REACTIONS"
    | "VIEW_AUDIT_LOG" | "PRIORITY_SPEAKER" | "STREAM" | "VIEW_CHANNEL" | "SEND_MESSAGES" | "SEND_TTS_MESSAGES" | "MANAGE_MESSAGES"
    | "EMBED_LINKS" | "ATTACH_FILES" | "READ_MESSAGE_HISTORY" | "MENTION_EVERYONE" | "USE_EXTERNAL_EMOJIS" | "VIEW_GUILD_ANALYTICS"
    | "CONNECT" | "SPEAK" | "MUTE_MEMBERS" | "DEAFEN_MEMBERS" | "MOVE_MEMBERS" | "USE_VAD" | "CHANGE_NICKNAME" | "MANAGE_NICKNAMES"
    | "MANAGE_ROLES" | "MANAGE_WEBHOOKS" | "MANAGE_GUILD_EXPRESSIONS" | "USE_APPLICATION_COMMANDS" | "REQUEST_TO_SPEAK" | "MANAGE_EVENTS"
    | "MANAGE_THREADS" | "CREATE_PUBLIC_THREADS" | "CREATE_PRIVATE_THREADS" | "USE_EXTERNAL_STICKERS" | "SEND_MESSAGES_IN_THREADS"
    | "USE_EMBEDDED_ACTIVITIES" | "MODERATE_MEMBERS" | "VIEW_CREATOR_MONETIZATION_ANALYTICS" | "USE_SOUNDBOARD" | "CREATE_GUILD_EXPRESSIONS"
    | "CREATE_EVENTS" | "USE_EXTERNAL_SOUNDS" | "SEND_VOICE_MESSAGES" | "SET_VOICE_CHANNEL_STATUS" | "SEND_POLLS" | "USE_EXTERNAL_APPS"
    | "PIN_MESSAGES" | "BYPASS_SLOWMODE";
/** What people can be allowed to do, as the bits that Discord uses. */
export const PermissionsBits: { readonly [name in PermissionName]: bigint; };

/** The channel's own rules instead of the ones that Discord sent. */
type Overwrites = Record<string, { id: string; type: number | string; allow: string | bigint; deny: string | bigint; }>;
/**
 * What somebody may do.
 * @example
 * const canWrite = PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
 */
export const PermissionStore: FluxStore & {
    /** Everything they may do, as one number. Without a person: you. */
    computePermissions(channelOrGuild: Channel | Guild | null | undefined, guildId?: string, overwrites?: Overwrites, userId?: string): bigint;
    /** May you (or somebody) do this there? */
    can(permission: bigint, channelOrGuild: Channel | Guild | null | undefined, guildId?: string, overwrites?: Overwrites, userId?: string): boolean;
    /** Posting permission for a normal channel or thread. A thread needs a visible, known parent. */
    canSendMessages(channel: Channel | null | undefined): boolean;
    getChannelPermissions(channel: Channel): bigint;
    getGuildPermissions(guild: { id: string; } | string): bigint;
    /** You have the permission, and your highest role is above theirs. */
    canManageUser(permission: bigint, user: { id: string; } | string, guild: { id: string; } | string): boolean;
};

/** Friends, blocked and ignored people. */
export const RelationshipStore: FluxStore & {
    /** 0 is nothing, 1 a friend, 2 blocked, 3 and 4 a request to you and from you. */
    getRelationshipType(userId: string): RelationshipType;
    isFriend(userId: string): boolean;
    isBlocked(userId: string): boolean;
    isIgnored(userId: string): boolean;
    isBlockedOrIgnored(userId: string): boolean;
    /** The name that you gave a friend. */
    getNickname(userId: string): string | undefined;
    /** Since when you are friends, or since when the request is there: a time as text, for `new Date(...)`. */
    getSince(userId: string): string | undefined;
    getFriendIDs(): string[];
    getBlockedIDs(): string[];
    getIgnoredIDs(): string[];
    getRelationships(): Record<string, RelationshipType>;
    getMutableRelationships(): Map<string, RelationshipType>;
};

/** A validated join update. Wait for the same login to be confirmed before changing any preferences. */
export function readOwnGuildJoinRequest(event: unknown): { guildId: string; status?: string; confirmed(): boolean } | undefined;

/** Own pending applications observed since sign-in. A missing initial list is not fetched separately. */
export const UserGuildJoinRequestStore: FluxStore & {
    computeGuildIds(): string[];
    getRequest(guildId?: string): { guildId: string } | undefined;
};

/** Who is online, and what they do. */
export const PresenceStore: FluxStore & {
    /** `"offline"` also for people Cinder knows nothing about. */
    getStatus(userId: string): OnlineStatus;
    getActivities(userId: string): Activity[];
    /** The devices they are online with. */
    getClientStatus(userId: string): ClientStatus;
    getState(): { clientStatuses: Record<string, ClientStatus>; };
};

/** One place where you are signed in. */
export interface Session {
    sessionId: string;
    status?: OnlineStatus;
    activities?: Activity[];
    active?: boolean;
    clientInfo?: { client?: string; os?: string; version?: number; };
}
/** The places where you are signed in. */
export const SessionsStore: FluxStore & {
    getSessions(): Record<string, Session>;
    /** Always `undefined`. For this Discord's id use `getSessionId()`. */
    getSession(): undefined;
};

/** What Spotify plays for you. */
export interface SpotifyTrack {
    id: string;
    name: string;
    /** In milliseconds. */
    duration: number;
    isLocal: boolean;
    album: { id?: string; name: string; image?: { url: string; width: number; height: number; }; };
    artists: { id: string; name: string; type: "artist"; uri: string; href: string; external_urls: { spotify: string; }; }[];
}
/** What you listen to on Spotify, if your Discord account shows it. */
export const SpotifyStore: FluxStore & {
    /** `null` when nothing plays. The ids of the album and the artists can be missing: see `loadTrack()`. */
    getTrack(): SpotifyTrack | null;
    /** Cinder's own: the track with all ids, asked for at Spotify if needed. `undefined` when the account changed meanwhile. */
    loadTrack(): Promise<SpotifyTrack | null | undefined>;
    isPlaying(): boolean;
    getActivity(): Activity | null;
};

/** A channel's messages, the oldest first. */
export interface ChannelMessages {
    _array: Message[];
    length: number;
    toArray(): Message[];
    first(): Message | undefined;
    last(): Message | undefined;
    get(id: string): Message | undefined;
    forEach(callback: (message: Message, index: number) => void): void;
    filter(callback: (message: Message, index: number) => unknown): Message[];
}
/** The messages that Cinder has seen since Discord started. */
export const MessageStore: FluxStore & {
    getMessage(channelId: string, messageId: string): Message | undefined;
    getMessages(channelId: string): ChannelMessages;
    /** Cinder's own: the message as Discord sent it. A copy. */
    getRawMessage(channelId: string, messageId: string): MessageJSON | undefined;
};

/** What you have read. */
export const ReadStateStore: FluxStore & {
    /** The channel's newest message. */
    lastMessageId(channelId: string): string | undefined;
    /** The last message that you have read. */
    ackMessageId(channelId: string): string | undefined;
    hasUnread(channelId: string): boolean;
    /** Only among the messages that came since Discord started. */
    getOldestUnreadMessageId(channelId: string): string | undefined;
};

/** The kinds of drafts. */
export const DraftType: {
    ChannelMessage: 0; ThreadSettings: 1; FirstThreadMessage: 2; ApplicationLauncherCommand: 3; Poll: 4; SlashCommand: 5; ForwardContextMessage: 6;
};
/** What stands in the message box. */
export const DraftStore: FluxStore & {
    /** The text in the box on screen, `""` for every other channel. */
    getDraft(channelId: string, type?: number): string;
    getState(): {};
    getName(): string;
};

/** A file that somebody chose for a command. */
export interface Upload {
    id: string;
    filename: string;
    mimeType: string;
    isImage: boolean;
    isVideo: boolean;
    spoiler: boolean;
    description: string | null;
    item: { file: File; platform: number; };
}
/** The files that people chose for a command (`DraftType.SlashCommand`). */
export const UploadAttachmentStore: FluxStore & {
    /** The file of the command's option with that name. */
    getUpload(channelId: string, name: string, draftType?: number): Upload | undefined;
    getUploads(channelId: string, draftType?: number): Upload[];
    getFirstUpload(channelId: string, draftType?: number): Upload | null;
    hasAdditionalUploads(channelId: string, draftType?: number): boolean;
    getUploadCount(channelId: string, draftType?: number): number;
    getName(): string;
};
/** Forget chosen files. */
export const UploadManager: {
    clearAll(channelId: string, draftType?: number): void;
    remove(channelId: string, name: string, draftType?: number): void;
};
/** Cinder's own use: a file that a command asked for. */
export function addUpload(channelId: string, name: string, draftType: number, upload: Upload): void;

/** Which channel is open. */
export const SelectedChannelStore: FluxStore & {
    /** `undefined` when none is open. */
    getChannelId(): string | undefined;
    getLastSelectedChannelId(): string | undefined;
    /** Cinder's own: every channel on screen, also a thread beside the channel. */
    getShownChannelIds(): string[];
    /** The voice channel or call that you are in with this Discord. */
    getVoiceChannelId(): string | undefined;
};
/** Which server is open. */
export const SelectedGuildStore: FluxStore & {
    /** `null` or `undefined` among your DMs. */
    getGuildId(): string | null | undefined;
    getLastSelectedGuildId(): string | null | undefined;
};
/** The id of this Discord's connection. */
export function getSessionId(): string | undefined;

/** Who writes at the moment. */
export const TypingStore: Omit<FluxStore, "emitChange"> & {
    /** By person: until when, in milliseconds. */
    getTypingUsers(channelId: string): Record<string, number>;
    isTyping(channelId: string, userId: string): boolean;
    getName(): string;
};

/** What you have muted, and what gives you a notification. For DMs the server is `null`. */
export const UserGuildSettingsStore: {
    /** Does nothing on Cinder: this store doesn't tell when something changes. */
    addChangeListener(callback: () => void): void;
    removeChangeListener(callback: () => void): void;
    isMuted(guildId: string | null | undefined): boolean;
    /** Also `true` when its category is muted. */
    isChannelMuted(guildId: string | null | undefined, channelId: string): boolean;
    /** Is the category that the channel is in muted? */
    isCategoryMuted(guildId: string | null | undefined, channelId: string): boolean;
    isGuildOrCategoryOrChannelMuted(guildId: string | null | undefined, channelId: string): boolean;
    /** 0 all messages, 1 only mentions, 2 nothing. */
    getMessageNotifications(guildId: string | null | undefined): number;
    /** As for the server; 3 is "like the server". */
    getChannelMessageNotifications(guildId: string | null | undefined, channelId: string): number;
    isSuppressEveryoneEnabled(guildId: string | null | undefined): boolean;
    isSuppressRolesEnabled(guildId: string | null | undefined): boolean;
    getGuildFlags(guildId: string | null | undefined): number;
    /** Does the server show only the channels that you follow? */
    isOptInEnabled(guildId: string | null | undefined): boolean;
    getName(): string;
};

/** Your favourite emoji, and the emoji of your servers. */
export const EmojiStore: Omit<FluxStore, "emitChange"> & {
    getDisambiguatedEmojiContext(): {
        /** Ids of servers' emoji, and normal emoji as they are. */
        favoriteEmojisWithoutFetchingLatest: string[];
        getFavoriteEmojis(): string[];
        isFavoriteEmojiWithoutFetchingLatest(emoji: { id?: string | null; name?: string | null; surrogates?: string; } | null | undefined): boolean;
    };
    getCustomEmojiById(id: string): (CustomEmoji & { guildId: string; }) | undefined;
    getGuildEmoji(guildId: string): CustomEmoji[];
};
/** The stickers of your servers. */
export const StickersStore: {
    getStickerById(id: string): Sticker | undefined;
    /** `undefined` for a server that Cinder doesn't know. */
    getStickersByGuildId(guildId: string): Sticker[] | undefined;
    /** By server. */
    getAllGuildStickers(): Map<string, Sticker[]>;
    getName(): string;
};

/** How often you have to do with somebody, as Discord counts it. */
export interface UserAffinity {
    otherUserId: string;
    communicationProbability?: number;
    dmProbability?: number;
    [field: string]: unknown;
}
/** The people you have most to do with. Empty until `fetch()` has an answer. */
export const UserAffinitiesStore: FluxStore & {
    getState(): { lastFetched: number; userAffinities: UserAffinity[]; };
    getUserAffinities(): UserAffinity[];
    getUserAffinitiesMap(): Map<string, UserAffinity>;
    getUserAffinity(userId: string): UserAffinity | undefined;
    isFetching(): boolean;
    shouldFetch(): boolean;
    /** For `sort()` of ids: who you talk to most comes first. */
    compare(a: string, b: string): number;
    compareByDmProbability(a: string, b: string): number;
    /** Cinder's own: ask Discord, at most once an hour. Is there an answer now? */
    fetch(force?: boolean): Promise<boolean>;
};

/** Gives a person as Discord sends them the methods of a `User`. Doesn't keep them. */
export function asUser(user: { id: string; username: string; } & Record<string, any>): User;
export function asUser(user: null | undefined): undefined;
/** The channel whose message box is on screen. */
export function shownChannelId(): string | undefined;
/** Every channel on screen, that one first. */
export function channelsOnScreen(): string[];
/** The login that Discord has confirmed, or `null`. A new object after every login. */
export function currentLogin(): { id?: string; } | null;
/** Is the current READY still filling the stores in steps? */
export function loadingReady(): boolean;
/** Is it certain whose data the stores have? `false` while accounts change. */
export function accountCertain(): boolean;
/** Whether the current login has a full server list. */
export function guildsComplete(): boolean;
/** Whether the current login has a full relationship list. */
export function relationshipsComplete(): boolean;
/** Whether this account has received a full list of DMs and groups. */
export function privateChannelsComplete(): boolean;
/** Called when signing out or waiting for Discord to confirm a new or resumed session. */
export function onLoginLost(fn: () => void): () => void;
/** Goes up when another account signs in. Compare it before and after an `await`. */
export function accountGeneration(): number;

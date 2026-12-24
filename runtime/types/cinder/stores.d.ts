// Discord's stores, rebuilt from what the gateway sends. Plugins import them from @webpack/common.
import type { Activity, Channel, ClientStatus, CustomEmoji, FluxStore, Guild, GuildEmoji, GuildMember, Message, OnlineStatus, Role, Session, Sticker, Stream, User, VoiceState } from "@vencord/discord-types";
import type { RelationshipType } from "@vencord/discord-types/enums";

type Id = string | null | undefined;
type ById<T> = Record<string, T>;

/** Cinder only: gives a user as Discord's API sends it what UserStore's have. Doesn't store it. */
export function asUser(user: { id: string; [field: string]: any }): User;
export const UserStore: FluxStore & {
    getCurrentUser(): User;
    getUser(id: Id): User | undefined;
    getUsers(): ById<User>;
    findByTag(username: string, discriminator?: string): User | undefined;
};
export const ChannelStore: FluxStore & {
    getChannel(id: Id): Channel | undefined;
    hasChannel(id: Id): boolean;
    /** The id of the private chat with a user. */
    getDMFromUserId(userId: Id): string | undefined;
    getDMChannelFromUserId(userId: Id): Channel | undefined;
    getSortedPrivateChannels(): Channel[];
    getMutableGuildChannelsForGuild(guildId: Id): ById<Channel>;
    getMutableGuildChannels(): ById<Channel>;
};
export const GuildStore: FluxStore & {
    getGuild(id: Id): Guild | undefined;
    getGuilds(): ById<Guild>;
    getGuildCount(): number;
    getRoles(guildId: Id): ById<Role>;
    getRole(guildId: Id, roleId: Id): Role | undefined;
};
export const GuildRoleStore: FluxStore & {
    getRolesSnapshot(guildId: Id): ById<Role>;
    getUnsafeMutableRoles(guildId: Id): ById<Role>;
    /** The highest first. */
    getSortedRoles(guildId: Id): Role[];
    getRole(guildId: Id, roleId: Id): Role | undefined;
    getManyRoles(guildId: Id, roleIds: readonly string[]): Role[];
    getEveryoneRole(guild: Guild | string): Role | undefined;
    getNumRoles(guildId: Id): number;
};
export const GuildMemberStore: FluxStore & {
    /** Only of members that Discord has told this client about. */
    getMember(guildId: Id, userId: Id): GuildMember | undefined;
    getMembers(guildId: Id): GuildMember[];
    getMemberIds(guildId: Id): string[];
    getNick(guildId: Id, userId: Id): string | null;
    isMember(guildId: Id, userId: Id): boolean;
};
export const GuildMemberCountStore: FluxStore & {
    getMemberCount(guildId: Id): number | undefined;
    getMemberCounts(): ById<number>;
    getOnlineCount(guildId: Id): number | undefined;
};
export const MessageStore: FluxStore & {
    getMessage(channelId: Id, messageId: Id): Message | undefined;
    /** The message as Discord sent it. */
    getRawMessage(channelId: Id, messageId: Id): any;
    /** The newest messages that this client has seen of a channel. */
    getMessages(channelId: Id): {
        _array: Message[];
        length: number;
        toArray(): Message[];
        first(): Message | undefined;
        last(): Message | undefined;
        get(messageId: string): Message | undefined;
        forEach(callback: (message: Message, index: number) => void): void;
        filter(callback: (message: Message, index: number) => unknown): Message[];
    };
};
export const PermissionStore: FluxStore & {
    can(permission: bigint, channelOrGuild: Channel | Guild | null | undefined, guildId?: Id, overwrites?: any, userId?: Id): boolean;
    computePermissions(channelOrGuild: Channel | Guild | null | undefined, guildId?: Id, overwrites?: any, userId?: Id): bigint;
    getChannelPermissions(channel: Channel): bigint;
    getGuildPermissions(guild: Pick<Guild, "id"> | string): bigint;
    canManageUser(permission: bigint, user: User | string, guild: Guild): boolean;
};
/** For PermissionStore.can: `PermissionsBits.MANAGE_MESSAGES`. */
export const PermissionsBits: Readonly<Record<
    "CREATE_INSTANT_INVITE" | "KICK_MEMBERS" | "BAN_MEMBERS" | "ADMINISTRATOR" | "MANAGE_CHANNELS" | "MANAGE_GUILD" | "ADD_REACTIONS" |
    "VIEW_AUDIT_LOG" | "PRIORITY_SPEAKER" | "STREAM" | "VIEW_CHANNEL" | "SEND_MESSAGES" | "SEND_TTS_MESSAGES" | "MANAGE_MESSAGES" | "EMBED_LINKS" |
    "ATTACH_FILES" | "READ_MESSAGE_HISTORY" | "MENTION_EVERYONE" | "USE_EXTERNAL_EMOJIS" | "VIEW_GUILD_ANALYTICS" | "CONNECT" | "SPEAK" |
    "MUTE_MEMBERS" | "DEAFEN_MEMBERS" | "MOVE_MEMBERS" | "USE_VAD" | "CHANGE_NICKNAME" | "MANAGE_NICKNAMES" | "MANAGE_ROLES" | "MANAGE_WEBHOOKS" |
    "MANAGE_GUILD_EXPRESSIONS" | "USE_APPLICATION_COMMANDS" | "REQUEST_TO_SPEAK" | "MANAGE_EVENTS" | "MANAGE_THREADS" | "CREATE_PUBLIC_THREADS" |
    "CREATE_PRIVATE_THREADS" | "USE_EXTERNAL_STICKERS" | "SEND_MESSAGES_IN_THREADS" | "USE_EMBEDDED_ACTIVITIES" | "MODERATE_MEMBERS" |
    "VIEW_CREATOR_MONETIZATION_ANALYTICS" | "USE_SOUNDBOARD" | "CREATE_GUILD_EXPRESSIONS" | "CREATE_EVENTS" | "USE_EXTERNAL_SOUNDS" |
    "SEND_VOICE_MESSAGES" | "SET_VOICE_CHANNEL_STATUS" | "SEND_POLLS" | "USE_EXTERNAL_APPS" | "PIN_MESSAGES" | "BYPASS_SLOWMODE"
, bigint>>;
export const PresenceStore: FluxStore & {
    getStatus(userId: Id): OnlineStatus;
    getActivities(userId: Id): Activity[];
    getClientStatus(userId: Id): ClientStatus;
    getState(): { clientStatuses: ById<ClientStatus>; [field: string]: any };
};
export const ReadStateStore: FluxStore & {
    lastMessageId(channelId: Id): string | undefined;
    ackMessageId(channelId: Id): string | undefined;
    hasUnread(channelId: Id): boolean;
    getOldestUnreadMessageId(channelId: Id): string | null | undefined;
};
export const RelationshipStore: FluxStore & {
    getRelationshipType(userId: Id): RelationshipType;
    isFriend(userId: Id): boolean;
    isBlocked(userId: Id): boolean;
    isIgnored(userId: Id): boolean;
    isBlockedOrIgnored(userId: Id): boolean;
    getNickname(userId: Id): string | undefined;
    getFriendIDs(): string[];
    getBlockedIDs(): string[];
    getIgnoredIDs(): string[];
    getRelationships(): ById<RelationshipType>;
    getMutableRelationships(): Map<string, RelationshipType>;
};
export const SelectedChannelStore: FluxStore & {
    /** The open channel. */
    getChannelId(): string | undefined;
    /** The voice channel that this client is in. */
    getVoiceChannelId(): string | undefined;
    getLastSelectedChannelId(): string | undefined;
};
export const SelectedGuildStore: FluxStore & {
    getGuildId(): string | undefined;
    getLastSelectedGuildId(): string | undefined;
};
export const SessionsStore: FluxStore & { getSessions(): ById<Session>; getSession(): undefined };
export interface SpotifyTrack {
    id: string;
    name: string;
    /** In milliseconds. */
    duration: number;
    isLocal: boolean;
    album: { id?: string; name: string; image?: { url: string; width: number; height: number } };
    artists: { id: string; name: string; type: "artist"; uri: string; href: string; external_urls: { spotify: string } }[];
}
/** What you listen to, from the activity that Discord shows on you. */
export const SpotifyStore: FluxStore & {
    getTrack(): SpotifyTrack | null;
    /** Cinder only: getTrack() with the ids of the artists and the album, asked for at Spotify if they are missing. Only for something the user just asked for. undefined when the account changed meanwhile. */
    loadTrack(): Promise<SpotifyTrack | null | undefined>;
    isPlaying(): boolean;
    getActivity(): Activity | null;
};
export const StickersStore: FluxStore & { getStickerById(id: Id): Sticker | undefined; getStickersByGuildId(guildId: Id): Sticker[]; getName(): string };
export const EmojiStore: FluxStore & {
    getCustomEmojiById(id: Id): CustomEmoji | undefined;
    getGuildEmoji(guildId: Id): GuildEmoji[];
    getDisambiguatedEmojiContext(guildId?: Id): { favoriteEmojisWithoutFetchingLatest: any[]; [field: string]: any };
};
export const TypingStore: FluxStore & {
    getName(): string;
    /** By the user's id: when it ends, in ms. */
    getTypingUsers(channelId: Id): ById<number>;
    isTyping(channelId: Id, userId: Id): boolean;
};
export declare enum DraftType { ChannelMessage = 0, ThreadSettings = 1, FirstThreadMessage = 2, ApplicationLauncherCommand = 3, Poll = 4, SlashCommand = 5, ForwardContextMessage = 6 }
export const DraftStore: FluxStore & {
    getName(): string;
    /** The text in the message box of the open channel, "" for any other. */
    getDraft(channelId: Id, type?: DraftType): string;
    getState(): any;
};
export interface CloudUpload { filename: string; mimeType?: string; isImage: boolean; isVideo: boolean; item: { file: File; [field: string]: any }; [field: string]: any; }
/** The files of a command's ATTACHMENT options, while it runs. */
export const UploadAttachmentStore: FluxStore & {
    getName(): string;
    getUpload(channelId: string, optionName: string, type: DraftType): CloudUpload | undefined;
    getUploads(channelId: string, type: DraftType): CloudUpload[];
    getFirstUpload(channelId: string, type: DraftType): CloudUpload | undefined;
    hasAdditionalUploads(channelId: string, type: DraftType): boolean;
    getUploadCount(channelId: string, type: DraftType): number;
};
export const UploadManager: {
    clearAll(channelId: string, type: DraftType): void;
    remove(channelId: string, name: string, type: DraftType): void;
};
export interface UserAffinity {
    otherUserId: string;
    isFriend?: boolean;
    dmProbability?: number;
    dmRank?: number;
    vcProbability?: number;
    vcRank?: number;
    serverMessageProbability?: number;
    serverMessageRank?: number;
    communicationProbability?: number;
    communicationRank?: number;
    [field: string]: any;
}
/** Whom you talk to most, as Discord counts it. Ask with fetch() first. */
export const UserAffinitiesStore: FluxStore & {
    getState(): any;
    getUserAffinities(): UserAffinity[];
    getUserAffinitiesMap(): Map<string, UserAffinity>;
    getUserAffinity(userId: Id): UserAffinity | undefined;
    isFetching(): boolean;
    shouldFetch(): boolean;
    compare(a: string, b: string): number;
    compareByDmProbability(a: string, b: string): number;
    fetch(force?: boolean): Promise<any>;
};
/** @deprecated Always empty. */
export const UserGuildJoinRequestStore: FluxStore & { computeGuildIds(): string[]; getRequest(guildId?: Id): undefined };
/** How you have muted a server or a channel. */
export const UserGuildSettingsStore: FluxStore & {
    getName(): string;
    isMuted(guildId: Id): boolean;
    isChannelMuted(guildId: Id, channelId: Id): boolean;
    getMessageNotifications(guildId: Id): number;
    getChannelMessageNotifications(guildId: Id, channelId: Id): number;
    isSuppressEveryoneEnabled(guildId: Id): boolean;
    isSuppressRolesEnabled(guildId: Id): boolean;
    getGuildFlags(guildId: Id): number;
    isOptInEnabled(guildId: Id): boolean;
};
export const VoiceStateStore: FluxStore & {
    /** By server ("@me" for calls), then by user. */
    getAllVoiceStates(): ById<ById<VoiceState>>;
    getVoiceStates(guildId?: Id): ById<VoiceState>;
    getVoiceState(guildId: Id, userId: Id): VoiceState | undefined;
    getVoiceStatesForChannel(channelId: Id): ById<VoiceState>;
    /** Without a user: you. */
    getVoiceStateForChannel(channelId: Id, userId?: Id): VoiceState | undefined;
    getVoiceStateForUser(userId: Id): VoiceState | undefined;
    getUserVoiceChannelId(guildId: Id, userId: Id): string | undefined;
    isInChannel(channelId: Id, userId?: Id): boolean;
};
export const ApplicationStreamingStore: FluxStore & {
    getName(): string;
    getAnyStreamForUser(userId: Id): Stream | null;
    getStreamForUser(userId: Id, guildId?: Id): Stream | null;
    getAllApplicationStreams(): Stream[];
    getAllApplicationStreamsForChannel(channelId: Id): Stream[];
    /** @deprecated Cinder doesn't know which stream you watch. */
    getActiveStreamForApplicationStream(stream?: Stream): null;
    getCurrentUserActiveStream(): Stream | null;
};
export const ApplicationStreamPreviewStore: FluxStore & {
    getName(): string;
    getPreviewURL(guildId: Id, channelId: string, ownerId: string): Promise<string | null>;
    getPreviewURLForStreamKey(streamKey: string): Promise<string | null>;
    getIsPreviewLoading(...args: any[]): boolean;
};

export function encodeStreamKey(stream: Pick<Stream, "guildId" | "channelId" | "ownerId">): string;
/** This client's gateway session. */
export function getSessionId(): string | undefined;
/** @internal Changes with the account. */
export function accountGeneration(): number;
/** @internal */
export function currentLogin(): any;
/** @internal */
export function addUpload(channelId: string, name: string, type: DraftType, upload: CloudUpload): void;

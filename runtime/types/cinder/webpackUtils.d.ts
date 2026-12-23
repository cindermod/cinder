// What Vencord finds in the web client's own code besides stores and components. @webpack/common exports it.
import type { Channel, FluxStore, GuildMember, User } from "@vencord/discord-types";
import type { ReactNode } from "react";

type Id = string | null | undefined;
type When = Date | number | string;
interface NamedStore extends FluxStore { getName(): string; }
/** A store with nothing in it: whatever is asked, the answer is undefined, and the log says so once. */
interface NoStore extends NamedStore { emitChange(): void; [member: string]: any; }

// ---- constants and addresses ----------------------------------------------------------------------
type Path = (id: string) => string;
type PathOf2 = (parent: string, id: string) => string;
export const Constants: {
    /** The paths of Discord's API that Cinder has. */
    readonly Endpoints: {
        ME: string; AUTH_SESSIONS: string; USER: Path; USER_PROFILE: Path; STICKER: Path; CHANNEL: Path; MESSAGES: Path; MESSAGE: PathOf2;
        REACTIONS(channelId: string, messageId: string, emoji: string): string;
        GUILD: Path; GUILD_CHANNELS: Path; GUILD_MEMBER: PathOf2; GUILD_EMOJIS: Path; GUILD_EMOJI: PathOf2; GUILD_STICKER_PACKS: Path; GUILD_STICKER: PathOf2;
    };
    readonly UserFlags: Readonly<Record<"STAFF" | "PARTNER" | "HYPESQUAD" | "BUG_HUNTER_LEVEL_1" | "HYPESQUAD_ONLINE_HOUSE_1" | "HYPESQUAD_ONLINE_HOUSE_2" | "HYPESQUAD_ONLINE_HOUSE_3" |
        "PREMIUM_EARLY_SUPPORTER" | "TEAM_PSEUDO_USER" | "BUG_HUNTER_LEVEL_2" | "VERIFIED_BOT" | "VERIFIED_DEVELOPER" | "CERTIFIED_MODERATOR" | "BOT_HTTP_INTERACTIONS" | "SPAMMER" | "ACTIVE_DEVELOPER", number>>;
    readonly FriendsSections: Readonly<Record<"ALL" | "ONLINE" | "PENDING" | "ADD_FRIEND", string>>;
};
export const IconUtils: {
    isAnimatedIconHash(hash: Id): boolean;
    hasAnimatedGuildIcon(guild: { icon?: string | null } | null | undefined): boolean;
    getDefaultAvatarURL(id: string, discriminator?: string): string;
    getUserAvatarURL(user: Pick<User, "id"> & Partial<User>, canAnimate?: boolean, size?: number): string;
    getUserBannerURL(options: { id: string; banner?: string | null; canAnimate?: boolean; size?: number }): string | undefined;
    getGuildMemberAvatarURLSimple(options: { guildId: string; userId: string; avatar?: string | null; canAnimate?: boolean; size?: number }): string | undefined;
    getGuildMemberAvatarURL(member: Pick<GuildMember, "guildId" | "userId"> & { avatar?: string | null }, canAnimate?: boolean): string | null;
    getGuildMemberBannerURL(options: { guildId: string; id: string; banner?: string | null; canAnimate?: boolean; size?: number }): string | undefined;
    getGuildIconURL(options: { id: string; icon?: string | null; canAnimate?: boolean; size?: number }): string | undefined;
    getGuildBannerURL(guild: { id: string; banner?: string | null }, canAnimate?: boolean): string | null;
    getChannelIconURL(channel: { id: string; icon?: string | null; applicationId?: string; size?: number }): string | undefined;
    getEmojiURL(emoji: { id: string; animated?: boolean; size?: number; forcePNG?: boolean }): string;
    getAvatarDecorationURL(options: { avatarDecoration: any; size?: number; canAnimate?: boolean }): string | undefined;
};
export const ApplicationAssetUtils: {
    /** The ids of an application's pictures, or of links, as an activity takes them. */
    fetchAssetIds(applicationId: string, keys: readonly (string | null | undefined)[]): Promise<(string | undefined)[]>;
    getAssetImage(applicationId: string, id: Id): string | undefined;
    /** @deprecated Not here: always undefined. */
    getAssets(...args: any[]): undefined;
    /** @deprecated Not here: always null. */
    getAssetFromImageURL(...args: any[]): null;
};

// ---- dates ----------------------------------------------------------------------------------------
export const DateUtils: {
    /** moment's formats, in English: "LT" is "5:03 PM". */
    dateFormat(date: When, format?: string): string;
    /** "Today at 5:03 PM". */
    calendarFormat(date: When): string;
    isSameDay(a: When, b: When): boolean;
    diffAsUnits(from: When, to: When): { days: number; hours: number; minutes: number; seconds: number };
};
/** @deprecated Always English. */
export const LocaleStore: NamedStore & { readonly locale: string };
/** @deprecated Always dark here. */
export const ThemeStore: NamedStore & { readonly theme: string; readonly systemTheme: string; readonly gradientPreset: undefined };
/** @deprecated Phoenix keeps Discord's texts to itself: a text is its name. */
export const i18n: { readonly t: Record<string, any>; readonly intl: { currentLocale: string; string(key: any): string; format(key: any, values?: any): string; formatToPlainString(key: any, values?: any): string; formatToMarkdownString(key: any, values?: any): string; formatToParts(key: any, values?: any): string } };

// ---- profiles and channels ------------------------------------------------------------------------
export interface UserProfile { userId: string; bio: string; pronouns?: string; banner: string | null; accentColor: number | null; badges: any[]; connectedAccounts: any[]; premiumType: number | null; premiumSince: Date | null; premiumGuildSince: Date | null; legacyUsername: string | null; [field: string]: any; }
/** The profiles that Discord loaded to show them since the first question: ask in start(). */
export const UserProfileStore: NamedStore & {
    getUserProfile(userId: string): UserProfile | undefined;
    getGuildMemberProfile(userId: string, guildId: Id): Record<string, any> | null;
    /** @deprecated Always false here. */
    isFetchingProfile(userId?: string): boolean;
};
export const DisplayProfileUtils: { getDisplayProfile(userId: string, guildId?: Id): (UserProfile & { guildId?: string }) | null; useDisplayProfile(userId: string, guildId?: Id): (UserProfile & { guildId?: string }) | null };
interface ListedChannel { channel: Channel; comparator: number; }
export const GuildChannelStore: NamedStore & {
    /** The channels you can see. 4: the categories. */
    getChannels(guildId: string): { id: string; SELECTABLE: ListedChannel[]; VOCAL: ListedChannel[]; 4: ListedChannel[]; count: number };
    getDefaultChannel(guildId: string): Channel | null;
    getSelectableChannelIds(guildId: string): string[];
    getVocalChannelIds(guildId: string): string[];
    /** @deprecated Not here: always undefined. */
    getAllGuilds(): undefined;
};
export const ChannelActionCreators: {
    /** Opens the direct message with somebody and gives its id. As in Discord, it is made when there is none. */
    openPrivateChannel(to: string | readonly string[] | { recipientIds: string | readonly string[] }): Promise<string | undefined>;
    /** @deprecated Always fails here. */
    preload(...args: any[]): Promise<never>;
};
export const ChannelRouter: { transitionToChannel(channelId: string): void; transitionToThread(channel: { id: string }): void };
/** @deprecated Always fails here: sendFiles of @api/Upload sends files. */
export const UploadHandler: { promptToUpload(...args: any[]): Promise<never> };

// ---- the client's own switches ----------------------------------------------------------------------
export const ComponentDispatch: {
    /** Only "INSERT_TEXT": `{ rawText }` is added at the end of the open message box. */
    dispatch(what: string, data?: { rawText?: string; plainText?: string; [field: string]: any }): void;
    dispatchToLastSubscribed(what: string, data?: { rawText?: string; plainText?: string; [field: string]: any }): void;
};
/** @deprecated Does nothing here. */
export const SettingsRouter: { openUserSettings(...args: any[]): void };
/** @deprecated There is nothing to load. */
export function loadUserSettingsModal(): Promise<void>;
/** @deprecated Does nothing here. */
export const ExpressionPickerStore: Record<"openExpressionPicker" | "closeExpressionPicker" | "toggleMultiExpressionPicker" | "toggleExpressionPicker" | "setExpressionPickerView" | "setSearchQuery" | "useExpressionPickerStore", (...args: any[]) => undefined>;
interface NoProtoSettings { getCurrentValue(): undefined; updateAsync(...args: any[]): Promise<never>; }
/** @deprecated Not here: use getUserSetting of @api/UserSettings. */
export const UserSettingsActionCreators: { FrecencyUserSettingsActionCreators: NoProtoSettings; PreloadedUserSettingsActionCreators: NoProtoSettings };

// ---- stores that Phoenix has nothing for ------------------------------------------------------------
/** @deprecated Empty here. */
export const ActiveJoinedThreadsStore: NoStore;
/** @deprecated Empty here. */
export const ChannelRTCStore: NoStore;
/** @deprecated Empty here. */
export const GIFPickerViewStore: NoStore;
/** @deprecated Empty here. */
export const GuildReadStateStore: NoStore;
/** @deprecated Empty here. */
export const MediaEngineStore: NoStore;
/** @deprecated Empty here. */
export const MessageRequestStore: NoStore;
/** @deprecated Empty here. */
export const NotificationSettingsStore: NoStore;
/** @deprecated Empty here. */
export const RunningGameStore: NoStore;
/** @deprecated Empty here. */
export const StreamerModeStore: NoStore;
/** @deprecated Empty here. */
export const UserSettingsProtoStore: NoStore;

// ---- libraries --------------------------------------------------------------------------------------
export { };   // (the class is only in Flux)
declare class Store {
    static displayName?: string;
    /** handlers: by event type. Returning false says that nothing changed. */
    constructor(dispatcher: any, handlers?: Record<string, (event: any) => unknown>);
    getName(): string;
    initialize(): void;
    emitChange(): void;
    addChangeListener(listener: () => void): void;
    removeChangeListener(listener: () => void): void;
    addReactChangeListener(listener: () => void): void;
    removeReactChangeListener(listener: () => void): void;
    syncWith(stores: readonly FluxStore[], listener: () => unknown): void;
}
export const Flux: {
    readonly Store: typeof Store;
    connectStores<Outer extends object, Inner extends object>(stores: readonly FluxStore[], map: (props: Outer) => Inner): (component: (props: Outer & Inner) => ReactNode) => (props: Outer) => ReactNode;
};
type SetState<T> = (part: T | Partial<T> | ((state: T) => T | Partial<T>), replace?: boolean) => void;
export interface StoreApi<T> {
    getState(): T;
    setState: SetState<T>;
    /** Gives what ends it. */
    subscribe(listener: (state: T, old: T) => void): () => void;
    getInitialState(): T;
}
export interface UseStore<T> extends StoreApi<T> { (): T; <U>(selector: (state: T) => U): U; }
type StateCreator<T> = (set: SetState<T>, get: () => T, api: StoreApi<T>) => T;
/** zustand's create: a store as a hook. */
export function zustandCreate<T>(init: StateCreator<T>): UseStore<T>;
export function zustandCreate<T>(): (init: StateCreator<T>) => UseStore<T>;
export interface PersistOptions<T> {
    name: string;
    storage?: { getItem(name: string): any; setItem(name: string, value: { state: any; version: number }): unknown };
    partialize?(state: T): any;
    version?: number;
    migrate?(saved: any, version: number): any;
    merge?(saved: any, now: T): T;
    onRehydrateStorage?(state: T): ((state?: T, error?: unknown) => void) | void;
}
/** zustand's persist. */
export function zustandPersist<T>(init: StateCreator<T>, options: PersistOptions<T>): StateCreator<T>;
/** Only clamp and debounce. Any other function gives undefined, and the log says so. */
export const lodash: { clamp(value: number, lower: number, upper?: number): number; debounce<Args extends any[]>(func: (...args: Args) => void, delay?: number): (...args: Args) => void };
export interface Match<V, R> {
    returnType<T>(): Match<V, T>;
    /** One or more patterns, then what to do. */
    with(...patternsAndHandler: any[]): Match<V, R>;
    when(test: (value: V) => unknown, handler: (value: V) => R): Match<V, R>;
    otherwise(handler: (value: V) => R): R;
    exhaustive(): R;
    run(): R;
}
/** ts-pattern's match, for values, objects of them and P. */
export function match<V, R = any>(value: V): Match<V, R>;
export const P: { when(test: (value: any) => unknown): any; any: any; _: any; union(...patterns: any[]): any; not(pattern: any): any };

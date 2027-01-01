import type { Channel, FluxEvent, FluxEventName, FluxStore, Guild, Message, OnlineStatus, User } from "@vencord/discord-types";
import type { ChannelType, UserFlags } from "@vencord/discord-types/enums";
import type {
    CSSProperties, DependencyList, Dispatch, EffectCallback, HTMLProps, MouseEvent, ReactElement, ReactNode, Reducer, RefObject, SetStateAction,
} from "react";
import type { TextSizes } from "@components/Text";
import type { ModalProps, ModalSizeName } from "@utils/modal";
import type { RestAPI, RestResponse } from "cinder/rest";

// What Vencord takes from Discord's code. Discord's new app has no such code: these are Cinder's own, with the same names.

/** The parts of a menu that opens with a right-click. */
export const Menu: {
    /** The menu itself, for `ContextMenuApi.openContextMenu()`. Items that you add to one of Discord's menus don't need it. */
    Menu(props: { navId: string; onClose?(): void; "aria-label"?: string; /** Does nothing on Cinder. */ color?: string; children?: ReactNode; }): ReactElement;
    /**
     * A line in a menu. With `children` it opens a menu of its own.
     * @example
     * <Menu.MenuItem id="copy-name" label="Copy Name" action={() => copyWithToast(user.username)} />
     */
    MenuItem(props: MenuItemProps): ReactElement;
    /** A line with a tick. */
    MenuCheckboxItem(props: MenuItemProps & { checked: boolean; }): ReactElement;
    /** One of several lines of which one is chosen. */
    MenuRadioItem(props: MenuItemProps & { group: string; checked: boolean; }): ReactElement;
    /** A line with something else in it, for example a slider. */
    MenuControlItem(props: { id: string; label?: string; freshNavAction?: boolean; control(props: Record<string, any>, ref: RefObject<any>): ReactNode; [name: string]: any; }): ReactElement;
    MenuSliderControl(props: {
        value: number; minValue?: number; maxValue?: number; onChange(value: number): void; renderValue?(value: number): string; [name: string]: any;
    }): ReactElement;
    /** Lines that belong together, with a thin line around them. */
    MenuGroup(props: { label?: string; children?: ReactNode; }): ReactElement;
    MenuSeparator(props?: {}): ReactElement;
};
export interface MenuItemProps {
    /** Your own name for it, at most 23 letters, the same each time. */
    id: string;
    label: ReactNode;
    /** Message menu only. Give this action a new click ID that expires on the next message menu or login change. */
    freshMessageAction?: boolean;
    /** Context menus other than messages. Expire this click when the target menu is rebuilt or the login changes. */
    freshNavAction?: boolean;
    /** Runs when the line is clicked. */
    action?(event?: any): unknown;
    /** A component, or the name of one of Discord's icons. */
    icon?: string | ((props: any) => ReactNode) | ReactElement | null;
    /** `"danger"` is red. */
    color?: "danger" | "default" | "brand" | (string & {});
    disabled?: boolean;
    children?: ReactNode;
    [name: string]: any;
}
/** Opens a menu of your own. */
export const ContextMenuApi: {
    /** Only from a click on something that your plugin drew. */
    openContextMenu(event: any, render: () => ReactNode): void;
    /** Does nothing: Discord closes the menu itself. */
    closeContextMenu(): void;
};

/** What this Discord has of React. `import { useState } from "@webpack/common"` works too. */
export const React: {
    createElement(type: any, props?: any, ...children: ReactNode[]): ReactElement;
    Fragment: any;
    useState: typeof useState; useEffect: typeof useEffect; useLayoutEffect: typeof useLayoutEffect; useMemo: typeof useMemo;
    useCallback: typeof useCallback; useRef: typeof useRef; useReducer: typeof useReducer;
};
/**
 * A value that the component keeps. Changing it draws the component again.
 * @example
 * const [open, setOpen] = useState(false);
 */
export function useState<S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
export function useState<S = undefined>(): [S | undefined, Dispatch<SetStateAction<S | undefined>>];
/** Runs after the component is drawn, again when one of `deps` changes. May give a function that cleans up. */
export function useEffect(effect: EffectCallback, deps?: DependencyList): void;
/** The same as `useEffect`. */
export function useLayoutEffect(effect: EffectCallback, deps?: DependencyList): void;
/** Works a value out only when one of `deps` changes. */
export function useMemo<T>(factory: () => T, deps: DependencyList): T;
/** Keeps a function the same until one of `deps` changes. */
export function useCallback<T extends (...args: any[]) => any>(callback: T, deps: DependencyList): T;
/** A value that the component keeps. Changing `current` doesn't draw it again. */
export function useRef<T>(initial: T): RefObject<T>;
export function useRef<T = undefined>(): RefObject<T | undefined>;
export function useReducer<S, A>(reducer: Reducer<S, A>, initial: S): [S, Dispatch<A>];

/** Discord's events. In a plugin `flux: { … }` is easier: it ends by itself. */
export const FluxDispatcher: {
    subscribe<Name extends FluxEventName>(type: Name, callback: (event: FluxEvent<Name>) => void): void;
    subscribe(type: string, callback: (event: any) => void): void;
    unsubscribe(type: string, callback: (event: any) => void): void;
    /**
     * Tells Discord that something happened. Only events that Discord's server sends work, and `LOCAL_ACTIVITY_UPDATE`:
     * your plugin's own activity. It goes with the next presence that Discord sends (your status changes, a game starts
     * or ends), and not while you are invisible or have activity sharing off. `activity: null` takes it away.
     * @example
     * FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", socketId: "MyPlugin", activity: { application_id: "0", name: "A book", type: 3, flags: 1 } });
     */
    dispatch(action: { type: string; [field: string]: any; }): Promise<void>;
};

/** The kinds of short messages. */
export type ToastType = "message" | "success" | "failure" | "custom" | "clip" | "link" | "forward" | "bookmark" | "clock";
/** Short messages at the edge of the window. `showToast()` is easier. */
export const Toasts: {
    Type: {
        MESSAGE: "message"; SUCCESS: "success"; FAILURE: "failure"; CUSTOM: "custom"; CLIP: "clip"; LINK: "link"; FORWARD: "forward";
        BOOKMARK: "bookmark"; CLOCK: "clock";
    };
    /** Does nothing on Cinder: Discord chooses the place. */
    Position: { TOP: 0; BOTTOM: 1; };
    genId(): string;
    show(toast: { message: string; type?: ToastType; id?: string; options?: Record<string, unknown>; }): void;
    /** Does nothing: Discord takes them away itself. */
    pop(): void;
    create(message: string, type: ToastType, options?: Record<string, unknown>): { message: string; type: ToastType; id: string; options?: Record<string, unknown>; };
};
/**
 * A short message that goes away by itself.
 * @example
 * showToast("Saved", Toasts.Type.SUCCESS);
 */
export function showToast(message: string, type?: ToastType): void;
export function showToast(toast: { text: string; variant?: ToastType | "critical"; }): void;

export { Parser } from "cinder/markdown";
/** The clipboard. `copyWithToast()` from @utils/clipboard also says that it worked. */
export const Clipboard: {
    /** Is the text there? On Linux that takes a moment, so `await` it. A failure is shown by itself. */
    copy(text: string): boolean | Promise<boolean>;
    SUPPORTS_COPY: true;
};
/** The same as `Clipboard`. */
export const ClipboardUtils: typeof Clipboard;
/** Goes to another place in Discord. */
export const NavigationRouter: {
    /** Only addresses like `/channels/@me/100000000000000001`. */
    transitionTo(path: string): void;
    transitionToGuild(guildId: string | null | undefined, channelId?: string | null, messageId?: string | null): void;
    /** Does nothing on Cinder. */
    back(): void;
    /** Does nothing on Cinder. */
    forward(): void;
    /** @deprecated Not on Cinder: the address is always empty. Use `SelectedChannelStore`. */
    getHistory(): { location: { pathname: string; }; };
};
export {
    UserStore, ChannelStore, GuildStore, GuildAvailabilityStore, GuildMemberStore, RelationshipStore, PresenceStore, SessionsStore, SpotifyStore,
    MessageStore, ReadStateStore, SelectedChannelStore, SelectedGuildStore, TypingStore, UserGuildSettingsStore,
    VoiceStateStore, DraftStore, DraftType, UploadAttachmentStore, UploadManager, ApplicationStreamingStore, ApplicationStreamPreviewStore,
    PermissionStore, PermissionsBits, GuildRoleStore, GuildMemberCountStore, EmojiStore, UserAffinitiesStore, StickersStore,
} from "cinder/stores";

/** A channel in `GuildChannelStore`, with its place in the list. */
export interface ListedChannel { channel: Channel; comparator: number; }
/** The channels of a server that you can see, in the order of Discord's list. */
export interface ListedChannels {
    id: string;
    /** The categories. The first one is always there, for channels without one: its id is `"null"`. */
    4: ListedChannel[];
    SELECTABLE: ListedChannel[];
    VOCAL: ListedChannel[];
    /** All of them, with the first category. */
    count: number;
}
/** The channels of a server that you can see, in order. Worked out each time you ask: keep the answer while you go through it. */
export const GuildChannelStore: FluxStore & {
    getChannels(guildId: string): ListedChannels;
    /** By server. In many servers this takes a while. */
    getAllGuilds(): Record<string, ListedChannels>;
    getSelectableChannels(guildId: string): ListedChannel[];
    getSelectableChannelIds(guildId: string): string[];
    getVocalChannelIds(guildId: string): string[];
    getDirectoryChannelIds(guildId: string): string[];
    /** The first one that isn't a voice channel; `null` if you see none. */
    getDefaultChannel(guildId: string): Channel | null;
    getSFWDefaultChannel(guildId: string): Channel | null;
    getFirstChannel(guildId: string, accepts?: (channel: Channel) => boolean, voiceToo?: boolean): Channel | null;
    getFirstChannelOfType(guildId: string, type: ChannelType): Channel | null;
    hasChannels(guildId: string): boolean;
    hasCategories(guildId: string): boolean;
    hasSelectableChannel(guildId: string, channelId: string): boolean;
};
/** A folder of the server list, or a server that is in none: then it has no id. */
export interface GuildFolder { folderId: number | undefined; folderName: string | undefined; folderColor: number | undefined; guildIds: string[]; }
/**
 * Your servers and folders in the order of the bar on the left. Discord often leaves that order out at the start. Then the
 * first time you ask you get the newest server first, and the store tells its listeners when Discord has answered.
 */
export const SortedGuildStore: FluxStore & {
    getGuildFolders(): GuildFolder[];
    getCompatibleGuildFolders(): GuildFolder[];
    getGuildFolderById(folderId: string | number | undefined): GuildFolder | undefined;
    getFlattenedGuildIds(): string[];
    getFlattenedGuilds(): Guild[];
};
/** Your DMs and groups, the one with the newest message first. */
export const PrivateChannelSortStore: FluxStore & { getPrivateChannelIds(): string[]; };
/** The language that you chose in Discord. `"en-US"` until it is known, as for the order of your servers. */
export const LocaleStore: FluxStore & { readonly locale: string; };
/** The theme: light, or which of the dark ones. */
export const ThemeStore: FluxStore & { readonly theme: "light" | "dark" | "darker" | "midnight"; getState(): { theme: string; }; };
/** For a store of your own. */
export const Flux: {
    /**
     * Your handlers get Discord's events, and after each one that doesn't return `false` the store's listeners are told.
     * @example
     * class CountStore extends Flux.Store {
     *     count = 0;
     * }
     * const counter = new CountStore(FluxDispatcher, { MESSAGE_CREATE() { counter.count++; } });
     */
    Store: new (dispatcher?: typeof FluxDispatcher, handlers?: Record<string, (event: any) => unknown>) => FluxStore & {
        initialize(): void;
        initializeIfNeeded(): void;
        addReactChangeListener(callback: () => void): void;
        removeReactChangeListener(callback: () => void): void;
        /** Gone after the first time that it returns `false`. */
        addConditionalChangeListener(callback: () => boolean | void): void;
    };
};
/** Goes to a channel. */
export const ChannelRouter: {
    transitionToChannel(channelId: string): void;
    transitionToThread(thread: Channel, messageId?: string): void;
};
/** DMs with somebody. */
export const ChannelActionCreators: {
    /** The id of your DM with somebody. If there is none yet Discord makes one, which the other person doesn't notice. */
    getOrEnsurePrivateChannel(userId: string): Promise<string>;
    /** The same, and goes there. Only for one person: it can't make groups. */
    openPrivateChannel(who: string | string[] | { recipientIds: string | string[]; navigateToChannel?: boolean; [option: string]: any; }): Promise<string>;
};
/** The pictures of an activity (`LOCAL_ACTIVITY_UPDATE` in `FluxDispatcher.dispatch()`). */
export const ApplicationAssetUtils: {
    /** For links to pictures, or names of pictures that the application has: what goes into `assets.large_image`. `undefined` where there is none. */
    fetchAssetIds(applicationId: string, keys: string[]): Promise<(string | undefined)[]>;
    /** The address of a picture that `fetchAssetIds()` gave. */
    getAssetImage(applicationId: string, asset: string | undefined, size?: number): string | undefined;
};
/**
 * Signals to the message box: `INSERT_TEXT` (`{ rawText, plainText }`) puts a text at its end, `CLEAR_TEXT` empties it. Other
 * names only reach listeners that plugins added.
 */
export const ComponentDispatch: {
    dispatch(name: string, data?: any): void;
    safeDispatch(name: string, data?: any): void;
    dispatchToLastSubscribed(name: string, data?: any): void;
    subscribe(name: string, callback: (data: any) => void): void;
    unsubscribe(name: string, callback: (data: any) => void): void;
    hasSubscribers(name: string): boolean;
};
/** Values of Discord's client. */
export const Constants: {
    /** Addresses for `RestAPI`, those that plugins use: a text, or a function of the ids. */
    Endpoints: Record<"ME" | "USER_CHANNELS" | "AUTH_SESSIONS" | "ATTACHMENTS_REFRESH_URLS" | "UNFURL_EMBED_URLS" | "SEARCH_TABS_DMS", string>
        & Record<"USER" | "CHANNEL" | "MESSAGES" | "TYPING" | "MESSAGE_CREATE_ATTACHMENT_UPLOAD" | "SEND_SOUNDBOARD_SOUND" | "GUILD" | "GUILD_CHANNELS" | "GUILD_ROLES" | "GUILD_EMOJIS"
            | "STICKER" | "GUILD_STICKER_PACKS" | "SEARCH_GUILD" | "SEARCH_CHANNEL", (id: string) => string>
        & Record<"MESSAGE" | "GUILD_MEMBER" | "GUILD_ROLE" | "GUILD_ROLE_MEMBER_IDS" | "GUILD_EMOJI" | "GUILD_STICKER", (id: string, second: string) => string>
        & { REACTIONS(channelId: string, messageId: string, emoji: string): string; REACTION(channelId: string, messageId: string, emoji: string, userId: string): string; };
    UserFlags: Record<keyof typeof UserFlags, number>;
    FriendsSections: Record<"ALL" | "ONLINE" | "PENDING" | "SUGGESTIONS" | "BLOCKED" | "ADD_FRIEND", string>;
};
/** Dates as Discord writes them, in English. */
export const DateUtils: {
    isSameDay(a: Date | number | string, b: Date | number | string): boolean;
    /** moment's letters: `"LT"` is 3:05 PM, `"LLLL"` Friday, December 4, 2026 3:05 PM, or `"YYYY-MM-DD HH:mm"`. */
    dateFormat(date: Date | number | string, format: string): string;
    /** "Today at 3:05 PM", "Yesterday at 3:05 PM", else "12/04/2026 3:05 PM". */
    calendarFormat(date: Date | number | string): string;
    diffAsUnits(start: Date | number, end: Date | number): { days: number; hours: number; minutes: number; seconds: number; };
};
type By<T> = keyof T | string | ((value: T) => unknown);
/** Only these functions of lodash. */
export const lodash: {
    chunk<T>(list: readonly T[], size?: number): T[][];
    clamp(n: number, low: number, high: number): number;
    debounce<F extends (...args: any[]) => any>(fn: F, wait?: number, options?: { leading?: boolean; trailing?: boolean; maxWait?: number; }): F & { cancel(): void; flush(): ReturnType<F>; };
    throttle<F extends (...args: any[]) => any>(fn: F, wait?: number, options?: { leading?: boolean; trailing?: boolean; }): F & { cancel(): void; flush(): ReturnType<F>; };
    findLastIndex<T>(list: readonly T[], by: By<T> | Partial<T>): number;
    isEqual(a: unknown, b: unknown): boolean;
    mapValues<T, R = any>(object: Record<string, T>, by: string | ((value: T, key: string) => R)): Record<string, R>;
    partition<T>(list: readonly T[], by: By<T> | Partial<T>): [T[], T[]];
    sortBy<T>(list: readonly T[], ...by: (By<T> | By<T>[])[]): T[];
    /** What is in only one of the lists. */
    xor<T>(...lists: (readonly T[])[]): T[];
};

export { RestAPI } from "cinder/rest";
export { fetchUserLook, UserProfileStore } from "cinder/userLook";
export { IconUtils } from "cinder/iconUtils";
export { openModal, openModalLazy, closeModal, closeAllModals, openMediaModal } from "@utils/modal";
/** People that Cinder may not have seen yet. */
export const UserUtils: {
    /**
     * From what Cinder knows, else from Discord. Fails if there is no such person, and for a while (`paused: true` in the
     * error) after Discord refused to answer. Then show what you have, and don't try again by yourself.
     */
    getUser(id: string): Promise<User>;
};

export interface TextInputProps {
    value?: string | number;
    /** The text at the start, when you don't give `value`. */
    defaultValue?: string | number;
    /** Gets the text, not an event. */
    onChange?(text: string, name?: string): void;
    placeholder?: string;
    name?: string;
    id?: string;
    type?: string;
    style?: CSSProperties;
    [name: string]: any;
}
/** A field for one line of text. */
export function TextInput(props: TextInputProps): ReactElement;
/** A field for text of several lines (`rows`: how many it shows at least, normally 3). Where `textAreaKeepsLines()` is false it is a `TextInput`. */
export function TextArea(props: TextInputProps & { rows?: number; }): ReactElement;
/** Only in Cinder: whether a `TextArea` has several lines here. If not, line breaks in its text are lost: show them as `\n`, for example. */
export function textAreaKeepsLines(): boolean;
/** @deprecated Not on Cinder. Use `Date`. */
export const moment: undefined;
/** Asks stores in a component. It isn't drawn again when they change; it is asked each time it is drawn. */
export function useStateFromStores<T>(stores: readonly object[], getState: () => T, deps?: DependencyList | null, isEqual?: (a: NoInfer<T>, b: NoInfer<T>) => boolean): T;

export interface TooltipOptions {
    /** What it says. */
    text: ReactNode;
    /** `"left"` and `"right"` are shown on top. */
    position?: "top" | "bottom" | "left" | "right" | (string & {});
    shouldShow?: boolean;
    forceOpen?: boolean;
    spacing?: number;
    [name: string]: any;
}
/**
 * A text that shows while the mouse is over something. The child is a function that gets props for it.
 * @example
 * <Tooltip text="Hi">{props => <span {...props}>Over here</span>}</Tooltip>
 */
export function Tooltip(props: TooltipOptions & { children?: ReactNode | ((props: Record<string, any>) => ReactNode); }): ReactElement;
export namespace Tooltip {
    const Colors: { [name in "PRIMARY" | "BLACK" | "GREY" | "BRAND" | "GREEN" | "YELLOW" | "RED" | "CUSTOM" | "PREMIUM"]: string; };
    const Positions: { [name in "TOP" | "BOTTOM" | "LEFT" | "RIGHT" | "CENTER" | "WINDOW_CENTER"]: string; };
}
/** The same around normal children. */
export function TooltipContainer(props: TooltipOptions & { children?: ReactNode; className?: string; }): ReactElement;
/** The colour of a status, for example `"#23a55a"`. */
export function useStatusFillColor(status: OnlineStatus): string;

/** What Discord sends with a reply. */
export interface ReplyOptions {
    messageReference?: { guild_id?: string; channel_id: string; message_id: string; };
    allowedMentions?: { parse?: string[]; replied_user?: boolean; };
}
/** Does something with a message. */
export const MessageActions: {
    /** Only from a click on a message or a key of your plugin. */
    startEditMessage(channelId: string, messageId: string, content?: string): void;
    /** Does nothing on Cinder. */
    endEditMessage(channelId?: string): void;
    /** Goes to a message. */
    jumpToMessage(target: { channelId: string; messageId?: string; flash?: boolean; [option: string]: any; }): void;
    /** Deletes a message at once, without asking. */
    deleteMessage(channelId: string, messageId: string): Promise<RestResponse>;
    /** Discord's "Wave to say hi!". */
    sendGreetMessage(channelId: string, stickerId: string, options?: ReplyOptions): Promise<RestResponse>;
    /** Sends a message without files in your name. `sendMessage()` from @utils/discord is easier. */
    _sendMessage(channelId: string, message?: { content?: string; tts?: boolean; [field: string]: any; }, options?: ReplyOptions & { stickerIds?: string[]; flags?: number; poll?: unknown; [option: string]: any; }): Promise<RestResponse>;
    /** The same with Vencord's order of arguments; the third one has no effect. */
    sendMessage(channelId: string, message?: { content?: string; tts?: boolean; [field: string]: any; }, waitForChannelReady?: boolean, options?: ReplyOptions & { stickerIds?: string[]; flags?: number; poll?: unknown; [option: string]: any; }): Promise<RestResponse>;
    getSendMessageOptionsForReply(reply: { message: any; channel?: any; shouldMention?: boolean; showMentionToggle?: boolean; } | null | undefined): ReplyOptions;
};
/** @deprecated Not on Cinder: it never knows that you are answering. */
export const PendingReplyStore: Omit<FluxStore, "emitChange"> & { getPendingReply(channelId: string): undefined; };
/** @deprecated Not on Cinder: it never knows that you are editing. */
export const EditMessageStore: { isEditing(channelId?: string, messageId?: string): false; isEditingAny(channelId?: string): false; getEditingMessage(channelId?: string): null; getName(): string; };
/** The names of a person. */
export const UsernameUtils: {
    /** The name that they chose to show, else the username. */
    getName(user: Partial<User> | null | undefined): string | undefined;
    getGlobalName(user: Partial<User> | null | undefined): string | null;
    getUserTag(user: Partial<User> | null | undefined): string | undefined;
};
/** The account that is signed in. Cinder never gives its login key. */
export const AuthenticationStore: { getId(): string | undefined; getSessionId(): string | undefined; getName(): string; };
/** @deprecated Not on Cinder: it always says that the window is in front. */
export const WindowStore: Omit<FluxStore, "emitChange"> & { isFocused(): true; isElementFullScreen(): false; getName(): string; };
/** Kinds of messages by what can be done with them. */
export const MessageTypeSets: { REPLYABLE: Set<number>; };
/** Discord's ids say when something was made. */
export const SnowflakeUtils: {
    /** In milliseconds: `new Date(SnowflakeUtils.extractTimestamp(id))`. */
    extractTimestamp(id: string): number;
    fromTimestamp(ms: number): string;
    /** How old it is, in milliseconds. */
    age(id: string): number;
};

export { Button } from "@components/Button";
export { Switch } from "@components/Switch";
export { FormSwitch } from "@components/FormSwitch";
/** Text in one of Discord's looks. */
export function Text(props: HTMLProps & {
    /** Size and weight, `"text-md/normal"` if you leave it out. */
    variant?: `${"text" | "heading"}-${keyof typeof TextSizes}/${string}` | (string & {});
    tag?: keyof JSX.IntrinsicElements;
}): ReactElement;
/** The same as `Text`, with `variant="heading-lg/semibold"` or such. */
export const Heading: typeof Text;
/** The parts of Discord's older settings pages. */
export const Forms: {
    FormTitle(props: { tag?: keyof JSX.IntrinsicElements; style?: CSSProperties; children?: ReactNode; [name: string]: any; }): ReactElement;
    FormText(props: { style?: CSSProperties; children?: ReactNode; [name: string]: any; }): ReactElement;
    FormSection(props: { title?: ReactNode; style?: CSSProperties; children?: ReactNode; [name: string]: any; }): ReactElement;
    FormDivider(props: { style?: CSSProperties; [name: string]: any; }): ReactElement;
    FormSwitch(props: { value: boolean; note?: ReactNode; onChange(value: boolean): void; disabled?: boolean; hideBorder?: boolean; children?: ReactNode; }): ReactElement;
};
/** A small title in capitals. */
export const FormTitle: typeof Forms.FormTitle;
/** Grey text. */
export const FormText: typeof Forms.FormText;
/** Parts under a title. */
export const FormSection: typeof Forms.FormSection;
/** A thin line. */
export const FormDivider: typeof Forms.FormDivider;
/** A box to tick. */
export function Checkbox(props: { value: boolean; onChange?(event: MouseEvent, value: boolean): void; disabled?: boolean; children?: ReactNode; [name: string]: any; }): ReactElement;

export type { ModalSizeName };
export interface ModalAction {
    text: string;
    variant?: "primary" | "secondary" | "critical-primary" | "critical-secondary" | "critical" | "danger" | "expressive" | (string & {});
    onClick?(): unknown;
    disabled?: boolean;
}
/** A window with a title and buttons, for `openModal()`. */
export function Modal(props: Partial<ModalProps> & {
    title: ReactNode;
    subtitle?: ReactNode;
    /** The buttons at the bottom. */
    actions?: ModalAction[];
    /** Next to the buttons, for example a box to tick. */
    actionBarInput?: ReactNode;
    /** A box with a text above the content; red with `"critical"`. */
    notice?: { message: ReactNode; type?: "critical" | (string & {}); };
    /** Above the content, for example a search field. */
    input?: ReactNode;
    size?: ModalSizeName;
    children?: ReactNode;
    [name: string]: any;
}): ReactElement;
/** Tabs. `selectedItem` is the id of the one that is open. */
export function TabBar(props: { selectedItem: string | number; onItemSelect(id: any): void; children?: ReactNode; style?: CSSProperties; [name: string]: any; }): ReactElement;
export namespace TabBar {
    function Item(props: { id: string | number; disabled?: boolean; children?: ReactNode; [name: string]: any; }): ReactElement;
}
/** A date as Discord shows it at a message. */
export function Timestamp(props: { timestamp: Date | string | number; compact?: boolean; style?: CSSProperties; [name: string]: any; }): ReactElement;
export interface SelectOption<T = any> {
    label: string;
    value: T;
    disabled?: boolean;
    [name: string]: any;
}
/** A list to choose from. */
export function Select<T = any>(props: {
    options: readonly SelectOption<T>[];
    isSelected(value: T): boolean;
    select(value: T): void;
    serialize?(value: NoInfer<T>): string;
    placeholder?: string;
    closeOnSelect?: boolean;
    isDisabled?: boolean;
    maxVisibleItems?: number;
    [name: string]: any;
}): ReactElement;
/** A list to choose from, with a search field. With `multi` the value is a list. */
export function SearchableSelect(props: {
    options: readonly SelectOption[];
    value: any;
    onChange(value: any): void;
    placeholder?: string;
    closeOnSelect?: boolean;
    maxVisibleItems?: number;
    multi?: boolean;
    isDisabled?: boolean;
    [name: string]: any;
}): ReactElement;

/** An element that can be clicked. It can't be reached with the keyboard. */
export function Clickable(props: HTMLProps & { tag?: string; }): ReactElement;
/** A box that scrolls up and down when its `style` has a `height` or `maxHeight`. Without one it is as high as its content. */
export function ScrollerThin(props: HTMLProps & { orientation?: "vertical" | "horizontal"; fade?: boolean; }): ReactElement;
/** The same as `ScrollerThin`. */
export function ScrollerAuto(props: HTMLProps & { orientation?: "vertical" | "horizontal"; fade?: boolean; }): ReactElement;
/** The same as `ScrollerThin`. */
export function ScrollerNone(props: HTMLProps & { orientation?: "vertical" | "horizontal"; fade?: boolean; }): ReactElement;
/** A round picture, with a dot for the status if you give one. `size` is `"SIZE_40"` if you leave it out. */
export function Avatar(props: HTMLProps & { src?: string; size?: string | number; status?: string; statusColor?: string; isMobile?: boolean; isTyping?: boolean; }): ReactElement;
/** A link that opens `href`. It doesn't ask first, as Discord's does. */
export function MaskedLink(props: HTMLProps & { href?: string; title?: string; }): ReactElement;
/** What a window of `Alerts` can have. */
export interface AlertOptions {
    title?: ReactNode;
    body?: ReactNode;
    /** `"Okay"` if you leave it out. */
    confirmText?: string;
    /** There is a second button only when this is set. */
    cancelText?: string;
    secondaryConfirmText?: string;
    /** A name with "red" or "danger" in it makes the button red. */
    confirmColor?: string;
    confirmVariant?: string;
    onConfirm?(): void;
    onCancel?(): void;
    onConfirmSecondary?(): void;
    /** Runs when the window is gone, whatever the answer was. */
    onCloseCallback?(): void;
    [option: string]: any;
}
/**
 * A small window with a question, one at a time.
 * @example
 * Alerts.show({ title: "Delete it?", body: "It can't be brought back.", confirmText: "Delete", cancelText: "Cancel", onConfirm: remove });
 */
export const Alerts: {
    show(options: AlertOptions): void;
    /** The answer as a promise. Closing the window is a no, and so is switching the plugin off. */
    confirm(options: AlertOptions): Promise<boolean>;
    close(): void;
};
export { ConfirmModal } from "@components/ConfirmModal";

// ---- What Vencord has here and Cinder doesn't. Written down so that an editor says so. ----

/** @deprecated Not on Cinder. */
export const AccessibilityStore: never;
/** @deprecated Not on Cinder. */
export const ActiveJoinedThreadsStore: never;
/** @deprecated Not on Cinder. */
export const Animations: never;
/** @deprecated Not on Cinder. */
export const ApplicationCommandIndexStore: never;
/** @deprecated Not on Cinder. */
export const ApplicationStore: never;
/** @deprecated Not on Cinder. */
export const AuthorizedAppsStore: never;
/** @deprecated Not on Cinder. */
export const CallStore: never;
/** @deprecated Not on Cinder. */
export const ChannelMemberStore: never;
/** @deprecated Not on Cinder. */
export const ChannelRTCStore: never;
/** @deprecated Not on Cinder. */
export const ChannelSectionStore: never;
/** @deprecated Not on Cinder. */
export const ClientThemesBackgroundStore: never;
/** @deprecated Not on Cinder. */
export const CollapsedVoiceChannelStore: never;
/** @deprecated Not on Cinder. */
export const ColorPicker: never;
/** @deprecated Not on Cinder. */
export const ConnectedAccountsStore: never;
/** @deprecated Not on Cinder. */
export const createListScroller: never;
/** @deprecated Not on Cinder. */
export const createRoot: never;
/** @deprecated Not on Cinder. */
export const createScroller: never;
/** @deprecated Not on Cinder. */
export const Dialog: never;
/** @deprecated Not on Cinder. */
export const DisplayProfileUtils: never;
/** @deprecated Not on Cinder. */
export const ExperimentStore: never;
/** @deprecated Not on Cinder. */
export const ExpressionPickerStore: never;
/** @deprecated Not on Cinder. */
export const FocusLock: never;
/** @deprecated Not on Cinder. */
export const FriendsStore: never;
/** @deprecated Not on Cinder. */
export const GIFPickerViewStore: never;
/** @deprecated Not on Cinder. */
export const GuildReadStateStore: never;
/** @deprecated Not on Cinder. */
export const GuildScheduledEventStore: never;
/** @deprecated Not on Cinder. */
export const i18n: never;
/** @deprecated Not on Cinder. */
export const InstantInviteStore: never;
/** @deprecated Not on Cinder. */
export const InviteActions: never;
/** @deprecated Not on Cinder. */
export const InviteStore: never;
/** @deprecated Not on Cinder. */
export const JoinedThreadsStore: never;
/** @deprecated Not on Cinder. */
export const ListScrollerAuto: never;
/** @deprecated Not on Cinder. */
export const listScrollerClasses: never;
/** @deprecated Not on Cinder. */
export const ListScrollerThin: never;
/** @deprecated Not on Cinder. */
export const match: never;
/** @deprecated Not on Cinder. */
export const MediaEngineStore: never;
/** @deprecated Not on Cinder. */
export const MessageCache: never;
/** @deprecated Not on Cinder. */
export const MessageRequestStore: never;
/** @deprecated Not on Cinder. */
export const NotificationSettingsStore: never;
/** @deprecated Not on Cinder. */
export const OAuth2AuthorizeModal: never;
/** @deprecated Not on Cinder. Use `openUserProfile()` from @utils/discord. */
export const openUserProfileModal: never;
/** @deprecated Not on Cinder. */
export const OverridePremiumTypeStore: never;
/** @deprecated Not on Cinder. */
export const Popout: never;
/** @deprecated Not on Cinder. */
export const PopoutActions: never;
/** @deprecated Not on Cinder. */
export const PopoutWindowStore: never;
/** @deprecated Not on Cinder. */
export const ReactDOM: never;
/** @deprecated Not on Cinder. */
export const ReferencedMessageStore: never;
/** @deprecated Not on Cinder. */
export const RoleMemberPopout: never;
/** @deprecated Not on Cinder. */
export const RTCConnectionStore: never;
/** @deprecated Not on Cinder. */
export const RunningGameStore: never;
/** @deprecated Not on Cinder. */
export const SafetyHubStore: never;
/** @deprecated Not on Cinder. */
export const scrollerClasses: never;
/** @deprecated Not on Cinder. */
export const SelfPresenceStore: never;
/** @deprecated Not on Cinder. */
export const SettingsRouter: never;
/** @deprecated Not on Cinder. */
export const Slider: never;
/** @deprecated Not on Cinder. */
export const SoundboardStore: never;
/** @deprecated Not on Cinder. */
export const SpellCheckStore: never;
/** @deprecated Not on Cinder. */
export const StreamerModeStore: never;
/** @deprecated Not on Cinder. */
export const ThreadMemberListStore: never;
/** @deprecated Not on Cinder. */
export const UploadHandler: never;
/** @deprecated Not on Cinder. It is in cinder/stores. */
export const UserGuildJoinRequestStore: never;
/** @deprecated Not on Cinder. */
export const UserProfileSettingsStore: never;
/** @deprecated Not on Cinder. */
export const UserSettingsActionCreators: never;
/** @deprecated Not on Cinder. */
export const UserSettingsProtoStore: never;
/** @deprecated Not on Cinder. */
export const UserSummaryItem: never;
/** @deprecated Not on Cinder. */
export const useToken: never;
/** @deprecated Not on Cinder. */
export const zustandCreate: never;
/** @deprecated Not on Cinder. */
export const zustandPersist: never;

// What Vencord finds in Discord's webpack modules, as far as Cinder has it.
import type { User } from "@vencord/discord-types";
import type { ToastPosition } from "@vencord/discord-types/enums";
import type { CSSProperties, DependencyList, Dispatch, EffectCallback, HTMLAttributes, InputHTMLAttributes, MouseEvent, MutableRefObject, ReactElement, ReactNode, SetStateAction } from "react";
import type * as Types from "react";
import type { ModalProps, ModalSize } from "@utils/modal";
import type { RestResponse } from "cinder/rest";

export {
    ApplicationStreamingStore, ApplicationStreamPreviewStore, ChannelStore, DraftStore, DraftType, EmojiStore, GuildMemberCountStore,
    GuildMemberStore, GuildRoleStore, GuildStore, MessageStore, PermissionsBits, PermissionStore, PresenceStore, ReadStateStore,
    RelationshipStore, SelectedChannelStore, SelectedGuildStore, SessionsStore, SpotifyStore, TypingStore, UploadAttachmentStore,
    StickersStore, UploadManager, UserAffinitiesStore, UserGuildSettingsStore, UserStore, VoiceStateStore
} from "cinder/stores";
export {
    ActiveJoinedThreadsStore, ApplicationAssetUtils, ChannelActionCreators, ChannelRouter, ChannelRTCStore, ComponentDispatch, Constants, DateUtils, DisplayProfileUtils, ExpressionPickerStore, Flux,
    GIFPickerViewStore, GuildChannelStore, GuildReadStateStore, i18n, IconUtils, loadUserSettingsModal, LocaleStore, lodash, match, MediaEngineStore, MessageRequestStore,
    NotificationSettingsStore, P, RunningGameStore, SettingsRouter, StreamerModeStore, ThemeStore, UploadHandler, UserProfileStore,
    UserSettingsActionCreators, UserSettingsProtoStore, zustandCreate, zustandPersist
} from "cinder/webpackUtils";
export {
    Animations, Avatar, Clickable, ColorPicker, createRoot, Dialog, FocusLock, MaskedLink, OAuth2AuthorizeModal, Popout, RoleMemberPopout, ScrollerAuto, ScrollerNone, ScrollerThin, Slider, UserSummaryItem, useToken
} from "cinder/webpackComponents";
export { Parser } from "cinder/markdown";
export { RestAPI } from "cinder/rest";
export { closeAllModals, closeModal, openMediaModal, openModal, openModalLazy } from "@utils/modal";
export { Button } from "@components/Button";
export { FormSwitch } from "@components/FormSwitch";
export { Switch } from "@components/Switch";

// ---- hooks ----------------------------------------------------------------------------------------
export function useState<S>(initial: S | (() => S)): [state: S, setState: Dispatch<SetStateAction<S>>];
export function useState<S = undefined>(): [state: S | undefined, setState: Dispatch<SetStateAction<S | undefined>>];
export function useEffect(effect: EffectCallback, deps?: DependencyList): void;
export function useLayoutEffect(effect: EffectCallback, deps?: DependencyList): void;
export function useMemo<T>(factory: () => T, deps: DependencyList): T;
export function useCallback<T extends (...args: any[]) => any>(callback: T, deps: DependencyList): T;
export function useRef<T>(initial: T): MutableRefObject<T>;
export function useRef<T>(initial: T | null): MutableRefObject<T | null>;
export function useRef<T = undefined>(): MutableRefObject<T | undefined>;
export function useReducer<S, A = void>(reducer: (state: S, action: A) => S, initial: S): [state: S, dispatch: (action: A) => void];
export function useReducer<S, A, I>(reducer: (state: S, action: A) => S, argument: I, init: (argument: I) => S): [state: S, dispatch: (action: A) => void];
/** Reads stores in an element: it is drawn again after every event, and once a second. */
export function useStateFromStores<T>(stores: readonly any[], getState: () => T, deps?: any, isEqual?: (a: T, b: T) => boolean): T;
/** The colour of a status, `#rrggbb`. */
export function useStatusFillColor(status: string, ...rest: any[]): string;

export const React: {
    createElement(type: any, props?: any, ...children: ReactNode[]): ReactElement;
    Fragment(props: { children?: ReactNode }): ReactNode;
    useState: typeof useState;
    useEffect: typeof useEffect;
    useLayoutEffect: typeof useLayoutEffect;
    useMemo: typeof useMemo;
    useCallback: typeof useCallback;
    useRef: typeof useRef;
    useReducer: typeof useReducer;
};
/** `React.ReactNode` and the like, as types. */
export declare namespace React {
    type ChangeEvent<T = unknown> = Types.ChangeEvent<T>;
    type ComponentProps<T> = Types.ComponentProps<T>;
    type ComponentType<P = {}> = Types.ComponentType<P>;
    type CSSProperties = Types.CSSProperties;
    type DependencyList = Types.DependencyList;
    type Dispatch<A> = Types.Dispatch<A>;
    type EffectCallback = Types.EffectCallback;
    type FC<P = {}> = Types.FC<P>;
    type FunctionComponent<P = {}> = Types.FunctionComponent<P>;
    type HTMLAttributes<T = unknown> = Types.HTMLAttributes<T>;
    type Key = Types.Key;
    type KeyboardEvent<T = unknown> = Types.KeyboardEvent<T>;
    type MouseEvent<T = unknown> = Types.MouseEvent<T>;
    type MouseEventHandler<T = unknown> = Types.MouseEventHandler<T>;
    type MutableRefObject<T> = Types.MutableRefObject<T>;
    type PropsWithChildren<P = {}> = Types.PropsWithChildren<P>;
    type ReactElement<P = any> = Types.ReactElement<P>;
    type ReactNode = Types.ReactNode;
    type RefObject<T> = Types.RefObject<T>;
    type SetStateAction<S> = Types.SetStateAction<S>;
    type SVGProps<T = unknown> = Types.SVGProps<T>;
}

// ---- what a plugin does in Discord ----------------------------------------------------------------
export interface FluxAction { type: string; [field: string]: any; }
export const FluxDispatcher: {
    /** Unsubscribe in stop(). `flux` in definePlugin does both for you. */
    subscribe(type: string, listener: (action: any) => void): void;
    unsubscribe(type: string, listener: (action: any) => void): void;
    /** Hands Discord an event that the gateway never sent. */
    dispatch(action: FluxAction): Promise<void>;
};
export const MessageActions: {
    /** Only inside a message click or a keybind of a plugin. */
    startEditMessage(channelId: string, messageId: string, content?: string): void;
    /** @deprecated Does nothing here. */
    endEditMessage(...args: any[]): void;
    jumpToMessage(to: { channelId: string; messageId?: string; [option: string]: any }): void;
    deleteMessage(channelId: string, messageId: string, ...rest: any[]): Promise<RestResponse>;
    sendGreetMessage(channelId: string, stickerId: string, options?: any): Promise<RestResponse>;
    _sendMessage(channelId: string, message: { content?: string; tts?: boolean; [field: string]: any }, options?: any): Promise<RestResponse>;
    getSendMessageOptionsForReply(reply: any): any;
};
export const NavigationRouter: {
    /** "/channels/<server or @me>/<channel>" */
    transitionTo(path: string): void;
    transitionToGuild(guildId: string | null | undefined, channelId?: string, messageId?: string): void;
    /** @deprecated Does nothing here. */
    back(): void;
    /** @deprecated Does nothing here. */
    forward(): void;
    /** @deprecated Always empty. */
    getHistory(): { location: { pathname: string } };
};
export const ContextMenuApi: {
    /** In an element's onContextMenu: opens `<Menu.Menu>...</Menu.Menu>` where it was clicked. */
    openContextMenu(event: MouseEvent | any, render: (props?: any) => ReactNode): void;
    /** @deprecated Does nothing: Discord closes its menus itself. */
    closeContextMenu(): void;
};
/** copy() gives false, and tells the user, when the text could not be copied. */
export const Clipboard: { copy(text: string): boolean; readonly SUPPORTS_COPY: boolean };
export const ClipboardUtils: typeof Clipboard;
/** @deprecated Not here: `npm install moment` and import it from there, or use DateUtils or `<Timestamp>`. */
export const moment: undefined;

type ToastType = "message" | "success" | "failure" | (string & {});
export interface ToastData { message: ReactNode; type?: ToastType; id?: string; options?: any; }
export const Toasts: {
    readonly Type: Readonly<Record<"MESSAGE" | "SUCCESS" | "FAILURE" | "CUSTOM" | "CLIP" | "LINK" | "FORWARD" | "BOOKMARK" | "CLOCK", ToastType>>;
    readonly Position: Readonly<Record<"TOP" | "BOTTOM", ToastPosition>>;
    genId(): string;
    show(toast: ToastData): void;
    /** @deprecated Does nothing here. */
    pop(): void;
    create(message: ReactNode, type?: ToastType, options?: any): ToastData;
};
/** A short message at the bottom: `showToast("Saved", Toasts.Type.SUCCESS)`. */
export function showToast(message: ReactNode, type?: ToastType, options?: any): void;
export function showToast(toast: { text: string; variant?: string; [field: string]: any }): void;

// ---- small helpers --------------------------------------------------------------------------------
type MaybeUser = Partial<User> | null | undefined;
export const UserUtils: { /** Asks Discord for one that UserStore doesn't have. */ getUser(id: string): Promise<User> };
export const UsernameUtils: {
    /** The name Discord shows. */
    getName(user: MaybeUser): string;
    getGlobalName(user: MaybeUser): string | null;
    getUserTag(user: MaybeUser, options?: any): string;
};
export const SnowflakeUtils: {
    /** When an id was made, in ms. */
    extractTimestamp(id: string): number;
    fromTimestamp(ms: number): string;
    /** How long ago, in ms. */
    age(id: string): number;
};
export const AuthenticationStore: { getName(): string; getId(): string | undefined; getSessionId(): string | undefined };
export const MessageTypeSets: { /** Message types that can be answered. */ readonly REPLYABLE: ReadonlySet<number> };
/** @deprecated Cinder can't see a message being edited: always false. */
export const EditMessageStore: { getName(): string; isEditing(channelId?: string, messageId?: string): boolean; isEditingAny(channelId?: string): boolean; getEditingMessage(channelId?: string): null };
/** @deprecated Cinder can't see a reply being written: always undefined. */
export const PendingReplyStore: { addChangeListener(listener: () => void): void; removeChangeListener(listener: () => void): void; getPendingReply(channelId?: string): undefined };
/** @deprecated Always focused here. */
export const WindowStore: { getName(): string; isFocused(): boolean; isElementFullScreen(): boolean; addChangeListener(listener: () => void): void; removeChangeListener(listener: () => void): void };

// ---- menus ----------------------------------------------------------------------------------------
export interface MenuItemProps {
    /** At most 23 bytes; longer ones are cut. */
    id: string;
    label?: ReactNode;
    /** Phoenix's name of an icon: "Eye", "Trash", "Copy". */
    icon?: string | ((props: any) => ReactNode) | ReactElement;
    color?: "danger" | "brand" | (string & {});
    disabled?: boolean;
    action?(event?: any): void;
    /** Items in it are shown as "Parent: Child", Phoenix's menus have no submenus. */
    children?: ReactNode;
    /** Cinder only: what Phoenix does itself when the item is clicked. Not in the message menu. */
    phoenixAction?: { type: "openUserProfile"; userId: string; guildId?: string; channelId?: string };
    [prop: string]: any;
}
export const Menu: {
    Menu(props: { navId?: string; onClose?(): void; children?: ReactNode; [prop: string]: any }): ReactElement;
    MenuItem(props: MenuItemProps): ReactElement;
    MenuCheckboxItem(props: MenuItemProps & { checked: boolean }): ReactElement;
    MenuRadioItem(props: MenuItemProps & { checked: boolean; group?: string }): ReactElement;
    /** Holds a slider. It is listed as two items that lower and raise the value. */
    MenuControlItem(props: MenuItemProps & { control?(props: any, ref: any): ReactNode }): ReactElement;
    MenuSliderControl(props: { minValue: number; maxValue: number; value: number; onChange(value: number): void; renderValue?(value: number): string; [prop: string]: any }): ReactElement;
    MenuGroup(props: { label?: string; children?: ReactNode }): ReactElement;
    MenuSeparator(props?: {}): ReactElement;
};

// ---- components -----------------------------------------------------------------------------------
export interface TooltipChildProps { onMouseEnter(event?: any): void; onMouseLeave(event?: any): void; onClick(event?: any): void; onContextMenu(event?: any): void; [prop: string]: any; }
/** `<Tooltip text="Why">{props => <span {...props}>What</span>}</Tooltip>` */
export function Tooltip(props: { text: ReactNode; children(props: TooltipChildProps): ReactNode; position?: string; shouldShow?: boolean; forceOpen?: boolean; spacing?: number; color?: string; [prop: string]: any }): ReactNode;
export namespace Tooltip {
    const Colors: Readonly<Record<string, string>>;
    const Positions: Readonly<Record<string, string>>;
}
export function TooltipContainer(props: { text: ReactNode; children?: ReactNode; className?: string; element?: string; [prop: string]: any }): ReactNode;
/** variant: "text-md/normal", "heading-lg/bold". */
export interface TextProps extends HTMLAttributes { variant?: string; tag?: string; color?: string; }
export function Text(props: TextProps): ReactNode;
export function Heading(props: TextProps): ReactNode;
interface FormTextProps { children?: ReactNode; style?: CSSProperties; tag?: string; className?: string; }
export function FormTitle(props: FormTextProps): ReactNode;
export function FormText(props: FormTextProps): ReactNode;
export function FormSection(props: FormTextProps & { title?: ReactNode }): ReactNode;
export function FormDivider(props: { style?: CSSProperties; className?: string }): ReactNode;
export const Forms: {
    FormTitle: typeof FormTitle;
    FormText: typeof FormText;
    FormSection: typeof FormSection;
    FormDivider: typeof FormDivider;
    FormSwitch(props: { children?: ReactNode; note?: ReactNode; value: boolean; onChange(value: boolean): void; disabled?: boolean; hideBorder?: boolean }): ReactNode;
};
export interface TextInputProps extends Omit<InputHTMLAttributes, "onChange" | "value" | "defaultValue"> {
    value?: string;
    defaultValue?: string;
    onChange?(value: string, name?: string): void;
}
export function TextInput(props: TextInputProps): ReactNode;
export function TextArea(props: TextInputProps): ReactNode;
export function Checkbox(props: { value?: boolean; onChange?(event: MouseEvent, value: boolean): void; disabled?: boolean; children?: ReactNode; [prop: string]: any }): ReactNode;
interface SelectBaseOption { label: string; value: any; disabled?: boolean; }
interface SelectBase { options: readonly SelectBaseOption[]; placeholder?: string; closeOnSelect?: boolean; isDisabled?: boolean; maxVisibleItems?: number; [prop: string]: any; }
export function Select(props: SelectBase & { isSelected(value: any): boolean; select(value: any): void; serialize?(value: any): string }): ReactNode;
export function SearchableSelect(props: SelectBase & { value?: any; onChange(value: any): void; multi?: boolean }): ReactNode;
export function TabBar(props: { selectedItem: string | number; onItemSelect(id: any): void; children?: ReactNode; style?: CSSProperties; [prop: string]: any }): ReactNode;
export namespace TabBar {
    function Item(props: { id: string | number; disabled?: boolean; children?: ReactNode; [prop: string]: any }): ReactElement;
}
/** A date as a message shows it. compact: only the time. */
export function Timestamp(props: { timestamp: Date | number | string; compact?: boolean; style?: CSSProperties; [prop: string]: any }): ReactNode;
export interface ModalAction { text: string; variant?: string; onClick?(): void; disabled?: boolean; }
/** Discord's newer window: a title, buttons at the bottom. */
export function Modal(props: Partial<ModalProps> & { title: ReactNode; subtitle?: ReactNode; actions?: readonly ModalAction[]; actionBarInput?: ReactNode; notice?: { message: ReactNode; type?: string }; input?: ReactNode; size?: ModalSize; children?: ReactNode; [prop: string]: any }): ReactNode;

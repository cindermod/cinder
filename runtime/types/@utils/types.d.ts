import type { ChatBarButtonData } from "@api/ChatButtons";
import type { Command } from "@api/Commands";
import type { NavContextMenus } from "@api/ContextMenu";
import type { GatewayOpcodes } from "@api/Gateway";
import type { MemberListDecoratorProps } from "@api/MemberListDecorators";
import type { MessageAccessoryProps } from "@api/MessageAccessories";
import type { MessageDecorationProps } from "@api/MessageDecorations";
import type { MessageClickEvent, MessageObject, SendListenerResult, SendOptions } from "@api/MessageEvents";
import type { Channel, Message, VoiceState } from "@vencord/discord-types";
import type { KeyboardEvent, ReactNode, SVGProps } from "react";

type Awaitable<T> = T | PromiseLike<T>;
/** In the handlers a plugin lists by name, `this` is the plugin. */
type Handlers = ThisType<any>;

export interface PluginAuthor {
    name: string;
    /** The Discord id, as a number with an n at the end. 0n without one. */
    id: bigint | number | string;
}

/** An icon that a plugin draws itself, for a button or a menu item. */
export type IconProps = SVGProps & { size?: number };
export type IconComponent = (props: IconProps) => ReactNode;

// ---- what a plugin can do -------------------------------------------------------------------------
/** What a feature of the host is called: `node runtime/tools/check-plugin.mjs` and docs/writing-plugins.md list them. */
export type HostFeature = string;
/** What a plugin with `protects` keeps from being sent. A text of your own works on a desktop too. */
export type Protected = "file names" | "message text" | "typing" | "tracking" | "activities" | (string & {});

/** The request a handler is asked about. Its route has `:id` for every id. */
export interface HttpRequestInfo {
    method: string;
    /** With the query for a GET: `/gifs/search?q=cat`. */
    path: string;
    route: string;
}
export interface HttpInfo extends HttpRequestInfo {
    /** Of the answer; 0 in httpRequest. */
    status: number;
    /** Discord's own path, before an httpUrl handler changed it. */
    askedPath: string;
}

/** Gateway events in the shape of Discord's own dispatches (camelCase). Any other event can be named too. */
export interface FluxHandlers {
    MESSAGE_CREATE?(action: { type: string; channelId: string; guildId?: string; message: Message; optimistic: boolean; [field: string]: any }): unknown;
    MESSAGE_UPDATE?(action: { type: string; channelId?: string; guildId?: string; message: Partial<Message> & { id: string; channel_id: string }; [field: string]: any }): unknown;
    MESSAGE_DELETE?(action: { type: string; id: string; channelId: string; guildId?: string; [field: string]: any }): unknown;
    MESSAGE_DELETE_BULK?(action: { type: string; ids: string[]; channelId: string; guildId?: string; [field: string]: any }): unknown;
    CHANNEL_SELECT?(action: { type: string; channelId: string | null; guildId: string | null; [field: string]: any }): unknown;
    VOICE_STATE_UPDATES?(action: { type: string; voiceStates: (VoiceState & { oldChannelId?: string; [field: string]: any })[]; [field: string]: any }): unknown;
    [event: string]: ((action: any) => unknown) | undefined;
}

export interface Keybind {
    /** A letter or digit, F1 to F24, or ArrowUp, Enter, Escape, Tab, Backspace, Delete, Home, End, PageUp, Space, ... */
    key: string;
    ctrl?: boolean;
    /** Cmd on a Mac, Ctrl elsewhere. */
    primary?: boolean;
    shift?: boolean;
    alt?: boolean;
}

/** @deprecated The type of a native.ts, for a cast. Cinder doesn't run one: its functions are undefined. */
export type PluginNative<Exports> = { [K in keyof Exports]: Exports[K] extends (event: any, ...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never };

export type UserColorKind = "author" | "voice" | "mention" | "roleHeader" | "typing";

/** A right-click menu's own patches, by the menu's name. */
export type ContextMenus = NavContextMenus;

/** A sentence for the plugin's page, 140 characters at most. */
export interface PluginNote {
    text: string;
    /** In `privacy`: the hosts it is about, `["api.example.com"]`. */
    contacts?: readonly string[];
}

export interface PluginDef {
    /** The plugin's name, one word: settings are kept under it. */
    name: string;
    /** One sentence for the settings page. */
    description: string;
    authors: readonly PluginAuthor[];
    /** Cinder only: what the plugin sends where, and what it keeps. Empty: nothing to say. */
    privacy?: readonly PluginNote[];
    /** Cinder only: what in it weakens a protection. Empty: nothing to say. */
    security?: readonly PluginNote[];
    /** What it is about, as in Vencord. Nothing shows it yet. */
    tags?: readonly string[];
    settings?: DefinedSettings<any, any, any>;
    /** Runs when the plugin is turned on, and at every start of Discord while it is on. */
    start?(): unknown;
    /** Undo what start() did. Timers are cleared for you afterwards. */
    stop?(): unknown;
    flux?: FluxHandlers & Handlers;
    contextMenus?: ContextMenus & Handlers;
    commands?: readonly Command[];
    /** On without the user turning it on. For a plugin from the plugins folder it has no effect. */
    enabledByDefault?: boolean;
    required?: boolean;
    hidden?: boolean;

    renderMessageAccessory?(props: MessageAccessoryProps): ReactNode;
    /** Text or an icon after the time of a message. Asked while Phoenix draws: only look the answer up. */
    renderMessageDecoration?(props: MessageDecorationProps): ReactNode;
    /** Text or an icon after a name in the member list and in the list of private chats. */
    renderMemberListDecorator?(props: MemberListDecoratorProps): ReactNode;
    chatBarButton?: ChatBarButtonData;
    onBeforeMessageSend?(channelId: string, message: MessageObject, options: SendOptions): Awaitable<void | SendListenerResult>;
    onBeforeMessageEdit?(channelId: string, messageId: string, message: MessageObject): Awaitable<void | SendListenerResult>;
    /** Double-clicks, and clicks with Backspace held. */
    onMessageClick?(message: Message, channel: Channel, event: MessageClickEvent): void;

    // ---- Cinder only: what Vencord plugins patch webpack modules for ----
    /** Features of the host that the plugin can't do without: `["menu.message"]`. Without them it is shown as not available. Of a list in it, one is enough: `[["text.dmRow", "text.memberRow"]]`. */
    requires?: readonly (HostFeature | readonly HostFeature[])[];
    /** Sees a gateway event before Discord does. Return the event changed, null to drop it, or nothing. */
    gateway?: Record<string, (d: any) => unknown> & Handlers;
    /** Sees what Discord sends to the gateway, by opcode name or number. Return it changed, or nothing. */
    gatewaySend?: { [Op in keyof typeof GatewayOpcodes]?: (d: any) => unknown } & { [op: string]: ((d: any) => unknown) | undefined } & Handlers;
    /** The body of a request by its route, `"POST /channels/:id/messages"`. Return a new body, or nothing. No I/O in it. */
    httpRequest?: Record<string, (body: any, request: HttpInfo) => unknown> & Handlers;
    /** The answer to a request before Discord reads it. Return a new body, or nothing. No I/O in it. */
    httpResponse?: Record<string, (body: any, request: HttpInfo) => unknown> & Handlers;
    /** The answer to a request, only to look at: Discord doesn't wait for it. */
    httpWatch?: Record<string, (body: any, request: HttpInfo) => unknown> & Handlers;
    /** Return true to stop a request before it is sent. It never completes, so only for ones nobody waits for. */
    httpBlock?: Record<string, (request: HttpRequestInfo) => unknown> & Handlers;
    /** The address of a GET, `"/path?query"`. Return another one, or nothing. */
    httpUrl?: Record<string, (url: string, request: HttpRequestInfo) => string | null | undefined | void> & Handlers;
    /** With `protects`: whether a request's body has anything to protect. */
    httpGuards?: Record<string, (body: any, request: HttpInfo) => unknown> & Handlers;
    /** With `protects`: routes that may go out empty when the plugin can't do its work on them. */
    httpRefusable?: readonly string[];
    /** The plugin keeps this from being sent: it runs first, and while it can't work, what it checks is held back. */
    protects?: Protected | readonly Protected[];
    /** A link Discord is about to open. Return another one, false to not open it, or nothing. */
    onOpenLink?(url: string): string | false | null | undefined | void;
    keybinds?: readonly Keybind[];
    /** One of `keybinds` was pressed. Discord doesn't get the key. */
    onKeyDown?(event: KeyboardEvent): unknown;
    /** The keys only start a reply or an edit, so leave them to Discord where that can't be done. */
    keybindsNeedMessageClicks?: boolean;
    /** The colour of a name, `"#rrggbb"` or `0xRRGGBB`; null to be asked again. Asked while Phoenix draws. */
    userColor?(kind: UserColorKind, who: { guildId?: string; userId?: string; channelId?: string; name?: string; colored?: boolean }): string | number | null | undefined | void;
    /** The role headers that `userColor` would colour, so that only those are asked about. */
    roleHeaderNames?(): Iterable<string>;
    /** The name above a message. Return another one, or nothing. */
    messageAuthorName?(message: Message, name: string): string | null | undefined | void;
    /** The name in the line above a reply. Return another one, or nothing. */
    messageReplyName?(answered: Pick<Message, "id" | "channel_id" | "guild_id"> & { author: { id: string } }, name: string, reply: { id: string; timestamp: string }): string | null | undefined | void;
    /** The name of a channel in a server's list. Call `redrawChannelNames()` when the answer changes. */
    channelListName?(channel: Channel, name: string): ReactNode | void;
    /** A click on a channel in a server's list, before Discord opens it. Not on macOS yet. */
    onChannelClick?(channel: Channel, event: { detail: number; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; preventDefault(): void; [field: string]: any }): void;
    /** A sticker was picked: true puts it into the message box instead of sending it. Not on macOS yet. */
    stickerToDraft?(channelId: string): boolean | undefined | void;
    /** True keeps a typed message from being sent, and in the box. */
    refuseSend?(channelId: string, text: string): boolean | undefined | void;
    /** The line for several people typing. */
    typingSeveralText?(): string | null | undefined | void;
    typingSeveralNames?(text: string): readonly any[] | null | undefined | void;
    typingDecorate?(text: string): any;
    /** The ids of Discord's rows that its menus take away. */
    hidesMenuItems?: readonly string[];
    /** What Discord decides differently while the plugin is on, from a fixed list (js/cinder.js). */
    choices?: any;
}

/**
 * A plugin. Its default export is what definePlugin returns:
 *
 *     export default definePlugin({ name: "Mine", description: "...", authors: [{ name: "You", id: 0n }], start() {} });
 */
export default function definePlugin<P extends PluginDef>(plugin: P & PluginDef & Record<PropertyKey, any>): P;
export { definePlugin };
export type Plugin = PluginDef & { started?: boolean };

export const StartAt: Readonly<Record<"Init" | "DOMContentLoaded" | "WebpackReady", string>>;
export type StartAt = string;
export const ReporterTestable: Readonly<Record<"None" | "Start" | "Patches" | "FluxEvents", number>>;

// ---- settings -------------------------------------------------------------------------------------
export declare enum OptionType { STRING = 0, NUMBER = 1, BIGINT = 2, BOOLEAN = 3, SELECT = 4, SLIDER = 5, COMPONENT = 6, CUSTOM = 7 }

interface OptionCommon {
    /** The text beside it on the settings page. */
    description?: string;
    /** Not on the settings page. */
    hidden?: boolean | ((this: any) => boolean);
    disabled?: boolean | ((this: any) => boolean);
    /** @deprecated Vencord's. The page makes the name from the key. */
    displayName?: string;
    /** @deprecated Vencord's. Nothing asks for a restart here: say it in the description. */
    restartNeeded?: boolean;
    /** Why this setting of a ported plugin does nothing yet: it is shown greyed out with this sentence. */
    unavailable?: string;
    /** Cinder only: what counts when the saved value can't be this option's, where the default would show others something. */
    ifUnreadable?: any;
}
export interface OptionString extends OptionCommon { type: OptionType.STRING; default?: string; multiline?: boolean; onChange?(value: string): void; isValid?(value: string): boolean | string; }
export interface OptionNumber extends OptionCommon { type: OptionType.NUMBER; default?: number; onChange?(value: number): void; isValid?(value: number): boolean | string; }
export interface OptionBigInt extends OptionCommon { type: OptionType.BIGINT; default?: bigint; onChange?(value: bigint): void; isValid?(value: bigint): boolean | string; }
export interface OptionBoolean extends OptionCommon { type: OptionType.BOOLEAN; default?: boolean; onChange?(value: boolean): void; isValid?(value: boolean): boolean | string; }
export interface SelectOption { label: string; value: string | number | boolean; default?: boolean; }
export interface OptionSelect extends OptionCommon { type: OptionType.SELECT; options: readonly SelectOption[]; onChange?(value: any): void; isValid?(value: any): boolean | string; }
export interface OptionSlider extends OptionCommon { type: OptionType.SLIDER; markers: readonly number[]; default?: number; onChange?(value: number): void; isValid?(value: number): boolean | string; }
export interface OptionComponentProps { setValue(value: any): void; option: OptionComponent; }
export interface OptionComponent extends OptionCommon { type: OptionType.COMPONENT; component(props: OptionComponentProps): ReactNode; default?: any; onChange?(value: any): void; }
/** Kept, with nothing on the settings page. An object is saved when it is changed in place. */
export interface OptionCustom extends OptionCommon { type: OptionType.CUSTOM; default?: any; onChange?(value: any): void; }
export type PluginOption = OptionString | OptionNumber | OptionBigInt | OptionBoolean | OptionSelect | OptionSlider | OptionComponent | OptionCustom;
/** @deprecated Vencord's name of it. */
export type PluginSettingDef = PluginOption;
export type SettingsDefinition = Record<string, PluginOption>;
export type SettingsChecks<Def extends SettingsDefinition> = {
    [K in keyof Def]?: { hidden?(this: DefinedSettings<Def>): boolean; disabled?(this: DefinedSettings<Def>): boolean; isValid?(this: DefinedSettings<Def>, value: SettingValue<Def[K]>): boolean | string };
};

type Defaulted<Option, T> = Option extends { default: T } ? T : T | undefined;
/** The type of a setting's value. */
export type SettingValue<O> =
    O extends { type: OptionType.STRING } ? Defaulted<O, string>
    : O extends { type: OptionType.NUMBER } ? Defaulted<O, number>
    : O extends { type: OptionType.BIGINT } ? Defaulted<O, bigint>
    : O extends { type: OptionType.BOOLEAN } ? Defaulted<O, boolean>
    : O extends { type: OptionType.SELECT; options: readonly { value: infer V }[] } ? V
    : O extends { type: OptionType.SLIDER } ? number
    : O extends { type: OptionType.CUSTOM | OptionType.COMPONENT; default: infer D } ? D
    : any;
export type SettingsStore<Def> = { [K in keyof Def]: SettingValue<Def[K]> };

/** What definePluginSettings returns. */
export interface DefinedSettings<Def extends SettingsDefinition = SettingsDefinition, _Checks = {}, Private extends object = {}> {
    /** Read and write a setting: `settings.store.greeting = "Hello"`. It is saved at once. */
    store: SettingsStore<Def> & Private;
    /** A copy of all settings. */
    readonly plain: SettingsStore<Def> & Private;
    /** For an element: the settings, drawn again when one changes. */
    use(keys?: readonly PropertyKey[]): SettingsStore<Def> & Private;
    def: Def;
    checks?: _Checks;
    pluginName: string;
    /** Settings that aren't on the page, with a type of your own: `withPrivateSettings<{ seen: string[] }>()`. Name them too, and an import from Vencord knows them. */
    withPrivateSettings<T extends object>(names?: readonly string[]): DefinedSettings<Def, _Checks, T>;
}

export function defineDefault<T>(value: T): T;
/** The numbers from start to end, for a slider's markers. */
export function makeRange(start: number, end: number, step?: number): number[];

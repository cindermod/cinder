/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// The names follow Vencord's src/utils/types.ts, what stands behind them is what Cinder does (js/cinder.js definePlugin).
import type { ProfileBadge } from "@api/Badges";
import type { ChatBarButtonData } from "@api/ChatButtons";
import type { HeaderBarButtonData } from "@api/HeaderBar";
import type { MessagePopoverButtonData } from "@api/MessagePopover";
import type { VencordCommand } from "@api/Commands";
import type { ContextMenuPatches } from "@api/ContextMenu";
import type { MemberListDecoratorFactory } from "@api/MemberListDecorators";
import type { MessageAccessoryFactory } from "@api/MessageAccessories";
import type { MessageDecorationFactory } from "@api/MessageDecorations";
import type { MessageEditListener, MessageSendListener } from "@api/MessageEvents";
import type { Channel, FluxHandlers, Message } from "@vencord/discord-types";
import type { ComponentType, ReactNode } from "react";

type Awaitable<T> = T | Promise<T>;

/** An icon: a function that draws an `<svg>`. */
export type IconComponent = ComponentType<IconProps>;
export interface IconProps {
    height?: number | string;
    width?: number | string;
    className?: string;
    color?: string;
    size?: string | number;
    [name: string]: any;
}

/** Somebody who made a plugin. */
export interface PluginAuthor {
    /** The name as people should see it. */
    name: string;
    /**
     * The Discord ID, so that the name leads to the profile. It needs an `n` at the end, or quotes around it: a number of that
     * length loses its last digits.
     * @example authors: [{ name: "Alice", id: 100000000000000001n }]
     */
    id?: bigint | string;
}

/** One sentence about what a plugin does with people's data, for `privacy` and `security`. */
export interface PluginNotice {
    /** 10 to 140 characters. */
    text: string;
    /** The servers that the plugin talks to, for example ["api.example.com"]. */
    contacts?: string[];
}

/** The groups in the list of plugins. */
export type PluginTag = "Accessibility" | "Activity" | "Appearance" | "Chat" | "Commands" | "Customisation" | "Developers" | "Emotes" | "Friends"
    | "Fun" | "Media" | "Notifications" | "Organisation" | "Privacy" | "Reactions" | "Roles" | "Servers" | "Shortcuts" | "Utility" | "Voice";

/** Parts of Cinder that a system or a version of Discord can lack. A plugin that names one in `requires` can't be switched on without it. */
export type HostFeature = "core" | "settings.backup" | "wait" | "settings.open" | "settings.pages" | "settings.component" | "fetch" | "gateway.events"
    | "gateway.rewrite" | "gateway.send" | "gateway.inject" | "rest" | "http.request" | "http.response" | "http.block" | "http.url"
    | "message.send" | "message.cancel" | "clipboard" | "links" | "navigate" | "links.hook" | "toast" | "notice" | "notify" | "menu.message"
    | "menu.user" | "menu.channel" | "menu.guild" | "menu.role" | "menu.expression" | "menu.element" | "profile.open" | "modal" | "commands" | "composer.text"
    | "composer.refuse" | "composer.stickerToDraft" | "slot.chatbar" | "slot.channelToolbar" | "slot.message" | "slot.messagePopover" | "slot.serverList" | "slot.memberList" | "slot.account" | "slot.settingsFooter"
    | "message.click" | "channel.click" | "text.messageHeader" | "text.authorName" | "text.replyName" | "text.memberRow" | "text.dmRow"
    | "text.channelRow" | "text.typing" | "color.user" | "color.voice" | "message.authorColor" | "color.memberRow" | "redraw" | "spoilers.reveal" | "image.inline"
    | "image.paint" | "image.decode" | "files.pick" | "speech" | "theme" | "assets" | "loading.quotes" | "keys" | "voice.elapsed" | "choices"
    | "native.lists" | "updater";

type NeededFeature = HostFeature | `hook.${string}` | (string & {});

/** A key that `onKeyDown` of a plugin wants. */
export interface Keybind {
    /** The key, for example "k", "Enter" or "ArrowUp". */
    key: string;
    ctrl?: boolean;
    shift?: boolean;
    alt?: boolean;
    /** Command on macOS, the Windows key on Windows. */
    meta?: boolean;
    /** The main key of the system: Command on macOS, Ctrl elsewhere. */
    primary?: boolean;
}

/** What a request handler gets to know about the request. */
export interface HttpRequestInfo {
    /** "GET", "POST" and so on. */
    method: string;
    /** The address after /api/v9, with what stands behind the "?". */
    path: string;
    /** The route that your plugin named, for example "/channels/:id/messages". */
    route: string;
    /** Local to a single invite acceptance or discovery join and its reply, when supported by the host. */
    joinId?: string;
    [name: string]: any;
}
/** "GET /users/:id/profile": the kind of request and its route. */
export type HttpRoute = `${"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} /${string}`;

/** A click on a message, as `onMessageClick` gets it. */
export interface MessageClickEvent extends MouseEvent {
    /** 1 for a click, 2 for a double click. */
    readonly detail: number;
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
    /** Keys that a click doesn't know in a browser. */
    readonly cinderKeys: { readonly backspace: boolean };
}
/** A click on a channel, as `onChannelClick` gets it. */
export interface ChannelClickEvent {
    /** 1 for a click, 2 for a double click. */
    readonly detail: number;
    readonly button: number;
    preventDefault(): void;
    stopPropagation(): void;
}

/** Where a name is drawn, for `userColor`. */
export interface UserColorContext {
    guildId?: string;
    userId: string;
    name?: string;
    /** Whether Discord gives the name a colour itself. */
    colored?: boolean;
    channelId?: string;
}

/** Everything that a plugin can have. Only `name`, `description` and `authors` have to be there. */
export interface PluginDef {
    /** The name of your plugin. No other plugin may have it. */
    name: string;
    /** Your plugin's version, such as `"1.2.0"`. A plugin with the name of one of Cinder's takes its place only with a higher one. Cinder's have 1.0.0 where they don't say. */
    version?: string;
    /** One sentence about what your plugin does. It stands in the list of plugins. */
    description: string;
    /** Who made the plugin. */
    authors: PluginAuthor[];
    /**
     * What your plugin does with people's data, above all: which servers it talks to. At most 5 sentences.
     * @example privacy: [{ text: "Sends the text you want to translate to example.com.", contacts: ["example.com"] }]
     */
    privacy?: (PluginNotice | string)[];
    /** What people should know before they trust your plugin, for example that it runs a program. At most 5 sentences. */
    security?: (PluginNotice | string)[];
    /** The groups in the list of plugins, for example ["Chat", "Fun"]. */
    tags?: readonly (PluginTag | (string & {}))[];
    /** Other words that people could search your plugin with. */
    searchTerms?: readonly string[];
    /** Names of plugins that yours needs. Cinder's own @api modules are always there and don't have to be named. */
    dependencies?: readonly string[];
    /**
     * Parts of Cinder without which your plugin makes no sense. Where one is missing, the plugin can't be switched on and says why.
     * Of a list inside the list, one is enough. "hook.MyPlugin" is your plugin's own native.cpp.
     * @example requires: ["menu.message", ["text.memberRow", "text.dmRow"]]
     */
    requires?: readonly (NeededFeature | readonly NeededFeature[])[];
    /** The settings of your plugin, made with `definePluginSettings`. */
    settings?: DefinedSettings<any>;

    /** Runs when your plugin is switched on, and when Discord starts with it on. */
    start?(): void;
    /** Runs when your plugin is switched off. Put away here what `start` has set up; timers end by themselves. */
    stop?(): void;

    /**
     * What Discord tells its own parts: "a message came", "somebody types". One function for each event.
     * @example
     * flux: {
     *     MESSAGE_CREATE({ message }) { console.log(message.content); },
     * }
     */
    flux?: FluxHandlers;

    /**
     * Your entries in Discord's menus, by the name of the menu.
     * @example
     * contextMenus: {
     *     "message": (children, { message }) => {
     *         children.push(<Menu.MenuItem id="my-item" label="Read it" action={() => showToast(message.content)} />);
     *     },
     * }
     */
    contextMenus?: ContextMenuPatches;

    /**
     * Your slash commands. `inputType: ApplicationCommandInputType.BUILT_IN_TEXT` sends what `execute` gives back.
     * @example
     * commands: [{
     *     name: "shrug-more", description: "Shrugs more", inputType: ApplicationCommandInputType.BUILT_IN_TEXT,
     *     execute: () => ({ content: "¯\\_(ツ)_/¯ ¯\\_(ツ)_/¯" }),
     * }]
     */
    commands?: VencordCommand[];

    /**
     * Runs before a message is sent. Change `message.content` to change it, give back `{ cancel: true }` to stop it.
     * @example
     * onBeforeMessageSend(channelId, message) {
     *     message.content = message.content.replaceAll("o/", "👋");
     * }
     */
    onBeforeMessageSend?: MessageSendListener;
    /** Runs before an edited message is saved. Change `message.content`, or give back `{ cancel: true }` to stop it. */
    onBeforeMessageEdit?: MessageEditListener;
    /** Runs when somebody clicks a message. `event.preventDefault()` keeps Discord from doing what it does with the click. */
    onMessageClick?(message: Message, channel: Channel, event: MessageClickEvent): void;

    /**
     * A button next to the message box.
     * @example chatBarButton: { icon: MyIcon, render: () => <ChatBarButton tooltip="Press me" onClick={press}><MyIcon /></ChatBarButton> }
     */
    chatBarButton?: ChatBarButtonData;
    /**
     * A button at the top of a channel, before Discord's own.
     * @example headerBarButton: { icon: MyIcon, render: () => <ChannelToolbarButton tooltip="Press me" icon={MyIcon} onClick={press} /> }
     */
    headerBarButton?: HeaderBarButtonData;
    /**
     * A button in the bar that comes up over a message under the mouse.
     * @example messagePopoverButton: { icon: MyIcon, render: message => ({ label: "Press me", icon: MyIcon, onClick: () => press(message) }) }
     */
    messagePopoverButton?: MessagePopoverButtonData;
    /** Draws something below every message. Give back `null` to draw nothing. */
    renderMessageAccessory?: MessageAccessoryFactory;
    /** Draws something small after the time of a message. */
    renderMessageDecoration?: MessageDecorationFactory;
    /** Draws something small after a name in the member list and in the list of private chats. */
    renderMemberListDecorator?: MemberListDecoratorFactory;

    // ---- only in Cinder: Vencord does these with patches in Discord's code

    /** Only in Cinder. Another name for the author of a message, or nothing to leave it. */
    messageAuthorName?(message: Message, name: string): string | null | undefined | void;
    /** Only in Cinder. The name above a reply, of the message that it answers. */
    messageReplyName?(answered: { id: string; channel_id: string; guild_id?: string; author: { id: string; [name: string]: any } }, name: string, reply: { id: string; timestamp?: any }): string | null | undefined | void;
    /**
     * Only in Cinder, on Windows. The name of a user in the member list (`where.guildId`) and in the list of private chats
     * (`where.channelId`, not for groups), or nothing to leave it.
     */
    listUserName?(user: { id: string; [name: string]: any }, name: string, where: { guildId?: string; channelId?: string }): string | null | undefined | void;
    /** Only in Cinder, on Windows. The name of a channel in a server's list: a text or elements. */
    channelListName?(channel: Channel, name: string): ReactNode | void;
    /**
     * Only in Cinder. The colour of a name where Discord doesn't use the colour of the role: "#rrggbb" or a number. `null`
     * takes the colour away, nothing leaves it.
     */
    userColor?(where: "author" | "memberList" | "voice" | "mention" | "roleHeader" | "typing", about: UserColorContext): string | number | null | undefined | void;
    /** Only in Cinder. The names of the roles above the groups of the member list whose colour `userColor` wants to change. */
    roleHeaderNames?(): string[];
    /** Only in Cinder. The text while more people type than Discord names. */
    typingSeveralText?(...args: any[]): string | null | undefined | void;
    /** Only in Cinder. The names in the text of `typingSeveralText`, with their colours. */
    typingSeveralNames?(text: string): { name: string; color?: any }[] | null | undefined | void;
    /** Only in Cinder. Changes the text that says who types. */
    typingDecorate?(text: string): string | null | undefined | void;

    /** Only in Cinder. Runs before a link opens. Give back another address, `false` to stop it, or nothing to leave it. */
    onOpenLink?(url: string): string | false | null | undefined | void;
    /** Only in Cinder, on Windows. Runs when somebody clicks a channel. `event.preventDefault()` keeps it from opening. */
    onChannelClick?(channel: Channel, event: ChannelClickEvent): void;
    /** Only in Cinder, on Windows. Give back `true` to put a picked sticker into the message box instead of sending it. */
    stickerToDraft?(channelId: string): boolean | null | undefined | void;
    /** Only in Cinder. Give back `true` to keep a message from being sent. The text stays in the message box. */
    refuseSend?(channelId: string, text: string): boolean | null | undefined | void;
    /** Only in Cinder. The ids of entries that your plugin takes out of Discord's menus. The ones to report, block or ignore stay. */
    hidesMenuItems?: readonly string[];

    /**
     * Only in Cinder, on Windows. The keys that `onKeyDown` gets.
     * @example keybinds: [{ key: "k", primary: true }]
     */
    keybinds?: readonly Keybind[];
    /** Only in Cinder, on Windows. Runs when one of `keybinds` is pressed. */
    onKeyDown?(event: KeyboardEvent): void;
    /** Only in Cinder. `keybinds` are only taken while your plugin also gets clicks on messages. */
    keybindsNeedMessageClicks?: boolean;

    /**
     * Only in Cinder. Changes what Discord's server says before Discord reads it. Give back the changed event, `null` to drop
     * it, or nothing to leave it.
     * @example gateway: { TYPING_START: () => null }
     */
    gateway?: { [event: string]: (data: any) => any };
    /** Only in Cinder. Changes what Discord tells its server, by the name or number of the opcode. Give back the changed data. */
    gatewaySend?: { [opcode: string | number]: (data: any) => any };
    /** Only in Cinder. Changes what a request to Discord's API sends. Give back the new body, or nothing to leave it. */
    httpRequest?: { [route: HttpRoute]: (body: any, request: HttpRequestInfo) => any };
    /** Only in Cinder. Changes the answer to a request to Discord's API. Give back the new answer, or nothing to leave it. */
    httpResponse?: { [route: HttpRoute]: (body: any, request: HttpRequestInfo & { status: number }) => any };
    /** Only in Cinder. Give back `true` to keep a request to Discord's API from being sent. */
    httpBlock?: { [route: HttpRoute]: (request: HttpRequestInfo) => boolean | null | undefined | void };
    /** Only in Cinder, on Windows, for GET. Changes the address of a request to Discord's API. */
    httpUrl?: { [route: HttpRoute]: (url: string, request: HttpRequestInfo) => string | null | undefined | void };
    /** Only in Cinder. Whether a request may go out as it is, asked after everything else. */
    httpGuards?: { [route: HttpRoute]: (body: any, request: HttpRequestInfo) => boolean };
    /** Only in Cinder. Requests that Cinder would rather stop than send without your plugin's change. */
    httpRefusable?: readonly (HttpRoute | (string & {}))[];
    /** Only in Cinder. What your plugin keeps private. If the plugin fails, Cinder holds that back instead of sending it unchanged. */
    protects?: ProtectedPart | readonly ProtectedPart[];
    /** Only in Cinder. What Discord should decide differently while your plugin is on: a value, or a function that gives it. */
    choices?: { [choice: string]: unknown | (() => unknown) };

    /** `true`: on until somebody switches it off. Only for parts of Cinder itself. */
    enabledByDefault?: boolean;
    /** `true`: can't be switched off. Only for parts of Cinder itself. */
    required?: boolean;
    /** `true`: not in the list of plugins. Only for parts of Cinder itself. */
    hidden?: boolean;

    // ---- in Vencord, but not in Cinder. They are allowed, so that one file can be a plugin for both.

    /** Cinder doesn't read this: every plugin can be switched on and off while Discord runs. */
    requiresRestart?: boolean;
    /** @deprecated Not in Cinder: there is no web code of Discord to patch. Use the hooks in this list instead. */
    patches?: any[];
    /** @deprecated Not in Cinder: Discord has no style sheets. Give your elements a `style`. */
    managedStyle?: string;
    /** @deprecated Not in Cinder: it calls `start` when everything is ready. */
    startAt?: StartAt;
    /** @deprecated Not in Cinder. */
    reporterTestable?: ReporterTestable;
    /** @deprecated Not in Cinder: there is no toolbox. */
    toolboxActions?: Record<string, () => void> | (() => ReactNode);
    /** @deprecated Not in Cinder. Use `addProfileBadge` from `@api/Badges` in `start` instead. */
    userProfileBadge?: ProfileBadge;
    /** @deprecated Not in Cinder. Use a setting with `type: OptionType.COMPONENT` instead. */
    settingsAboutComponent?: ComponentType<any>;
}

/** What Cinder holds back when a plugin fails that promises to keep it private. Other words are shown to people as they are. */
export type ProtectedPart = "file names" | "message text" | "typing" | "tracking" | "activities" | (string & {});

/** A plugin as `Vencord.Plugins` and `plugins` of `@api/PluginManager` have it. */
export interface Plugin extends PluginDef {
    /** Whether it runs now. */
    started: boolean;
    [name: string]: any;
}

/**
 * Makes a plugin. The file of a plugin gives it to Cinder with `export default`.
 *
 * You can add functions and values of your own and use them with `this`.
 * @example
 * import definePlugin from "@utils/types";
 *
 * export default definePlugin({
 *     name: "MyPlugin",
 *     description: "Says hello.",
 *     authors: [{ name: "Alice" }],
 *     start() { console.log("Hello!"); },
 * });
 */
export default function definePlugin<P extends PluginDef>(plugin: P & Record<PropertyKey, any>): P;
export { definePlugin };

// ---- settings ---------------------------------------------------------------------------------------

/** The kinds of settings. */
export declare enum OptionType {
    /** A field for text. */
    STRING = 0,
    /** A field for a number. */
    NUMBER = 1,
    /** A field for a very large whole number, such as an ID. */
    BIGINT = 2,
    /** A switch. */
    BOOLEAN = 3,
    /** A list to choose from. */
    SELECT = 4,
    /** A slider. */
    SLIDER = 5,
    /** Elements of your own on the settings page. */
    COMPONENT = 6,
    /** A value of any shape, without a place on the settings page. */
    CUSTOM = 7,
}

interface SettingCommon<Value> {
    /** What the setting does. It stands on the settings page. */
    description?: string;
    /** `true`, or a function that says so: the setting isn't shown. In it, `this.store` has the values. */
    hidden?: boolean | ((this: DefinedSettings<any>) => boolean);
    /** A function that says whether the setting is grey. In it, `this.store` has the values. */
    disabled?(this: DefinedSettings<any>): boolean;
    /** Only in Cinder. Why the setting does nothing here: it is shown grey with this sentence. */
    unavailable?: string;
    /** Runs when somebody changes the setting. */
    onChange?(value: Value): void;
    /** Cinder only asks this for values that come over from Vencord. `true` is good, `false` or a text isn't. */
    isValid?(value: Value): boolean | string;
    /** Only in Cinder. What your plugin does if the saved settings can't be read. */
    ifUnreadable?: any;
    /** Cinder doesn't read this: settings count at once. */
    restartNeeded?: boolean;
    /** Cinder doesn't read this: the name of the setting is made from its key. */
    displayName?: string;
    /** Cinder doesn't read this. */
    placeholder?: string;
    /** Cinder doesn't read this. */
    componentProps?: Record<string, any>;
}

export interface PluginSettingStringDef extends SettingCommon<string> {
    type: OptionType.STRING;
    default?: string;
    /** `true`: a field with several lines. */
    multiline?: boolean;
}
export interface PluginSettingNumberDef extends SettingCommon<number> {
    type: OptionType.NUMBER;
    default?: number;
}
export interface PluginSettingBigIntDef extends SettingCommon<bigint> {
    type: OptionType.BIGINT;
    default?: bigint;
}
export interface PluginSettingBooleanDef extends SettingCommon<boolean> {
    type: OptionType.BOOLEAN;
    default?: boolean;
}
/** One line of a list to choose from. */
export interface PluginSettingSelectOption<Value extends string | number | boolean = string | number | boolean> {
    /** What people read. */
    label: string;
    /** What your plugin gets. */
    value: Value;
    /** `true`: this one is chosen at first. Without it nothing is, and your plugin gets `undefined`. */
    default?: boolean;
}
export interface PluginSettingSelectDef<Value extends string | number | boolean = string | number | boolean> extends SettingCommon<any> {
    type: OptionType.SELECT;
    options: readonly PluginSettingSelectOption<Value>[];
}
export interface PluginSettingSliderDef extends SettingCommon<number> {
    type: OptionType.SLIDER;
    /** The places on the slider, for example `makeRange(0, 100, 10)`. */
    markers: number[];
    /** The first marker if you leave it out. */
    default?: number;
    /** Cinder doesn't read this. */
    stickToMarkers?: boolean;
}
/** What a component on the settings page gets. */
export interface IPluginOptionComponentProps {
    /** Saves a value for this setting. */
    setValue(value: any): void;
    /** Does nothing in Cinder. */
    setError(isError: boolean): void;
    option: PluginSettingComponentDef;
    /** All values of your plugin. */
    pluginSettings: any;
    id: string;
    plugin: Plugin;
}
export interface PluginSettingComponentDef extends SettingCommon<any> {
    type: OptionType.COMPONENT;
    component: (props: IPluginOptionComponentProps) => ReactNode;
    default?: any;
}
export interface PluginSettingCustomDef extends SettingCommon<any> {
    type: OptionType.CUSTOM;
    default?: any;
}

/** One setting. Its `type` says what else it can have. */
export type PluginSettingDef<Value extends string | number | boolean = string | number | boolean> = PluginSettingStringDef | PluginSettingNumberDef | PluginSettingBigIntDef | PluginSettingBooleanDef
    | PluginSettingSelectDef<Value> | PluginSettingSliderDef | PluginSettingComponentDef | PluginSettingCustomDef;
/** All settings of a plugin, by their keys. */
export type SettingsDefinition<Value extends string | number | boolean = string | number | boolean> = Record<string, PluginSettingDef<Value>>;
/** The second argument of `definePluginSettings`: functions that need the values of other settings. */
export type SettingsChecks<Def extends SettingsDefinition> = {
    [Key in keyof Def]?: {
        hidden?(this: DefinedSettings<Def>): boolean;
        disabled?(this: DefinedSettings<Def>): boolean;
        isValid?(this: DefinedSettings<Def>, value: PluginSettingValue<Def[Key]>): boolean | string;
    };
};

type KeysOf<Union> = Union extends unknown ? keyof Union : never;
type OrNothing<Def, Value> = Def extends { default: infer D } ? (undefined extends D ? Value | undefined : Value) : Value | undefined;
type SelectValue<Option> = Option extends { value: infer V } ? V : never;

/** The type of a setting's value, as `settings.store` gives it. */
export type PluginSettingValue<Def extends PluginSettingDef> =
    Def extends PluginSettingStringDef ? OrNothing<Def, string>
    : Def extends PluginSettingNumberDef ? OrNothing<Def, number>
    : Def extends PluginSettingBigIntDef ? OrNothing<Def, bigint>
    : Def extends PluginSettingBooleanDef ? OrNothing<Def, boolean>
    : Def extends PluginSettingSliderDef ? number
    : Def extends PluginSettingSelectDef ? SelectValue<Def["options"][number]> | ("default" extends KeysOf<Def["options"][number]> ? never : undefined)
    : Def extends { default: infer Value } ? Value
    : any;

/** The values of all settings. A change here is saved at once. */
export type SettingsStore<Def extends SettingsDefinition> = { [Key in keyof Def]: PluginSettingValue<Def[Key]> };

/** What `definePluginSettings` gives. */
export interface DefinedSettings<Def extends SettingsDefinition = SettingsDefinition, PrivateSettings extends object = {}> {
    /** The values. Read them where you need them, and change them to save a new value. */
    store: SettingsStore<Def> & PrivateSettings;
    /** The same values, as a plain copy: a change in it isn't saved. */
    readonly plain: SettingsStore<Def> & PrivateSettings;
    /** The values inside a component: it is drawn again when one changes. */
    use(keys?: (keyof Def | keyof PrivateSettings)[]): SettingsStore<Def> & PrivateSettings;
    /** The settings as you wrote them. */
    readonly def: Def;
    readonly checks: SettingsChecks<Def>;
    /** The name of the plugin that these settings belong to. */
    pluginName: string;
    /**
     * The same settings, with the types of values that are saved as well but not shown.
     * @example const settings = definePluginSettings({}).withPrivateSettings<{ lastUsed?: number }>();
     */
    withPrivateSettings<T extends object>(keys?: readonly string[]): DefinedSettings<Def, T>;
}

/** Gives a default value its type, for `OptionType.CUSTOM` and `COMPONENT`. */
export function defineDefault<T>(value: T): T;

/**
 * Numbers with the same distance, for the `markers` of a slider.
 * @example makeRange(0, 1, 0.25) // [0, 0.25, 0.5, 0.75, 1]
 */
export function makeRange(start: number, end: number, step?: number): number[];

/** When Vencord starts a plugin. Cinder starts it when everything is ready. */
export declare enum StartAt {
    Init = "Init",
    DOMContentLoaded = "DOMContentLoaded",
    WebpackReady = "WebpackReady",
}

/** What Vencord's own test looks at. Cinder doesn't read it. */
export declare enum ReporterTestable {
    None = 2,
    Start = 4,
    Patches = 8,
    FluxEvents = 16,
}

/** The functions of a plugin's `native.ts`, as Vencord's plugins write it: `PluginNative<typeof import("./native")>`. */
export type PluginNative<Module extends Record<string, (event: any, ...args: any[]) => unknown>> = {
    [Name in keyof Module]: Module[Name] extends (event: any, ...args: infer Args) => infer Result ? (...args: Args) => Result extends Promise<any> ? Result : Promise<Result> : never;
};

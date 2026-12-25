// Discord's events with what comes with them, as runtime/js/cinder.js hands them over (fluxAction). An event that
// isn't listed arrives too: its fields are Discord's own, in camelCase.
import type {
    Activity, Channel, ClientStatus, Guild, Message, MessageJSON, OnlineStatus, ReactionEmoji, Relationship, UserJSON, VoiceState,
} from "./index";

/** The events by name. `FluxEvents["MESSAGE_CREATE"]` is what the event's function gets. */
export interface FluxEvents {
    /** Discord is connected and everything is loaded. Comes again after a new connection. */
    CONNECTION_OPEN: {};
    /** The account is signed out. */
    LOGOUT: {};
    /** Another channel is opened. */
    CHANNEL_SELECT: { channelId: string | null; guildId: string | null; };

    /** A new message, also your own. */
    MESSAGE_CREATE: { channelId: string; guildId?: string; message: MessageJSON; optimistic: boolean; isPushNotification: boolean; };
    /** A message changed. Only `id` and `channel_id` are sure to be there. */
    MESSAGE_UPDATE: { guildId?: string; message: Partial<MessageJSON> & Pick<MessageJSON, "id" | "channel_id">; };
    /** A message is deleted. */
    MESSAGE_DELETE: { id: string; channelId: string; guildId?: string; };
    /** Many messages are deleted at once. */
    MESSAGE_DELETE_BULK: { ids: string[]; channelId: string; guildId?: string; };
    MESSAGE_REACTION_ADD: ReactionEvent;
    MESSAGE_REACTION_REMOVE: ReactionEvent;
    /** All reactions of a message are gone. */
    MESSAGE_REACTION_REMOVE_ALL: { channelId: string; messageId: string; guildId?: string; };
    /** One emoji is gone from a message, with everybody's reaction. */
    MESSAGE_REACTION_REMOVE_EMOJI: { channelId: string; messageId: string; guildId?: string; emoji: ReactionEmoji; };
    /** Somebody writes. */
    TYPING_START: { channelId: string; guildId?: string; userId: string; };

    /** People went online or offline, or do something else. */
    PRESENCE_UPDATE: { updates: { user: Partial<UserJSON> & { id: string; }; guildId?: string; status: OnlineStatus; activities: Activity[]; clientStatus?: ClientStatus; }[]; };
    /** People joined or left voice, or muted themselves. */
    VOICE_STATE_UPDATES: { voiceStates: VoiceStateUpdate[]; };

    /** A new friend, request or blocked person. */
    RELATIONSHIP_ADD: { relationship: Relationship; };
    RELATIONSHIP_UPDATE: { relationship: Partial<Relationship> & { id: string; }; };
    RELATIONSHIP_REMOVE: { relationship: Partial<Relationship> & Pick<Relationship, "id" | "type">; };

    /** You left the server, or Discord can't reach it (`unavailable`). */
    GUILD_DELETE: { guild: { id: string; unavailable?: boolean; }; };
    /** A channel is deleted. */
    CHANNEL_DELETE: { channel: Partial<Channel> & { id: string; }; };
}

export interface ReactionEvent {
    channelId: string;
    messageId: string;
    guildId?: string;
    userId: string;
    emoji: ReactionEmoji;
    optimistic: boolean;
    /** A super reaction. */
    burst: boolean;
    reactionType: number;
    colors?: string[];
    messageAuthorId?: string;
}

/** One person's change in voice. `channelId` is missing when they left, `oldChannelId` when they weren't in voice. */
export type VoiceStateUpdate = Pick<VoiceState, "userId" | "mute" | "deaf" | "selfMute" | "selfDeaf" | "selfVideo" | "suppress"> & {
    sessionId: string;
    channelId?: string;
    oldChannelId?: string;
    guildId?: string;
    selfStream?: boolean;
    requestToSpeakTimestamp?: string | null;
};

/** The name of an event that has its own type. */
export type FluxEventName = keyof FluxEvents;
/** What an event's function gets. */
export type FluxEvent<Name extends string = string> =
    Name extends FluxEventName ? FluxEvents[Name] & { type: Name; } : { type: string; [field: string]: any; };
/** The functions of `flux: { … }` in a plugin. */
export type FluxHandlers = { [Name in FluxEventName]?: (event: FluxEvent<Name>) => void | Promise<void>; } & { [event: string]: ((event: any) => any) | undefined; };

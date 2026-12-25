// What Discord's objects look like in Cinder. For now only the fields that are certain; everything else is `any`.
import type { MessageType } from "./enums";
export * from "./enums";

/** A person or a bot. */
export interface User {
    id: string;
    username: string;
    /** The name that people have chosen to show. */
    globalName?: string | null;
    /** `true` for a bot. */
    bot?: boolean;
    [name: string]: any;
}

/** A channel, a thread, a private chat or a group. */
export interface Channel {
    id: string;
    /** Not there in a private chat. */
    guild_id?: string;
    name?: string;
    [name: string]: any;
}

/** A server. */
export interface Guild {
    id: string;
    name: string;
    [name: string]: any;
}

/** A message. */
export interface Message {
    id: string;
    channel_id: string;
    /** The text, as it was written. */
    content: string;
    author: User;
    type: MessageType;
    [name: string]: any;
}

/** A place where Cinder keeps what Discord knows, for example `UserStore`. */
export interface FluxStore {
    /** Runs a function whenever something in the store changes. */
    addChangeListener(listener: () => void): void;
    removeChangeListener(listener: () => void): void;
    [name: string]: any;
}

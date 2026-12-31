/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType } from "@vencord/discord-types/enums";
import type { Channel, Guild, Message } from "@vencord/discord-types";

export { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType };

/** Something that can be typed after a command. */
export interface CommandOption {
    name: string;
    description: string;
    type: ApplicationCommandOptionType;
    /** `true`: the command doesn't run without it. */
    required?: boolean;
    /** The values to choose from. */
    choices?: { name: string; value: string | number; label?: string; displayName?: string }[];
    /** The parts of a `SUB_COMMAND`. */
    options?: CommandOption[];
    minValue?: number;
    maxValue?: number;
    channelTypes?: number[];
}
/** What was typed. `findOption` finds one by its name. */
export interface Argument {
    name: string;
    type: ApplicationCommandOptionType;
    /** A text for most types, a number for INTEGER and NUMBER, `true` or `false` for BOOLEAN. */
    value: any;
    focused?: boolean;
    /** What was typed for a `SUB_COMMAND`. */
    options: Argument[];
}
/** Where a command was typed. */
export interface CommandContext {
    channel: Channel;
    /** Not there in a private chat. */
    guild?: Guild;
    /** Supplied during execution. Check after awaiting a reply, before acting on it. */
    isCurrent?(): boolean;
}
/** What `execute` gives back to be sent. */
export interface CommandReturnValue {
    content: string;
    cancel?: boolean;
}

/** A slash command. */
export interface VencordCommand {
    /** Small letters, numbers, "-" and "_", without the "/". */
    name: string;
    description: string;
    /** `BUILT_IN` if you leave it out: nothing is sent. */
    inputType?: ApplicationCommandInputType;
    type?: ApplicationCommandType;
    options?: CommandOption[];
    /** Runs when somebody sends the command. */
    execute(args: Argument[], context: CommandContext): void | undefined | CommandReturnValue | Promise<void | undefined | CommandReturnValue>;
    /** Whether the command is there. */
    predicate?(context: CommandContext): boolean;
    /** Set by Cinder: the plugin that has the command. */
    plugin?: string;
    [name: string]: any;
}
export type Command = VencordCommand;

/** An option "message" that can be left out. */
export const OptionalMessageOption: CommandOption;
/** An option "message" that has to be there. */
export const RequiredMessageOption: CommandOption;

/** An ID that looks like one of Discord's. */
export function generateId(): string;
/** Adds a command. A plugin whose commands never change uses `commands` instead. A name that is taken throws. */
export function registerCommand(command: VencordCommand, plugin: string): VencordCommand;
/** Takes a command away again. `false` if there was none with this name. */
export function unregisterCommand(name: string): boolean;

/**
 * Shows a message that only the person at this computer sees. Nothing is sent.
 * @example sendBotMessage(channel.id, { content: "Done!" });
 */
export function sendBotMessage(channelId: string, message: Partial<Message> | Record<string, any>): Message;

/**
 * The value of an option, or what you name for the case that it wasn't typed.
 * @example const text = findOption(args, "message", "");
 */
export function findOption<T>(args: Argument[], name: string): T | undefined;
export function findOption(args: Argument[], name: string, fallback: string): string;
export function findOption(args: Argument[], name: string, fallback: number): number;
export function findOption(args: Argument[], name: string, fallback: boolean): boolean;
export function findOption<T>(args: Argument[], name: string, fallback: T): T;
/** Used by Cinder itself: reads what stands behind a command. */
export function parseArgs(command: VencordCommand, text: string): any;

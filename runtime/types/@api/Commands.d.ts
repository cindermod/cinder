import type { Channel, Guild, Message } from "@vencord/discord-types";
import { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType } from "@vencord/discord-types/enums";

export { ApplicationCommandInputType, ApplicationCommandOptionType, ApplicationCommandType };

export interface CommandChoice { name: string; value: string | number; label?: string; displayName?: string; }
export interface CommandOption {
    name: string;
    description: string;
    type: ApplicationCommandOptionType;
    required?: boolean;
    choices?: readonly CommandChoice[];
    /** Of a SUB_COMMAND. */
    options?: readonly CommandOption[];
    displayName?: string;
    displayDescription?: string;
}
/** An option as the user gave it. Read it with findOption. */
export interface CommandArgument { name: string; type: ApplicationCommandOptionType; value: any; options?: CommandArgument[]; }
/** @deprecated Vencord's name of it. */
export type Argument = CommandArgument;
export interface CommandContext { channel: Channel; guild?: Guild | null; }
export interface CommandReturnValue { content: string; }

/** Runs when somebody sends `/name ...`. */
export interface Command {
    name: string;
    description: string;
    /** BUILT_IN_TEXT sends the `{ content }` that execute returns. */
    inputType?: ApplicationCommandInputType;
    type?: ApplicationCommandType;
    options?: readonly CommandOption[];
    execute(args: CommandArgument[], context: CommandContext): void | CommandReturnValue | null | undefined | Promise<void | CommandReturnValue | null | undefined>;
}

export function registerCommand(command: Command, plugin: string): void;
export function unregisterCommand(name: string): boolean;
/** The value of an option, or the fallback. */
export function findOption<T>(args: readonly CommandArgument[], name: string): T | undefined;
export function findOption<T>(args: readonly CommandArgument[], name: string, fallbackValue: T): T;
/** A message in the channel that only you see. */
export function sendBotMessage(channelId: string, message: Partial<Omit<Message, "author">> & { author?: any }): Message;
/** The options of a command from what was typed after its name. */
export function parseArgs(command: Command, rest: string): CommandArgument[];
export function generateId(): string;
/** One text, "message", that may be left out: the rest of the line. */
export const OptionalMessageOption: CommandOption;
export const RequiredMessageOption: CommandOption;

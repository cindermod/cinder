import type { ReactNode } from "react";

/** A time as Discord shows `<t:…>`. `style` is one of t, T, d, D, f, F and R. */
export function formatTimestamp(seconds: number, style?: string, now?: number): string;
/** A message's text without its marks, and with names in place of ids. */
export function inlineText(text: string, state?: Record<string, any>): string;
/** Whether Discord marks the file as a spoiler, by flag or name. */
export function isSpoilerAttachment(file: { flags?: number; filename?: string; } | null | undefined): boolean;
/** Replace each closed spoiler once, leaving code and escaped markers alone. */
export function hideSpoilers(text: string, replacement?: string | (() => string)): string;
/** Test whether a link appears only inside a closed spoiler in this message. */
export function spoilerLinkTest(text: string): (url?: string) => boolean;
/** The first `max` letters. Never cuts a spoiler in the middle. */
export function cutText(text: string, max: number): string;
/** Turns a message's text into something to draw. `inline` leaves out lists, quotes and blocks. */
export function parse(content: string, inline?: boolean, state?: Record<string, any>): ReactNode[];
/** For Cinder's tests. */
export function cacheStats(): { items: number; chars: number; };
type Parse = (content: string, inline?: boolean, state?: Record<string, any>) => ReactNode;
type ParseToAST = (content: string, inline?: boolean, state?: Record<string, any>) => any[];
type Rules = Record<string, any>;
/**
 * Turns Discord's way of writing (`**bold**`, `<@id>`) into something to draw.
 * @example
 * <div>{Parser.parse(message.content)}</div>
 */
export const Parser: {
    parse: typeof parse;
    inlineText: typeof inlineText;
    parseTopic: Parse; parseEmbedTitle: Parse; parseEmbedTitleWithoutLinks: Parse; parseInlineReply: Parse; parseVoiceChannelStatus: Parse;
    parseForumPostMostRecentMessage: Parse; parseGuildVerificationFormRule: Parse; parseGuildEventDescription: Parse;
    parseAutoModerationSystemMessage: Parse; parseForumPostGuidelines: Parse;
    parseToAST: ParseToAST; parseTopicToAST: ParseToAST; parseEmbedTitleToAST: ParseToAST; parseEmbedTitleWithoutLinksToAST: ParseToAST;
    parseInlineReplyToAST: ParseToAST; parseAutoModerationSystemMessageToAST: ParseToAST;
    /** Rules of your own aren't used on Cinder. */
    defaultRules: Rules; guildEventRules: Rules; notifCenterV2MessagePreviewRules: Rules; lockscreenWidgetMessageRules: Rules;
    createReactRules(...args: unknown[]): Rules;
    defaultReactRuleOptions: {};
    combineAndInjectMentionRule(table: Rules | null | undefined, mention: any): Rules;
    reactParserFor(rules: Rules): typeof parse;
    astParserFor(rules: Rules): ParseToAST;
};

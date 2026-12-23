import type { ReactNode } from "react";

/** channelId: the names of members, roles and channels are looked up in its server. */
export interface ParseState { channelId?: string; [field: string]: any; }
type Parse = (content: string, inline?: boolean, state?: ParseState) => ReactNode[];
type ParseToAst = (content: string, inline?: boolean, state?: ParseState) => any[];
/** A message's text as elements. inline: one run of text without blocks. */
export function parse(content: string, inline?: boolean, state?: ParseState): ReactNode[];
/** The text without its markers, with names for mentions. */
export function inlineText(text: string, state?: ParseState): string;
/** The first characters, never in the middle of a spoiler. */
export function cutText(text: string, max: number): string;
/** A Discord timestamp, `<t:seconds:style>`, as text. */
export function formatTimestamp(seconds: number, style?: string, now?: number): string;
/** @internal */
export function cacheStats(): { items: number; chars: number };
export const Parser: Record<
    "parse" | "parseTopic" | "parseEmbedTitle" | "parseEmbedTitleWithoutLinks" | "parseInlineReply" | "parseVoiceChannelStatus"
    | "parseForumPostMostRecentMessage" | "parseGuildVerificationFormRule" | "parseGuildEventDescription"
    | "parseAutoModerationSystemMessage" | "parseForumPostGuidelines", Parse
> & Record<
    "parseToAST" | "parseTopicToAST" | "parseEmbedTitleToAST" | "parseEmbedTitleWithoutLinksToAST" | "parseInlineReplyToAST"
    | "parseAutoModerationSystemMessageToAST", ParseToAst
> & Record<"defaultRules" | "guildEventRules" | "notifCenterV2MessagePreviewRules" | "lockscreenWidgetMessageRules" | "defaultReactRuleOptions", any> & {
    /** Tables of rules are taken, and parse stays as it is. */
    createReactRules(options?: any): any;
    combineAndInjectMentionRule(rules: any, mention?: any): any;
    reactParserFor(rules?: any): Parse;
    astParserFor(rules?: any): ParseToAst;
    inlineText: typeof inlineText;
};

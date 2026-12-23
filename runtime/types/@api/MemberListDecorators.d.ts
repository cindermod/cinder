import type { Channel, User } from "@vencord/discord-types";
import type { ReactNode } from "react";

/** A row of a server's member list, or of the list of private chats. */
export interface MemberListDecoratorProps {
    type: "guild" | "dm";
    user: User;
    /** In a server's list. */
    guildId?: string;
    /** In the list of private chats. */
    channel?: Channel;
    isOwner: boolean;
}
export type MemberListDecoratorFactory = (props: MemberListDecoratorProps) => ReactNode;
export type OnlyIn = "guilds" | "dms";
/** Text or an icon after the name. `renderMemberListDecorator` in definePlugin does it for you. */
export function addMemberListDecorator(id: string, render: MemberListDecoratorFactory, onlyIn?: OnlyIn): void;
export function removeMemberListDecorator(id: string): void;
export const decoratorsFactories: Map<string, { render: MemberListDecoratorFactory; onlyIn?: OnlyIn }>;

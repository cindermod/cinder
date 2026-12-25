/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, User } from "@vencord/discord-types";
import type { ReactNode } from "react";

/** Whose row it is: in the member list of a server ("guild") or in the list of private chats ("dm"). */
export type DecoratorProps =
    | { type: "guild"; user: User; guildId: string; isOwner: boolean; channel?: undefined }
    | { type: "dm"; user: User; channel: Channel; isOwner: false; guildId?: undefined };
/** Draws something small after a name. Text, small icons and pictures work. Give back `null` for nothing. */
export type MemberListDecoratorFactory = (props: DecoratorProps) => ReactNode;

/** The functions that there are, by their ids. */
export const decoratorsFactories: Map<string, { render: MemberListDecoratorFactory; onlyIn?: "guilds" | "dms" }>;
/**
 * Draws something small after the names in the member list and in the list of private chats.
 * @param onlyIn "guilds" for the member list only, "dms" for the private chats only
 */
export function addMemberListDecorator(id: string, render: MemberListDecoratorFactory, onlyIn?: "guilds" | "dms"): void;
/** Ends it. */
export function removeMemberListDecorator(id: string): void;

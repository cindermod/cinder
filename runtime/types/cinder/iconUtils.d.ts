import type { AvatarDecorationData } from "@vencord/discord-types";

/** Makes the addresses of Discord's pictures. It sends no request. `canAnimate` gives the moving picture, if there is one. */
export const IconUtils: {
    /**
     * Somebody's picture, or the one that Discord gives to people without one.
     * @example
     * IconUtils.getUserAvatarURL(user, true, 256)
     */
    getUserAvatarURL(user: { id: string; avatar?: string | null; discriminator?: string; }, canAnimate?: boolean, size?: number): string;
    getDefaultAvatarURL(id: string, discriminator?: string): string;
    /** The picture that somebody has on one server. */
    getGuildMemberAvatarURLSimple(from: { guildId: string; userId: string; avatar: string; canAnimate?: boolean; size?: number; }): string;
    /** `null` without a decoration, or when it has ended. */
    getAvatarDecorationURL(from: { avatarDecoration: Partial<AvatarDecorationData> | null | undefined; size?: number; canAnimate?: boolean; }): string | null;
    getGuildIconURL(from: { id: string; icon?: string | null; size?: number; canAnimate?: boolean; }): string | undefined;
    getGuildBannerURL(guild: { id: string; banner?: string | null; }, canAnimate?: boolean): string | null;
    getUserBannerURL(from: { id: string; banner?: string | null; canAnimate?: boolean; size?: number; }): string | undefined;
    getGuildMemberBannerURL(from: { guildId: string; id: string; banner?: string | null; canAnimate?: boolean; size?: number; }): string | undefined;
    /** The picture of a group. Without one it is Discord's own: an address that begins with `/assets/`. */
    getChannelIconURL(channel: { id: string; icon?: string | null; }): string;
    /** Does this picture move? */
    isAnimatedIconHash(hash: string | null | undefined): boolean;
};

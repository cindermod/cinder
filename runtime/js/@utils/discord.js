// Vencord: src/utils/discord.tsx, the parts that make sense on Phoenix.
import { Clipboard, showToast } from "@webpack/common";
import { ChannelStore, GuildStore, SelectedChannelStore, SelectedGuildStore } from "cinder/stores";

export const Theme = { Dark: 1, Light: 2 };
export const getTheme = () => Theme.Dark;
export const getCurrentChannel = () => ChannelStore.getChannel(SelectedChannelStore.getChannelId());
export const getCurrentGuild = () => GuildStore.getGuild(SelectedGuildStore.getGuildId());
export const getUniqueUsername = user => user.discriminator === "0" || !user.discriminator ? user.username : `${user.username}#${user.discriminator}`;
export const getGuildAcronym = guild => guild.name.replace(/'s /g, " ").replace(/\w+/g, w => w[0]).replace(/\s/g, "");
export const hasGuildFeature = (guild, feature) => !!guild?.features?.includes?.(feature) || !!guild?.features?.has?.(feature);
export const getIntlMessage = key => key;
export async function copyWithToast(text, toastMessage = "Copied to clipboard!") {
    Clipboard.copy(text);
    showToast(toastMessage);
}
// Links open in the browser (Cinder only opens http(s) links).
export const openPrivateChannel = userId => open(`https://discord.com/users/${userId}`);
export const openUserProfile = async id => open(`https://discord.com/users/${id}`);
export const openInviteModal = async code => open(`https://discord.gg/${code}`);
export const insertTextIntoChatInputBox = text => { Clipboard.copy(text); showToast("Copied to clipboard (paste it into the message box)"); };
export const fetchUserProfile = async () => undefined;
export const confirmAction = async ({ onConfirm }) => onConfirm?.();
export const openImageModal = item => item?.url && open(item.url);
export function sendMessage() { console.warn("[utils/discord] sendMessage is not available on Cinder yet"); }

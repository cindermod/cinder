// Discord's objects, the stores and the events.
import definePlugin from "@utils/types";
import type { Channel, FluxEvent, GuildMember, Message, User } from "@vencord/discord-types";
import { ChannelType, MessageFlags } from "@vencord/discord-types/enums";
import {
    ChannelStore, GuildMemberStore, GuildRoleStore, GuildStore, MessageStore, PermissionStore, PermissionsBits, PresenceStore, RelationshipStore,
    SelectedChannelStore, SpotifyStore, UserStore, VoiceStateStore,
} from "cinder/stores";
import { type Same, is } from "./same";

const user = UserStore.getUser("1"), channel = ChannelStore.getChannel("1"), message = MessageStore.getMessage("1", "2");
is<Same<typeof user, User | undefined>>(true);
is<Same<typeof channel, Channel | undefined>>(true);
is<Same<typeof message, Message | undefined>>(true);
if (user && channel && message) {
    is<Same<typeof user.globalName, string | null>>(true);
    is<Same<typeof message.author, User>>(true);
    is<Same<typeof message.mentions, string[]>>(true);
    void [channel.type === ChannelType.DM && channel.getRecipientId(), (message.flags ?? 0) & MessageFlags.EPHEMERAL, user.getAvatarURL(null, 64)];
    is<Same<ReturnType<typeof channel.isDM>, boolean>>(true);
    // @ts-expect-error a time comes as text
    message.timestamp.getTime();
    // @ts-expect-error a DM has no name
    channel.name.trim();
    // @ts-expect-error there is no such field
    void user.nickname;
    // @ts-expect-error Vencord has it, Cinder doesn't: always undefined
    void channel.lastMessageId.length;
    // @ts-expect-error a list, not a Set
    void GuildStore.getGuild("1")?.features?.has("COMMUNITY");
}
// @ts-expect-error it can be that nobody is signed in yet
void UserStore.getCurrentUser().id;
const member = GuildMemberStore.getMember("1", "2");
is<Same<typeof member, GuildMember | undefined>>(true);
is<Same<ReturnType<typeof GuildMemberStore.getNick>, string | null>>(true);
void GuildRoleStore.getSortedRoles("1").map(role => [role.name, role.colorString, BigInt(role.permissions) & PermissionsBits.BAN_MEMBERS]);
if (channel) is<Same<ReturnType<typeof PermissionStore.can>, boolean>>(true);
void PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
// @ts-expect-error no such permission
void PermissionsBits.SEND_MESSAGE;
// @ts-expect-error a permission is one of PermissionsBits, not its name
PermissionStore.can("SEND_MESSAGES", channel);
void [PresenceStore.getClientStatus("1").mobile === "online", RelationshipStore.getFriendIDs().length, SelectedChannelStore.getVoiceChannelId()?.length];
void Object.values(VoiceStateStore.getVoiceStatesForChannel("1")).filter(state => state.selfStream).map(state => state.connectedAt);
void SpotifyStore.getTrack()?.artists[0].name;
UserStore.addChangeListener(() => { });

definePlugin({
    name: "A", description: "b", authors: [],
    flux: {
        MESSAGE_CREATE({ message, channelId, optimistic }) {
            is<Same<typeof channelId, string>>(true);
            is<Same<typeof optimistic, boolean>>(true);
            is<Same<typeof message.content, string>>(true);
            void message.author.username;
            // @ts-expect-error an event brings the message as Discord sends it: global_name
            void message.author.globalName;
        },
        MESSAGE_UPDATE({ message }) {
            is<Same<typeof message.id, string>>(true);
            is<Same<typeof message.content, string | undefined>>(true);
        },
        VOICE_STATE_UPDATES({ voiceStates }) { for (const { userId, channelId, oldChannelId } of voiceStates) void [userId, channelId !== oldChannelId]; },
        async RELATIONSHIP_ADD({ relationship }) { void relationship.type; },
        SOMETHING_ELSE(event) { void event.anything; },
    },
});
is<Same<FluxEvent<"MESSAGE_DELETE">["id"], string>>(true);
// @ts-expect-error a message that is deleted comes without its text
definePlugin({ name: "A", description: "b", authors: [], flux: { MESSAGE_DELETE(event) { void event.message; } } });

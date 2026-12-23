// Cinder only: what the gateway sends and gets, before Discord handles it. The fields `gateway` and
// `gatewaySend` of definePlugin do this for a plugin.

/** Gets the raw payload (snake_case). Return it changed, null to drop the event, or nothing. */
export type GatewayInterceptor = (d: any) => unknown;
/** Returns what takes the interceptor out again. */
export function addGatewayInterceptor(type: string, interceptor: GatewayInterceptor): () => void;
export function removeGatewayInterceptor(type: string, interceptor: GatewayInterceptor): void;
/** Commands from Discord to the gateway, by opcode name or number. A command can be changed, not dropped. */
export function addGatewaySendInterceptor(op: number | string, interceptor: (d: any) => unknown): () => void;
/** @internal Cinder's stores: sees an event without changing it. */
export function watchGatewayDispatch(type: string, watcher: (d: any) => void): () => void;
export const GatewayOpcodes: {
    readonly HEARTBEAT: 1;
    readonly IDENTIFY: 2;
    readonly PRESENCE_UPDATE: 3;
    readonly VOICE_STATE_UPDATE: 4;
    readonly VOICE_SERVER_PING: 5;
    readonly RESUME: 6;
    readonly REQUEST_GUILD_MEMBERS: 8;
    readonly CALL_CONNECT: 13;
    readonly GUILD_SUBSCRIPTIONS: 14;
    readonly LOBBY_CONNECT: 15;
    readonly LOBBY_DISCONNECT: 16;
    readonly LOBBY_VOICE_STATES_UPDATE: 17;
    readonly STREAM_CREATE: 18;
    readonly STREAM_DELETE: 19;
    readonly STREAM_WATCH: 20;
    readonly STREAM_PING: 21;
    readonly STREAM_SET_PAUSED: 22;
    readonly REQUEST_GUILD_APPLICATION_COMMANDS: 24;
    readonly EMBEDDED_ACTIVITY_LAUNCH: 25;
    readonly EMBEDDED_ACTIVITY_CLOSE: 26;
    readonly EMBEDDED_ACTIVITY_UPDATE: 27;
    readonly REQUEST_FORUM_UNREADS: 28;
    readonly REMOTE_COMMAND: 29;
    readonly GET_DELETED_ENTITY_IDS_NOT_MATCHING_HASH: 30;
    readonly REQUEST_SOUNDBOARD_SOUNDS: 31;
    readonly SPEED_TEST_CREATE: 32;
    readonly SPEED_TEST_DELETE: 33;
    readonly REQUEST_LAST_MESSAGES: 34;
    readonly SEARCH_RECENT_MEMBERS: 35;
    readonly REQUEST_CHANNEL_STATUSES: 36;
    readonly GUILD_SUBSCRIPTIONS_BULK: 37;
    readonly GUILD_CHANNELS_RESYNC: 38;
    readonly REQUEST_CHANNEL_MEMBER_COUNT: 39;
    readonly QOS_HEARTBEAT: 40;
    readonly UPDATE_TIME_SPENT_SESSION_ID: 41;
};

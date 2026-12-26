/** Changes an event of Discord's server. Give back the new data, `null` to drop the event, or nothing to leave it. */
export type GatewayInterceptor = (data: any) => any;

/**
 * Changes what Discord's server says before Discord reads it. A plugin that always does it uses `gateway` instead.
 * @param type the event, for example "MESSAGE_CREATE"
 * @returns a function that ends it
 */
export function addGatewayInterceptor(type: string, change: GatewayInterceptor): () => void;
/** Ends it. It has to be the same function. */
export function removeGatewayInterceptor(type: string, change: GatewayInterceptor): void;
/**
 * Only looks at an event of Discord's server, with the names that the server uses.
 * @returns a function that ends it
 */
export function watchGatewayDispatch(type: string, look: (data: any) => void): () => void;

/** What Discord can tell its server, by name and number. */
export const GatewayOpcodes: Readonly<{
    HEARTBEAT: 1;
    IDENTIFY: 2;
    PRESENCE_UPDATE: 3;
    VOICE_STATE_UPDATE: 4;
    VOICE_SERVER_PING: 5;
    RESUME: 6;
    REQUEST_GUILD_MEMBERS: 8;
    CALL_CONNECT: 13;
    GUILD_SUBSCRIPTIONS: 14;
    LOBBY_CONNECT: 15;
    LOBBY_DISCONNECT: 16;
    LOBBY_VOICE_STATES_UPDATE: 17;
    STREAM_CREATE: 18;
    STREAM_DELETE: 19;
    STREAM_WATCH: 20;
    STREAM_PING: 21;
    STREAM_SET_PAUSED: 22;
    REQUEST_GUILD_APPLICATION_COMMANDS: 24;
    EMBEDDED_ACTIVITY_LAUNCH: 25;
    EMBEDDED_ACTIVITY_CLOSE: 26;
    EMBEDDED_ACTIVITY_UPDATE: 27;
    REQUEST_FORUM_UNREADS: 28;
    REMOTE_COMMAND: 29;
    GET_DELETED_ENTITY_IDS_NOT_MATCHING_HASH: 30;
    REQUEST_SOUNDBOARD_SOUNDS: 31;
    SPEED_TEST_CREATE: 32;
    SPEED_TEST_DELETE: 33;
    REQUEST_LAST_MESSAGES: 34;
    SEARCH_RECENT_MEMBERS: 35;
    REQUEST_CHANNEL_STATUSES: 36;
    GUILD_SUBSCRIPTIONS_BULK: 37;
    GUILD_CHANNELS_RESYNC: 38;
    REQUEST_CHANNEL_MEMBER_COUNT: 39;
    QOS_HEARTBEAT: 40;
    UPDATE_TIME_SPENT_SESSION_ID: 41;
}>;

/**
 * Changes what Discord tells its server, for example your status.
 * @param opcode the name or the number
 * @returns a function that ends it
 */
export function addGatewaySendInterceptor(opcode: keyof typeof GatewayOpcodes | number, change: GatewayInterceptor): () => void;

/**
 * Sends your status again, after what your `gatewaySend.PRESENCE_UPDATE` adds or hides has changed, for example a new song.
 * It goes through every plugin once more. Several calls make one update.
 * @returns false where Cinder can't send it itself, as on Windows and macOS: then the change shows when Discord next sends your status
 */
export function refreshPresence(): boolean;
/** Whether `refreshPresence` works here. */
export function canRefreshPresence(): boolean;

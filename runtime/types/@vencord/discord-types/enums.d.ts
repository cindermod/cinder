// From @vencord/discord-types (Vencord's packages/discord-types, https://github.com/Vendicated/Vencord),
// licensed under the GNU LGPL v3 or later; see THIRD_PARTY_NOTICES.md.
// SPDX-License-Identifier: LGPL-3.0-or-later
// Made by tools/enum_types.mjs from js/@vencord/discord-types/enums.js. Do not edit.
export declare enum ActivityFlags {
    INSTANCE = 1,
    JOIN = 2,
    SPECTATE = 4,
    JOIN_REQUEST = 8,
    SYNC = 16,
    PLAY = 32,
    PARTY_PRIVACY_FRIENDS = 64,
    PARTY_PRIVACY_VOICE_CHANNEL = 128,
    EMBEDDED = 256,
    CONTEXTLESS = 512,
    SUPPORTS_GATEWAY_ACTIVITY_ACTION_JOIN = 1024,
}
export declare enum ActivityGameMode {
    PLAY = 0,
    SPECTATE = 1,
}
export declare enum ActivityLabelType {
    NONE = 0,
    NEW = 1,
    UPDATED = 2,
}
export declare enum ActivityLayout {
    FOCUSED = 0,
    PIP = 1,
    GRID = 2,
}
export declare enum ActivityStatusDisplayType {
    NAME = 0,
    STATE = 1,
    DETAILS = 2,
}
export declare enum ActivityType {
    PLAYING = 0,
    STREAMING = 1,
    LISTENING = 2,
    WATCHING = 3,
    CUSTOM_STATUS = 4,
    COMPETING = 5,
    HANG_STATUS = 6,
}
export declare enum ApplicationCommandHandlerType {
    APP_HANDLER = 1,
    DISCORD_LAUNCH_ACTIVITY = 2,
}
export declare enum ApplicationCommandInputType {
    BUILT_IN = 0,
    BUILT_IN_TEXT = 1,
    BUILT_IN_INTEGRATION = 2,
    BOT = 3,
    PLACEHOLDER = 4,
}
export declare enum ApplicationCommandOptionType {
    SUB_COMMAND = 1,
    SUB_COMMAND_GROUP = 2,
    STRING = 3,
    INTEGER = 4,
    BOOLEAN = 5,
    USER = 6,
    CHANNEL = 7,
    ROLE = 8,
    MENTIONABLE = 9,
    NUMBER = 10,
    ATTACHMENT = 11,
}
export declare enum ApplicationCommandPermissionType {
    ROLE = 1,
    USER = 2,
    CHANNEL = 3,
}
export declare enum ApplicationCommandSectionType {
    BUILT_IN = 0,
    APPLICATION = 1,
}
export declare enum ApplicationCommandType {
    CHAT_INPUT = 1,
    USER = 2,
    MESSAGE = 3,
    PRIMARY_ENTRY_POINT = 4,
}
export declare enum ApplicationFlags {
    EMBEDDED_RELEASED = 2,
    EMBEDDED_IAP = 8,
    APPLICATION_AUTO_MODERATION_RULE_CREATE_BADGE = 64,
    GAME_PROFILE_DISABLED = 128,
    CONTEXTLESS_ACTIVITY = 512,
    SOCIAL_LAYER_INTEGRATION_LIMITED = 1024,
    CLOUD_GAMING_DEMO = 2048,
    GATEWAY_PRESENCE = 4096,
    GATEWAY_PRESENCE_LIMITED = 8192,
    GATEWAY_GUILD_MEMBERS = 16384,
    GATEWAY_GUILD_MEMBERS_LIMITED = 32768,
    EMBEDDED = 131072,
    GATEWAY_MESSAGE_CONTENT = 262144,
    GATEWAY_MESSAGE_CONTENT_LIMITED = 524288,
    EMBEDDED_FIRST_PARTY = 1048576,
    APPLICATION_COMMAND_BADGE = 8388608,
    SOCIAL_LAYER_INTEGRATION = 134217728,
    PROMOTED = 536870912,
    PARTNER = 1073741824,
}
export declare enum ApplicationIntegrationType {
    GUILD_INSTALL = 0,
    USER_INSTALL = 1,
}
export declare enum ApplicationType {
    DEPRECATED_GAME = 1,
    TICKETED_EVENTS = 3,
    GUILD_ROLE_SUBSCRIPTIONS = 4,
    GAME = 5,
    NON_GAME_DETECTABLE = 6,
}
export declare enum ButtonStyle {
    PRIMARY = 1,
    SECONDARY = 2,
    SUCCESS = 3,
    DESTRUCTIVE = 4,
    LINK = 5,
    PREMIUM = 6,
}
export declare enum CarouselItemType {
    IMG = 1,
    YOUTUBE_VIDEO = 2,
    VIDEO = 3,
}
export declare enum ChannelFlags {
    GUILD_FEED_REMOVED = 1,
    PINNED = 2,
    ACTIVE_CHANNELS_REMOVED = 4,
    REQUIRE_TAG = 16,
    IS_SPAM = 32,
    IS_GUILD_RESOURCE_CHANNEL = 128,
    CLYDE_AI = 256,
    IS_SCHEDULED_FOR_DELETION = 512,
    IS_MEDIA_CHANNEL = 1024,
    SUMMARIES_DISABLED = 2048,
    IS_ROLE_SUBSCRIPTION_TEMPLATE_PREVIEW_CHANNEL = 8192,
    IS_BROADCASTING = 16384,
    HIDE_MEDIA_DOWNLOAD_OPTIONS = 32768,
    IS_JOIN_REQUEST_INTERVIEW_CHANNEL = 65536,
    OBFUSCATED = 131072,
    IS_MODERATOR_REPORT_CHANNEL = 524288,
    IS_SPOILER_CHANNEL = 2097152,
}
export declare enum ChannelOverrideFlags {
    UNREADS_ONLY_MENTIONS = 512,
    UNREADS_ALL_MESSAGES = 1024,
    FAVORITED = 2048,
    OPT_IN_ENABLED = 4096,
    NEW_FORUM_THREADS_OFF = 8192,
    NEW_FORUM_THREADS_ON = 16384,
}
export declare enum ChannelType {
    GUILD_TEXT = 0,
    DM = 1,
    GUILD_VOICE = 2,
    GROUP_DM = 3,
    GUILD_CATEGORY = 4,
    GUILD_ANNOUNCEMENT = 5,
    GUILD_STORE = 6,
    ANNOUNCEMENT_THREAD = 10,
    PUBLIC_THREAD = 11,
    PRIVATE_THREAD = 12,
    GUILD_STAGE_VOICE = 13,
    GUILD_DIRECTORY = 14,
    GUILD_FORUM = 15,
    GUILD_MEDIA = 16,
    LOBBY = 17,
    DM_SDK = 18,
    UNKNOWN = 10000,
}
export declare enum CloudUploadPlatform {
    REACT_NATIVE = 0,
    WEB = 1,
}
export declare enum ComponentType {
    UNKNOWN = -1,
    ACTION_ROW = 1,
    BUTTON = 2,
    STRING_SELECT = 3,
    TEXT_INPUT = 4,
    USER_SELECT = 5,
    ROLE_SELECT = 6,
    MENTIONABLE_SELECT = 7,
    CHANNEL_SELECT = 8,
    SECTION = 9,
    TEXT_DISPLAY = 10,
    THUMBNAIL = 11,
    MEDIA_GALLERY = 12,
    FILE = 13,
    SEPARATOR = 14,
    CONTENT_INVENTORY_ENTRY = 16,
    CONTAINER = 17,
    LABEL = 18,
    FILE_UPLOAD = 19,
    CHECKPOINT_CARD = 20,
}
export declare enum ConnectionStatsFlags {
    TRANSPORT = 1,
    OUTBOUND = 2,
    INBOUND = 4,
    ALL = 7,
}
export declare enum DraftType {
    ChannelMessage = 0,
    ThreadSettings = 1,
    FirstThreadMessage = 2,
    ApplicationLauncherCommand = 3,
    Poll = 4,
    SlashCommand = 5,
    ForwardContextMessage = 6,
    InteractionModal = 7,
    ScheduledMessage = 8,
}
export declare enum EmojiIntention {
    REACTION = 0,
    STATUS = 1,
    COMMUNITY_CONTENT = 2,
    CHAT = 3,
    GUILD_STICKER_RELATED_EMOJI = 4,
    GUILD_ROLE_BENEFIT_EMOJI = 5,
    SOUNDBOARD = 6,
    VOICE_CHANNEL_TOPIC = 7,
    GIFT = 8,
    AUTO_SUGGESTION = 9,
    POLLS = 10,
    PROFILE = 11,
    MESSAGE_CONFETTI = 12,
    GUILD_PROFILE = 13,
    CHANNEL_NAME = 14,
    DEFAULT_REACT_EMOJI = 15,
}
export declare enum ForumLayout {
    DEFAULT = 0,
    LIST = 1,
    GRID = 2,
}
export declare enum GiftIntentType {
    FRIEND_ANNIVERSARY = 0,
}
export declare enum GoLiveQualityMode {
    AUTO = 1,
    FULL = 2,
}
export declare enum GuildDefaultMessageNotifications {
    ALL_MESSAGES = 0,
    ONLY_MENTIONS = 1,
}
export declare enum GuildExplicitContentFilter {
    DISABLED = 0,
    MEMBERS_WITHOUT_ROLES = 1,
    ALL_MEMBERS = 2,
}
export declare enum GuildMFALevel {
    NONE = 0,
    ELEVATED = 1,
}
export declare enum GuildMemberFlags {
    DID_REJOIN = 1,
    COMPLETED_ONBOARDING = 2,
    BYPASSES_VERIFICATION = 4,
    STARTED_ONBOARDING = 8,
    IS_GUEST = 16,
    STARTED_HOME_ACTIONS = 32,
    COMPLETED_HOME_ACTIONS = 64,
    AUTOMOD_QUARANTINED_USERNAME_OR_GUILD_NICKNAME = 128,
    AUTOMOD_QUARANTINED_BIO = 256,
    DM_SETTINGS_UPSELL_ACKNOWLEDGED = 512,
    AUTOMOD_QUARANTINED_SERVER_TAG = 1024,
}
export declare enum GuildNSFWLevel {
    DEFAULT = 0,
    EXPLICIT = 1,
    SAFE = 2,
    AGE_RESTRICTED = 3,
}
export declare enum GuildPremiumTier {
    NONE = 0,
    TIER_1 = 1,
    TIER_2 = 2,
    TIER_3 = 3,
}
export declare enum GuildScheduledEventEntityType {
    NONE = 0,
    STAGE_INSTANCE = 1,
    VOICE = 2,
    EXTERNAL = 3,
    PRIME_TIME = 4,
}
export declare enum GuildScheduledEventPrivacyLevel {
    PUBLIC = 1,
    GUILD_ONLY = 2,
}
export declare enum GuildScheduledEventStatus {
    SCHEDULED = 1,
    ACTIVE = 2,
    COMPLETED = 3,
    CANCELED = 4,
}
export declare enum GuildSettingsFlags {
    UNREADS_ALL_MESSAGES = 2048,
    UNREADS_ONLY_MENTIONS = 4096,
    OPT_IN_CHANNELS_OFF = 8192,
    OPT_IN_CHANNELS_ON = 16384,
}
export declare enum GuildVerificationLevel {
    NONE = 0,
    LOW = 1,
    MEDIUM = 2,
    HIGH = 3,
    VERY_HIGH = 4,
}
export declare enum InteractionContextType {
    GUILD = 0,
    BOT_DM = 1,
    PRIVATE_CHANNEL = 2,
}
export declare enum InteractionType {
    APPLICATION_COMMAND = 2,
    MESSAGE_COMPONENT = 3,
    APPLICATION_COMMAND_AUTOCOMPLETE = 4,
    MODAL_SUBMIT = 5,
}
export declare enum InviteTargetType {
    STREAM = 1,
    EMBEDDED_APPLICATION = 2,
    ROLE_SUBSCRIPTIONS_PURCHASE = 3,
}
export declare enum LinkedGameType {
    LINKED = 1,
    OFFICIAL = 2,
    NVIDIA = 3,
}
export declare enum LoadState {
    NOT_LOADED = 0,
    LOADING = 1,
    LOADED = 2,
    ERROR = 3,
}
export declare enum MessageActivityType {
    JOIN = 1,
    LISTEN = 3,
    WATCH = 4,
    JOIN_REQUEST = 5,
    STREAM_REQUEST = 6,
}
export declare enum MessageFlags {
    CROSSPOSTED = 1,
    IS_CROSSPOST = 2,
    SUPPRESS_EMBEDS = 4,
    SOURCE_MESSAGE_DELETED = 8,
    URGENT = 16,
    HAS_THREAD = 32,
    EPHEMERAL = 64,
    LOADING = 128,
    FAILED_TO_MENTION_SOME_ROLES_IN_THREAD = 256,
    GUILD_FEED_HIDDEN = 512,
    SHOULD_SHOW_LINK_NOT_DISCORD_WARNING = 1024,
    SUPPRESS_NOTIFICATIONS = 4096,
    IS_VOICE_MESSAGE = 8192,
    HAS_SNAPSHOT = 16384,
    IS_COMPONENTS_V2 = 32768,
    SENT_BY_SOCIAL_LAYER_INTEGRATION = 65536,
}
export declare enum MessageReferenceType {
    DEFAULT = 0,
    FORWARD = 1,
}
export declare enum MessageType {
    DEFAULT = 0,
    RECIPIENT_ADD = 1,
    RECIPIENT_REMOVE = 2,
    CALL = 3,
    CHANNEL_NAME_CHANGE = 4,
    CHANNEL_ICON_CHANGE = 5,
    CHANNEL_PINNED_MESSAGE = 6,
    USER_JOIN = 7,
    PREMIUM_GUILD_SUBSCRIPTION = 8,
    PREMIUM_GUILD_SUBSCRIPTION_TIER_1 = 9,
    PREMIUM_GUILD_SUBSCRIPTION_TIER_2 = 10,
    PREMIUM_GUILD_SUBSCRIPTION_TIER_3 = 11,
    CHANNEL_FOLLOW_ADD = 12,
    GUILD_STREAM = 13,
    GUILD_DISCOVERY_DISQUALIFIED = 14,
    GUILD_DISCOVERY_REQUALIFIED = 15,
    GUILD_DISCOVERY_GRACE_PERIOD_INITIAL_WARNING = 16,
    GUILD_DISCOVERY_GRACE_PERIOD_FINAL_WARNING = 17,
    THREAD_CREATED = 18,
    REPLY = 19,
    CHAT_INPUT_COMMAND = 20,
    THREAD_STARTER_MESSAGE = 21,
    GUILD_INVITE_REMINDER = 22,
    CONTEXT_MENU_COMMAND = 23,
    AUTO_MODERATION_ACTION = 24,
    ROLE_SUBSCRIPTION_PURCHASE = 25,
    INTERACTION_PREMIUM_UPSELL = 26,
    STAGE_START = 27,
    STAGE_END = 28,
    STAGE_SPEAKER = 29,
    STAGE_RAISE_HAND = 30,
    STAGE_TOPIC = 31,
    GUILD_APPLICATION_PREMIUM_SUBSCRIPTION = 32,
    PRIVATE_CHANNEL_INTEGRATION_ADDED = 33,
    PRIVATE_CHANNEL_INTEGRATION_REMOVED = 34,
    PREMIUM_REFERRAL = 35,
    GUILD_INCIDENT_ALERT_MODE_ENABLED = 36,
    GUILD_INCIDENT_ALERT_MODE_DISABLED = 37,
    GUILD_INCIDENT_REPORT_RAID = 38,
    GUILD_INCIDENT_REPORT_FALSE_ALARM = 39,
    GUILD_DEADCHAT_REVIVE_PROMPT = 40,
    CUSTOM_GIFT = 41,
    GUILD_GAMING_STATS_PROMPT = 42,
    PURCHASE_NOTIFICATION = 44,
    VOICE_HANGOUT_INVITE = 45,
    POLL_RESULT = 46,
    CHANGELOG = 47,
    NITRO_NOTIFICATION = 48,
    CHANNEL_LINKED_TO_LOBBY = 49,
    GIFTING_PROMPT = 50,
    IN_GAME_MESSAGE_NUX = 51,
    GUILD_JOIN_REQUEST_ACCEPT_NOTIFICATION = 52,
    GUILD_JOIN_REQUEST_REJECT_NOTIFICATION = 53,
    GUILD_JOIN_REQUEST_WITHDRAWN_NOTIFICATION = 54,
    HD_STREAMING_UPGRADED = 55,
    CHAT_WALLPAPER_SET = 56,
    CHAT_WALLPAPER_REMOVED = 57,
    REPORT_TO_MOD_DELETED_MESSAGE = 58,
    REPORT_TO_MOD_TIMEOUT_USER = 59,
    REPORT_TO_MOD_KICK_USER = 60,
    REPORT_TO_MOD_BAN_USER = 61,
    REPORT_TO_MOD_CLOSED_REPORT = 62,
    EMOJI_ADDED = 63,
    PREMIUM_GROUP_INVITE = 64,
}
export declare enum NotifyHighlights {
    NULL = 0,
    DISABLED = 1,
    ENABLED = 2,
}
export declare enum OrientationLockState {
    UNLOCKED = 1,
    PORTRAIT = 2,
    LANDSCAPE = 3,
}
export declare enum ParticipantType {
    STREAM = 0,
    HIDDEN_STREAM = 1,
    USER = 2,
    ACTIVITY = 3,
}
export declare enum PermissionOverwriteRowType {
    EMPTY_STATE = 0,
    ADMINISTRATOR = 1,
    ROLE = 2,
    OWNER = 3,
    MEMBER = 4,
    USER = 5,
    GUILD = 6,
}
export declare enum PermissionOverwriteSectionType {
    ROLES = 0,
    MEMBERS = 1,
    USERS = 2,
    GUILDS = 3,
}
export declare enum PermissionOverwriteType {
    ROLE = 0,
    MEMBER = 1,
    OWNER = 2,
}
export declare enum PollLayoutType {
    UNKNOWN = 0,
    DEFAULT = 1,
    IMAGE_ONLY_ANSWERS = 2,
}
export declare enum PremiumType {
    NONE = 0,
    TIER_1 = 1,
    TIER_2 = 2,
    TIER_0 = 3,
}
export declare enum RTCPlatform {
    DESKTOP = 0,
    MOBILE = 1,
    XBOX = 2,
    PLAYSTATION = 3,
}
export declare enum ReadStateType {
    CHANNEL = 0,
    GUILD_EVENT = 1,
    NOTIFICATION_CENTER = 2,
    GUILD_HOME = 3,
    GUILD_ONBOARDING_QUESTION = 4,
    MESSAGE_REQUESTS = 5,
}
export declare enum RecurrenceRuleFrequency {
    YEARLY = 0,
    MONTHLY = 1,
    WEEKLY = 2,
    DAILY = 3,
    HOURLY = 4,
    MINUTELY = 5,
    SECONDLY = 6,
}
export declare enum RelationshipType {
    NONE = 0,
    FRIEND = 1,
    BLOCKED = 2,
    INCOMING_REQUEST = 3,
    OUTGOING_REQUEST = 4,
    IMPLICIT = 5,
    SUGGESTION = 6,
}
export declare enum RoleFlags {
    IN_PROMPT = 1,
}
export declare enum SafetyWarningType {
    STRANGER_DANGER = 1,
    INAPPROPRIATE_CONVERSATION_TIER_1 = 2,
    INAPPROPRIATE_CONVERSATION_TIER_2 = 3,
    LIKELY_ATO = 4,
}
export declare enum SpeakingFlags {
    NONE = 0,
    VOICE = 1,
    SOUNDSHARE = 2,
    PRIORITY = 4,
    HIDDEN = 8,
}
export declare enum StandingState {
    ALL_GOOD = 100,
    LIMITED = 200,
    VERY_LIMITED = 300,
    AT_RISK = 400,
    SUSPENDED = 500,
}
export declare enum StickerAnimationSetting {
    ALWAYS = 0,
    ON_INTERACTION = 1,
    NEVER = 2,
}
export declare enum StickerFormatType {
    PNG = 1,
    APNG = 2,
    LOTTIE = 3,
    GIF = 4,
}
export declare enum StickerType {
    STANDARD = 1,
    GUILD = 2,
}
export declare enum SystemChannelFlags {
    SUPPRESS_JOIN_NOTIFICATIONS = 1,
    SUPPRESS_PREMIUM_SUBSCRIPTIONS = 2,
    SUPPRESS_GUILD_REMINDER_NOTIFICATIONS = 4,
    SUPPRESS_JOIN_NOTIFICATION_REPLIES = 8,
    SUPPRESS_ROLE_SUBSCRIPTION_PURCHASE_NOTIFICATIONS = 16,
    SUPPRESS_ROLE_SUBSCRIPTION_PURCHASE_NOTIFICATION_REPLIES = 32,
    SUPPRESS_CHANNEL_PROMPT_DEADCHAT = 128,
    SUPPRESS_UGC_ADDED_NOTIFICATIONS = 256,
}
export declare enum Theme {
    UNSET = 0,
    DARK = 1,
    LIGHT = 2,
    DARKER = 3,
    MIDNIGHT = 4,
}
export declare enum ToastPosition {
    TOP = 0,
    BOTTOM = 1,
}
export declare enum UIDensity {
    UNSET = 0,
    COMPACT = 1,
    COZY = 2,
    RESPONSIVE = 3,
    DEFAULT = 4,
}
export declare enum UserFlags {
    STAFF = 1,
    PARTNER = 2,
    HYPESQUAD = 4,
    BUG_HUNTER_LEVEL_1 = 8,
    MFA_SMS = 16,
    PREMIUM_PROMO_DISMISSED = 32,
    HYPESQUAD_ONLINE_HOUSE_1 = 64,
    HYPESQUAD_ONLINE_HOUSE_2 = 128,
    HYPESQUAD_ONLINE_HOUSE_3 = 256,
    PREMIUM_EARLY_SUPPORTER = 512,
    TEAM_PSEUDO_USER = 1024,
    IS_HUBSPOT_CONTACT = 2048,
    SYSTEM = 4096,
    HAS_UNREAD_URGENT_MESSAGES = 8192,
    BUG_HUNTER_LEVEL_2 = 16384,
    UNDERAGE_DELETED = 32768,
    VERIFIED_BOT = 65536,
    VERIFIED_DEVELOPER = 131072,
    CERTIFIED_MODERATOR = 262144,
    BOT_HTTP_INTERACTIONS = 524288,
    SPAMMER = 1048576,
    DISABLE_PREMIUM = 2097152,
    ACTIVE_DEVELOPER = 4194304,
    PROVISIONAL_ACCOUNT = 8388608,
}
export declare enum UserNotificationSetting {
    ALL_MESSAGES = 0,
    ONLY_MENTIONS = 1,
    NO_MESSAGES = 2,
}
export declare enum VideoQualityMode {
    AUTO = 1,
    FULL = 2,
}
export declare enum VideoSourceType {
    VIDEO = 0,
    CAMERA_PREVIEW = 1,
}
export declare enum VoiceProcessingStateReason {
    CPU_OVERUSE = 1,
    FAILED = 2,
    VAD_CPU_OVERUSE = 3,
    INITIALIZED = 4,
}

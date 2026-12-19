// From @vencord/discord-types (Vencord's packages/discord-types, https://github.com/Vendicated/Vencord),
// licensed under the GNU LGPL v3 or later; see THIRD_PARTY_NOTICES.md.
// SPDX-License-Identifier: LGPL-3.0-or-later
// Generated from Vencord packages/discord-types/enums (esbuild). Do not edit.
// ../../../../refs/Vencord/packages/discord-types/enums/activity.ts
var ActivityType = /* @__PURE__ */ ((ActivityType2) => {
  ActivityType2[ActivityType2["PLAYING"] = 0] = "PLAYING";
  ActivityType2[ActivityType2["STREAMING"] = 1] = "STREAMING";
  ActivityType2[ActivityType2["LISTENING"] = 2] = "LISTENING";
  ActivityType2[ActivityType2["WATCHING"] = 3] = "WATCHING";
  ActivityType2[ActivityType2["CUSTOM_STATUS"] = 4] = "CUSTOM_STATUS";
  ActivityType2[ActivityType2["COMPETING"] = 5] = "COMPETING";
  ActivityType2[ActivityType2["HANG_STATUS"] = 6] = "HANG_STATUS";
  return ActivityType2;
})(ActivityType || {});
var ActivityFlags = /* @__PURE__ */ ((ActivityFlags2) => {
  ActivityFlags2[ActivityFlags2["INSTANCE"] = 1] = "INSTANCE";
  ActivityFlags2[ActivityFlags2["JOIN"] = 2] = "JOIN";
  ActivityFlags2[ActivityFlags2["SPECTATE"] = 4] = "SPECTATE";
  ActivityFlags2[ActivityFlags2["JOIN_REQUEST"] = 8] = "JOIN_REQUEST";
  ActivityFlags2[ActivityFlags2["SYNC"] = 16] = "SYNC";
  ActivityFlags2[ActivityFlags2["PLAY"] = 32] = "PLAY";
  ActivityFlags2[ActivityFlags2["PARTY_PRIVACY_FRIENDS"] = 64] = "PARTY_PRIVACY_FRIENDS";
  ActivityFlags2[ActivityFlags2["PARTY_PRIVACY_VOICE_CHANNEL"] = 128] = "PARTY_PRIVACY_VOICE_CHANNEL";
  ActivityFlags2[ActivityFlags2["EMBEDDED"] = 256] = "EMBEDDED";
  ActivityFlags2[ActivityFlags2["CONTEXTLESS"] = 512] = "CONTEXTLESS";
  ActivityFlags2[ActivityFlags2["SUPPORTS_GATEWAY_ACTIVITY_ACTION_JOIN"] = 1024] = "SUPPORTS_GATEWAY_ACTIVITY_ACTION_JOIN";
  return ActivityFlags2;
})(ActivityFlags || {});
var ActivityStatusDisplayType = /* @__PURE__ */ ((ActivityStatusDisplayType2) => {
  ActivityStatusDisplayType2[ActivityStatusDisplayType2["NAME"] = 0] = "NAME";
  ActivityStatusDisplayType2[ActivityStatusDisplayType2["STATE"] = 1] = "STATE";
  ActivityStatusDisplayType2[ActivityStatusDisplayType2["DETAILS"] = 2] = "DETAILS";
  return ActivityStatusDisplayType2;
})(ActivityStatusDisplayType || {});
var OrientationLockState = /* @__PURE__ */ ((OrientationLockState2) => {
  OrientationLockState2[OrientationLockState2["UNLOCKED"] = 1] = "UNLOCKED";
  OrientationLockState2[OrientationLockState2["PORTRAIT"] = 2] = "PORTRAIT";
  OrientationLockState2[OrientationLockState2["LANDSCAPE"] = 3] = "LANDSCAPE";
  return OrientationLockState2;
})(OrientationLockState || {});
var ActivityGameMode = /* @__PURE__ */ ((ActivityGameMode2) => {
  ActivityGameMode2[ActivityGameMode2["PLAY"] = 0] = "PLAY";
  ActivityGameMode2[ActivityGameMode2["SPECTATE"] = 1] = "SPECTATE";
  return ActivityGameMode2;
})(ActivityGameMode || {});
var ActivityLayout = /* @__PURE__ */ ((ActivityLayout2) => {
  ActivityLayout2[ActivityLayout2["FOCUSED"] = 0] = "FOCUSED";
  ActivityLayout2[ActivityLayout2["PIP"] = 1] = "PIP";
  ActivityLayout2[ActivityLayout2["GRID"] = 2] = "GRID";
  return ActivityLayout2;
})(ActivityLayout || {});
var ActivityLabelType = /* @__PURE__ */ ((ActivityLabelType2) => {
  ActivityLabelType2[ActivityLabelType2["NONE"] = 0] = "NONE";
  ActivityLabelType2[ActivityLabelType2["NEW"] = 1] = "NEW";
  ActivityLabelType2[ActivityLabelType2["UPDATED"] = 2] = "UPDATED";
  return ActivityLabelType2;
})(ActivityLabelType || {});

// ../../../../refs/Vencord/packages/discord-types/enums/application.ts
var ApplicationType = /* @__PURE__ */ ((ApplicationType2) => {
  ApplicationType2[ApplicationType2["DEPRECATED_GAME"] = 1] = "DEPRECATED_GAME";
  ApplicationType2[ApplicationType2["TICKETED_EVENTS"] = 3] = "TICKETED_EVENTS";
  ApplicationType2[ApplicationType2["GUILD_ROLE_SUBSCRIPTIONS"] = 4] = "GUILD_ROLE_SUBSCRIPTIONS";
  ApplicationType2[ApplicationType2["GAME"] = 5] = "GAME";
  ApplicationType2[ApplicationType2["NON_GAME_DETECTABLE"] = 6] = "NON_GAME_DETECTABLE";
  return ApplicationType2;
})(ApplicationType || {});
var LinkedGameType = /* @__PURE__ */ ((LinkedGameType2) => {
  LinkedGameType2[LinkedGameType2["LINKED"] = 1] = "LINKED";
  LinkedGameType2[LinkedGameType2["OFFICIAL"] = 2] = "OFFICIAL";
  LinkedGameType2[LinkedGameType2["NVIDIA"] = 3] = "NVIDIA";
  return LinkedGameType2;
})(LinkedGameType || {});
var CarouselItemType = /* @__PURE__ */ ((CarouselItemType2) => {
  CarouselItemType2[CarouselItemType2["IMG"] = 1] = "IMG";
  CarouselItemType2[CarouselItemType2["YOUTUBE_VIDEO"] = 2] = "YOUTUBE_VIDEO";
  CarouselItemType2[CarouselItemType2["VIDEO"] = 3] = "VIDEO";
  return CarouselItemType2;
})(CarouselItemType || {});
var ApplicationFlags = /* @__PURE__ */ ((ApplicationFlags2) => {
  ApplicationFlags2[ApplicationFlags2["EMBEDDED_RELEASED"] = 2] = "EMBEDDED_RELEASED";
  ApplicationFlags2[ApplicationFlags2["EMBEDDED_IAP"] = 8] = "EMBEDDED_IAP";
  ApplicationFlags2[ApplicationFlags2["APPLICATION_AUTO_MODERATION_RULE_CREATE_BADGE"] = 64] = "APPLICATION_AUTO_MODERATION_RULE_CREATE_BADGE";
  ApplicationFlags2[ApplicationFlags2["GAME_PROFILE_DISABLED"] = 128] = "GAME_PROFILE_DISABLED";
  ApplicationFlags2[ApplicationFlags2["CONTEXTLESS_ACTIVITY"] = 512] = "CONTEXTLESS_ACTIVITY";
  ApplicationFlags2[ApplicationFlags2["SOCIAL_LAYER_INTEGRATION_LIMITED"] = 1024] = "SOCIAL_LAYER_INTEGRATION_LIMITED";
  ApplicationFlags2[ApplicationFlags2["CLOUD_GAMING_DEMO"] = 2048] = "CLOUD_GAMING_DEMO";
  ApplicationFlags2[ApplicationFlags2["GATEWAY_PRESENCE"] = 4096] = "GATEWAY_PRESENCE";
  ApplicationFlags2[ApplicationFlags2["GATEWAY_PRESENCE_LIMITED"] = 8192] = "GATEWAY_PRESENCE_LIMITED";
  ApplicationFlags2[ApplicationFlags2["GATEWAY_GUILD_MEMBERS"] = 16384] = "GATEWAY_GUILD_MEMBERS";
  ApplicationFlags2[ApplicationFlags2["GATEWAY_GUILD_MEMBERS_LIMITED"] = 32768] = "GATEWAY_GUILD_MEMBERS_LIMITED";
  ApplicationFlags2[ApplicationFlags2["EMBEDDED"] = 131072] = "EMBEDDED";
  ApplicationFlags2[ApplicationFlags2["GATEWAY_MESSAGE_CONTENT"] = 262144] = "GATEWAY_MESSAGE_CONTENT";
  ApplicationFlags2[ApplicationFlags2["GATEWAY_MESSAGE_CONTENT_LIMITED"] = 524288] = "GATEWAY_MESSAGE_CONTENT_LIMITED";
  ApplicationFlags2[ApplicationFlags2["EMBEDDED_FIRST_PARTY"] = 1048576] = "EMBEDDED_FIRST_PARTY";
  ApplicationFlags2[ApplicationFlags2["APPLICATION_COMMAND_BADGE"] = 8388608] = "APPLICATION_COMMAND_BADGE";
  ApplicationFlags2[ApplicationFlags2["SOCIAL_LAYER_INTEGRATION"] = 134217728] = "SOCIAL_LAYER_INTEGRATION";
  ApplicationFlags2[ApplicationFlags2["PROMOTED"] = 536870912] = "PROMOTED";
  ApplicationFlags2[ApplicationFlags2["PARTNER"] = 1073741824] = "PARTNER";
  return ApplicationFlags2;
})(ApplicationFlags || {});

// ../../../../refs/Vencord/packages/discord-types/enums/channel.ts
var PermissionOverwriteType = /* @__PURE__ */ ((PermissionOverwriteType2) => {
  PermissionOverwriteType2[PermissionOverwriteType2["ROLE"] = 0] = "ROLE";
  PermissionOverwriteType2[PermissionOverwriteType2["MEMBER"] = 1] = "MEMBER";
  PermissionOverwriteType2[PermissionOverwriteType2["OWNER"] = 2] = "OWNER";
  return PermissionOverwriteType2;
})(PermissionOverwriteType || {});
var PermissionOverwriteRowType = /* @__PURE__ */ ((PermissionOverwriteRowType2) => {
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["EMPTY_STATE"] = 0] = "EMPTY_STATE";
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["ADMINISTRATOR"] = 1] = "ADMINISTRATOR";
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["ROLE"] = 2] = "ROLE";
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["OWNER"] = 3] = "OWNER";
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["MEMBER"] = 4] = "MEMBER";
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["USER"] = 5] = "USER";
  PermissionOverwriteRowType2[PermissionOverwriteRowType2["GUILD"] = 6] = "GUILD";
  return PermissionOverwriteRowType2;
})(PermissionOverwriteRowType || {});
var PermissionOverwriteSectionType = /* @__PURE__ */ ((PermissionOverwriteSectionType2) => {
  PermissionOverwriteSectionType2[PermissionOverwriteSectionType2["ROLES"] = 0] = "ROLES";
  PermissionOverwriteSectionType2[PermissionOverwriteSectionType2["MEMBERS"] = 1] = "MEMBERS";
  PermissionOverwriteSectionType2[PermissionOverwriteSectionType2["USERS"] = 2] = "USERS";
  PermissionOverwriteSectionType2[PermissionOverwriteSectionType2["GUILDS"] = 3] = "GUILDS";
  return PermissionOverwriteSectionType2;
})(PermissionOverwriteSectionType || {});
var ForumLayout = /* @__PURE__ */ ((ForumLayout2) => {
  ForumLayout2[ForumLayout2["DEFAULT"] = 0] = "DEFAULT";
  ForumLayout2[ForumLayout2["LIST"] = 1] = "LIST";
  ForumLayout2[ForumLayout2["GRID"] = 2] = "GRID";
  return ForumLayout2;
})(ForumLayout || {});
var SafetyWarningType = /* @__PURE__ */ ((SafetyWarningType2) => {
  SafetyWarningType2[SafetyWarningType2["STRANGER_DANGER"] = 1] = "STRANGER_DANGER";
  SafetyWarningType2[SafetyWarningType2["INAPPROPRIATE_CONVERSATION_TIER_1"] = 2] = "INAPPROPRIATE_CONVERSATION_TIER_1";
  SafetyWarningType2[SafetyWarningType2["INAPPROPRIATE_CONVERSATION_TIER_2"] = 3] = "INAPPROPRIATE_CONVERSATION_TIER_2";
  SafetyWarningType2[SafetyWarningType2["LIKELY_ATO"] = 4] = "LIKELY_ATO";
  return SafetyWarningType2;
})(SafetyWarningType || {});
var ChannelFlags = /* @__PURE__ */ ((ChannelFlags2) => {
  ChannelFlags2[ChannelFlags2["GUILD_FEED_REMOVED"] = 1] = "GUILD_FEED_REMOVED";
  ChannelFlags2[ChannelFlags2["PINNED"] = 2] = "PINNED";
  ChannelFlags2[ChannelFlags2["ACTIVE_CHANNELS_REMOVED"] = 4] = "ACTIVE_CHANNELS_REMOVED";
  ChannelFlags2[ChannelFlags2["REQUIRE_TAG"] = 16] = "REQUIRE_TAG";
  ChannelFlags2[ChannelFlags2["IS_SPAM"] = 32] = "IS_SPAM";
  ChannelFlags2[ChannelFlags2["IS_GUILD_RESOURCE_CHANNEL"] = 128] = "IS_GUILD_RESOURCE_CHANNEL";
  ChannelFlags2[ChannelFlags2["CLYDE_AI"] = 256] = "CLYDE_AI";
  ChannelFlags2[ChannelFlags2["IS_SCHEDULED_FOR_DELETION"] = 512] = "IS_SCHEDULED_FOR_DELETION";
  ChannelFlags2[ChannelFlags2["IS_MEDIA_CHANNEL"] = 1024] = "IS_MEDIA_CHANNEL";
  ChannelFlags2[ChannelFlags2["SUMMARIES_DISABLED"] = 2048] = "SUMMARIES_DISABLED";
  ChannelFlags2[ChannelFlags2["IS_ROLE_SUBSCRIPTION_TEMPLATE_PREVIEW_CHANNEL"] = 8192] = "IS_ROLE_SUBSCRIPTION_TEMPLATE_PREVIEW_CHANNEL";
  ChannelFlags2[ChannelFlags2["IS_BROADCASTING"] = 16384] = "IS_BROADCASTING";
  ChannelFlags2[ChannelFlags2["HIDE_MEDIA_DOWNLOAD_OPTIONS"] = 32768] = "HIDE_MEDIA_DOWNLOAD_OPTIONS";
  ChannelFlags2[ChannelFlags2["IS_JOIN_REQUEST_INTERVIEW_CHANNEL"] = 65536] = "IS_JOIN_REQUEST_INTERVIEW_CHANNEL";
  ChannelFlags2[ChannelFlags2["OBFUSCATED"] = 131072] = "OBFUSCATED";
  ChannelFlags2[ChannelFlags2["IS_MODERATOR_REPORT_CHANNEL"] = 524288] = "IS_MODERATOR_REPORT_CHANNEL";
  ChannelFlags2[ChannelFlags2["IS_SPOILER_CHANNEL"] = 2097152] = "IS_SPOILER_CHANNEL";
  return ChannelFlags2;
})(ChannelFlags || {});
var ChannelType = /* @__PURE__ */ ((ChannelType2) => {
  ChannelType2[ChannelType2["GUILD_TEXT"] = 0] = "GUILD_TEXT";
  ChannelType2[ChannelType2["DM"] = 1] = "DM";
  ChannelType2[ChannelType2["GUILD_VOICE"] = 2] = "GUILD_VOICE";
  ChannelType2[ChannelType2["GROUP_DM"] = 3] = "GROUP_DM";
  ChannelType2[ChannelType2["GUILD_CATEGORY"] = 4] = "GUILD_CATEGORY";
  ChannelType2[ChannelType2["GUILD_ANNOUNCEMENT"] = 5] = "GUILD_ANNOUNCEMENT";
  ChannelType2[ChannelType2["GUILD_STORE"] = 6] = "GUILD_STORE";
  ChannelType2[ChannelType2["ANNOUNCEMENT_THREAD"] = 10] = "ANNOUNCEMENT_THREAD";
  ChannelType2[ChannelType2["PUBLIC_THREAD"] = 11] = "PUBLIC_THREAD";
  ChannelType2[ChannelType2["PRIVATE_THREAD"] = 12] = "PRIVATE_THREAD";
  ChannelType2[ChannelType2["GUILD_STAGE_VOICE"] = 13] = "GUILD_STAGE_VOICE";
  ChannelType2[ChannelType2["GUILD_DIRECTORY"] = 14] = "GUILD_DIRECTORY";
  ChannelType2[ChannelType2["GUILD_FORUM"] = 15] = "GUILD_FORUM";
  ChannelType2[ChannelType2["GUILD_MEDIA"] = 16] = "GUILD_MEDIA";
  ChannelType2[ChannelType2["LOBBY"] = 17] = "LOBBY";
  ChannelType2[ChannelType2["DM_SDK"] = 18] = "DM_SDK";
  ChannelType2[ChannelType2["UNKNOWN"] = 1e4] = "UNKNOWN";
  return ChannelType2;
})(ChannelType || {});

// ../../../../refs/Vencord/packages/discord-types/enums/commands.ts
var ApplicationCommandOptionType = /* @__PURE__ */ ((ApplicationCommandOptionType2) => {
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["SUB_COMMAND"] = 1] = "SUB_COMMAND";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["SUB_COMMAND_GROUP"] = 2] = "SUB_COMMAND_GROUP";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["STRING"] = 3] = "STRING";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["INTEGER"] = 4] = "INTEGER";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["BOOLEAN"] = 5] = "BOOLEAN";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["USER"] = 6] = "USER";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["CHANNEL"] = 7] = "CHANNEL";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["ROLE"] = 8] = "ROLE";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["MENTIONABLE"] = 9] = "MENTIONABLE";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["NUMBER"] = 10] = "NUMBER";
  ApplicationCommandOptionType2[ApplicationCommandOptionType2["ATTACHMENT"] = 11] = "ATTACHMENT";
  return ApplicationCommandOptionType2;
})(ApplicationCommandOptionType || {});
var ApplicationCommandInputType = /* @__PURE__ */ ((ApplicationCommandInputType2) => {
  ApplicationCommandInputType2[ApplicationCommandInputType2["BUILT_IN"] = 0] = "BUILT_IN";
  ApplicationCommandInputType2[ApplicationCommandInputType2["BUILT_IN_TEXT"] = 1] = "BUILT_IN_TEXT";
  ApplicationCommandInputType2[ApplicationCommandInputType2["BUILT_IN_INTEGRATION"] = 2] = "BUILT_IN_INTEGRATION";
  ApplicationCommandInputType2[ApplicationCommandInputType2["BOT"] = 3] = "BOT";
  ApplicationCommandInputType2[ApplicationCommandInputType2["PLACEHOLDER"] = 4] = "PLACEHOLDER";
  return ApplicationCommandInputType2;
})(ApplicationCommandInputType || {});
var ApplicationCommandType = /* @__PURE__ */ ((ApplicationCommandType2) => {
  ApplicationCommandType2[ApplicationCommandType2["CHAT_INPUT"] = 1] = "CHAT_INPUT";
  ApplicationCommandType2[ApplicationCommandType2["USER"] = 2] = "USER";
  ApplicationCommandType2[ApplicationCommandType2["MESSAGE"] = 3] = "MESSAGE";
  ApplicationCommandType2[ApplicationCommandType2["PRIMARY_ENTRY_POINT"] = 4] = "PRIMARY_ENTRY_POINT";
  return ApplicationCommandType2;
})(ApplicationCommandType || {});
var ApplicationIntegrationType = /* @__PURE__ */ ((ApplicationIntegrationType2) => {
  ApplicationIntegrationType2[ApplicationIntegrationType2["GUILD_INSTALL"] = 0] = "GUILD_INSTALL";
  ApplicationIntegrationType2[ApplicationIntegrationType2["USER_INSTALL"] = 1] = "USER_INSTALL";
  return ApplicationIntegrationType2;
})(ApplicationIntegrationType || {});
var InteractionType = /* @__PURE__ */ ((InteractionType2) => {
  InteractionType2[InteractionType2["APPLICATION_COMMAND"] = 2] = "APPLICATION_COMMAND";
  InteractionType2[InteractionType2["MESSAGE_COMPONENT"] = 3] = "MESSAGE_COMPONENT";
  InteractionType2[InteractionType2["APPLICATION_COMMAND_AUTOCOMPLETE"] = 4] = "APPLICATION_COMMAND_AUTOCOMPLETE";
  InteractionType2[InteractionType2["MODAL_SUBMIT"] = 5] = "MODAL_SUBMIT";
  return InteractionType2;
})(InteractionType || {});
var ApplicationCommandSectionType = /* @__PURE__ */ ((ApplicationCommandSectionType2) => {
  ApplicationCommandSectionType2[ApplicationCommandSectionType2["BUILT_IN"] = 0] = "BUILT_IN";
  ApplicationCommandSectionType2[ApplicationCommandSectionType2["APPLICATION"] = 1] = "APPLICATION";
  return ApplicationCommandSectionType2;
})(ApplicationCommandSectionType || {});
var ApplicationCommandPermissionType = /* @__PURE__ */ ((ApplicationCommandPermissionType2) => {
  ApplicationCommandPermissionType2[ApplicationCommandPermissionType2["ROLE"] = 1] = "ROLE";
  ApplicationCommandPermissionType2[ApplicationCommandPermissionType2["USER"] = 2] = "USER";
  ApplicationCommandPermissionType2[ApplicationCommandPermissionType2["CHANNEL"] = 3] = "CHANNEL";
  return ApplicationCommandPermissionType2;
})(ApplicationCommandPermissionType || {});
var InteractionContextType = /* @__PURE__ */ ((InteractionContextType2) => {
  InteractionContextType2[InteractionContextType2["GUILD"] = 0] = "GUILD";
  InteractionContextType2[InteractionContextType2["BOT_DM"] = 1] = "BOT_DM";
  InteractionContextType2[InteractionContextType2["PRIVATE_CHANNEL"] = 2] = "PRIVATE_CHANNEL";
  return InteractionContextType2;
})(InteractionContextType || {});
var ApplicationCommandHandlerType = /* @__PURE__ */ ((ApplicationCommandHandlerType2) => {
  ApplicationCommandHandlerType2[ApplicationCommandHandlerType2["APP_HANDLER"] = 1] = "APP_HANDLER";
  ApplicationCommandHandlerType2[ApplicationCommandHandlerType2["DISCORD_LAUNCH_ACTIVITY"] = 2] = "DISCORD_LAUNCH_ACTIVITY";
  return ApplicationCommandHandlerType2;
})(ApplicationCommandHandlerType || {});

// ../../../../refs/Vencord/packages/discord-types/enums/guild.ts
var GuildScheduledEventStatus = /* @__PURE__ */ ((GuildScheduledEventStatus2) => {
  GuildScheduledEventStatus2[GuildScheduledEventStatus2["SCHEDULED"] = 1] = "SCHEDULED";
  GuildScheduledEventStatus2[GuildScheduledEventStatus2["ACTIVE"] = 2] = "ACTIVE";
  GuildScheduledEventStatus2[GuildScheduledEventStatus2["COMPLETED"] = 3] = "COMPLETED";
  GuildScheduledEventStatus2[GuildScheduledEventStatus2["CANCELED"] = 4] = "CANCELED";
  return GuildScheduledEventStatus2;
})(GuildScheduledEventStatus || {});
var GuildScheduledEventEntityType = /* @__PURE__ */ ((GuildScheduledEventEntityType2) => {
  GuildScheduledEventEntityType2[GuildScheduledEventEntityType2["NONE"] = 0] = "NONE";
  GuildScheduledEventEntityType2[GuildScheduledEventEntityType2["STAGE_INSTANCE"] = 1] = "STAGE_INSTANCE";
  GuildScheduledEventEntityType2[GuildScheduledEventEntityType2["VOICE"] = 2] = "VOICE";
  GuildScheduledEventEntityType2[GuildScheduledEventEntityType2["EXTERNAL"] = 3] = "EXTERNAL";
  GuildScheduledEventEntityType2[GuildScheduledEventEntityType2["PRIME_TIME"] = 4] = "PRIME_TIME";
  return GuildScheduledEventEntityType2;
})(GuildScheduledEventEntityType || {});
var GuildScheduledEventPrivacyLevel = /* @__PURE__ */ ((GuildScheduledEventPrivacyLevel2) => {
  GuildScheduledEventPrivacyLevel2[GuildScheduledEventPrivacyLevel2["PUBLIC"] = 1] = "PUBLIC";
  GuildScheduledEventPrivacyLevel2[GuildScheduledEventPrivacyLevel2["GUILD_ONLY"] = 2] = "GUILD_ONLY";
  return GuildScheduledEventPrivacyLevel2;
})(GuildScheduledEventPrivacyLevel || {});
var GuildNSFWLevel = /* @__PURE__ */ ((GuildNSFWLevel2) => {
  GuildNSFWLevel2[GuildNSFWLevel2["DEFAULT"] = 0] = "DEFAULT";
  GuildNSFWLevel2[GuildNSFWLevel2["EXPLICIT"] = 1] = "EXPLICIT";
  GuildNSFWLevel2[GuildNSFWLevel2["SAFE"] = 2] = "SAFE";
  GuildNSFWLevel2[GuildNSFWLevel2["AGE_RESTRICTED"] = 3] = "AGE_RESTRICTED";
  return GuildNSFWLevel2;
})(GuildNSFWLevel || {});
var GuildVerificationLevel = /* @__PURE__ */ ((GuildVerificationLevel2) => {
  GuildVerificationLevel2[GuildVerificationLevel2["NONE"] = 0] = "NONE";
  GuildVerificationLevel2[GuildVerificationLevel2["LOW"] = 1] = "LOW";
  GuildVerificationLevel2[GuildVerificationLevel2["MEDIUM"] = 2] = "MEDIUM";
  GuildVerificationLevel2[GuildVerificationLevel2["HIGH"] = 3] = "HIGH";
  GuildVerificationLevel2[GuildVerificationLevel2["VERY_HIGH"] = 4] = "VERY_HIGH";
  return GuildVerificationLevel2;
})(GuildVerificationLevel || {});
var GuildExplicitContentFilter = /* @__PURE__ */ ((GuildExplicitContentFilter2) => {
  GuildExplicitContentFilter2[GuildExplicitContentFilter2["DISABLED"] = 0] = "DISABLED";
  GuildExplicitContentFilter2[GuildExplicitContentFilter2["MEMBERS_WITHOUT_ROLES"] = 1] = "MEMBERS_WITHOUT_ROLES";
  GuildExplicitContentFilter2[GuildExplicitContentFilter2["ALL_MEMBERS"] = 2] = "ALL_MEMBERS";
  return GuildExplicitContentFilter2;
})(GuildExplicitContentFilter || {});
var GuildMFALevel = /* @__PURE__ */ ((GuildMFALevel2) => {
  GuildMFALevel2[GuildMFALevel2["NONE"] = 0] = "NONE";
  GuildMFALevel2[GuildMFALevel2["ELEVATED"] = 1] = "ELEVATED";
  return GuildMFALevel2;
})(GuildMFALevel || {});
var GuildDefaultMessageNotifications = /* @__PURE__ */ ((GuildDefaultMessageNotifications2) => {
  GuildDefaultMessageNotifications2[GuildDefaultMessageNotifications2["ALL_MESSAGES"] = 0] = "ALL_MESSAGES";
  GuildDefaultMessageNotifications2[GuildDefaultMessageNotifications2["ONLY_MENTIONS"] = 1] = "ONLY_MENTIONS";
  return GuildDefaultMessageNotifications2;
})(GuildDefaultMessageNotifications || {});
var GuildPremiumTier = /* @__PURE__ */ ((GuildPremiumTier2) => {
  GuildPremiumTier2[GuildPremiumTier2["NONE"] = 0] = "NONE";
  GuildPremiumTier2[GuildPremiumTier2["TIER_1"] = 1] = "TIER_1";
  GuildPremiumTier2[GuildPremiumTier2["TIER_2"] = 2] = "TIER_2";
  GuildPremiumTier2[GuildPremiumTier2["TIER_3"] = 3] = "TIER_3";
  return GuildPremiumTier2;
})(GuildPremiumTier || {});
var GuildSettingsFlags = /* @__PURE__ */ ((GuildSettingsFlags2) => {
  GuildSettingsFlags2[GuildSettingsFlags2["UNREADS_ALL_MESSAGES"] = 2048] = "UNREADS_ALL_MESSAGES";
  GuildSettingsFlags2[GuildSettingsFlags2["UNREADS_ONLY_MENTIONS"] = 4096] = "UNREADS_ONLY_MENTIONS";
  GuildSettingsFlags2[GuildSettingsFlags2["OPT_IN_CHANNELS_OFF"] = 8192] = "OPT_IN_CHANNELS_OFF";
  GuildSettingsFlags2[GuildSettingsFlags2["OPT_IN_CHANNELS_ON"] = 16384] = "OPT_IN_CHANNELS_ON";
  return GuildSettingsFlags2;
})(GuildSettingsFlags || {});
var SystemChannelFlags = /* @__PURE__ */ ((SystemChannelFlags2) => {
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_JOIN_NOTIFICATIONS"] = 1] = "SUPPRESS_JOIN_NOTIFICATIONS";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_PREMIUM_SUBSCRIPTIONS"] = 2] = "SUPPRESS_PREMIUM_SUBSCRIPTIONS";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_GUILD_REMINDER_NOTIFICATIONS"] = 4] = "SUPPRESS_GUILD_REMINDER_NOTIFICATIONS";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_JOIN_NOTIFICATION_REPLIES"] = 8] = "SUPPRESS_JOIN_NOTIFICATION_REPLIES";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_ROLE_SUBSCRIPTION_PURCHASE_NOTIFICATIONS"] = 16] = "SUPPRESS_ROLE_SUBSCRIPTION_PURCHASE_NOTIFICATIONS";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_ROLE_SUBSCRIPTION_PURCHASE_NOTIFICATION_REPLIES"] = 32] = "SUPPRESS_ROLE_SUBSCRIPTION_PURCHASE_NOTIFICATION_REPLIES";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_CHANNEL_PROMPT_DEADCHAT"] = 128] = "SUPPRESS_CHANNEL_PROMPT_DEADCHAT";
  SystemChannelFlags2[SystemChannelFlags2["SUPPRESS_UGC_ADDED_NOTIFICATIONS"] = 256] = "SUPPRESS_UGC_ADDED_NOTIFICATIONS";
  return SystemChannelFlags2;
})(SystemChannelFlags || {});
var GuildMemberFlags = /* @__PURE__ */ ((GuildMemberFlags2) => {
  GuildMemberFlags2[GuildMemberFlags2["DID_REJOIN"] = 1] = "DID_REJOIN";
  GuildMemberFlags2[GuildMemberFlags2["COMPLETED_ONBOARDING"] = 2] = "COMPLETED_ONBOARDING";
  GuildMemberFlags2[GuildMemberFlags2["BYPASSES_VERIFICATION"] = 4] = "BYPASSES_VERIFICATION";
  GuildMemberFlags2[GuildMemberFlags2["STARTED_ONBOARDING"] = 8] = "STARTED_ONBOARDING";
  GuildMemberFlags2[GuildMemberFlags2["IS_GUEST"] = 16] = "IS_GUEST";
  GuildMemberFlags2[GuildMemberFlags2["STARTED_HOME_ACTIONS"] = 32] = "STARTED_HOME_ACTIONS";
  GuildMemberFlags2[GuildMemberFlags2["COMPLETED_HOME_ACTIONS"] = 64] = "COMPLETED_HOME_ACTIONS";
  GuildMemberFlags2[GuildMemberFlags2["AUTOMOD_QUARANTINED_USERNAME_OR_GUILD_NICKNAME"] = 128] = "AUTOMOD_QUARANTINED_USERNAME_OR_GUILD_NICKNAME";
  GuildMemberFlags2[GuildMemberFlags2["AUTOMOD_QUARANTINED_BIO"] = 256] = "AUTOMOD_QUARANTINED_BIO";
  GuildMemberFlags2[GuildMemberFlags2["DM_SETTINGS_UPSELL_ACKNOWLEDGED"] = 512] = "DM_SETTINGS_UPSELL_ACKNOWLEDGED";
  GuildMemberFlags2[GuildMemberFlags2["AUTOMOD_QUARANTINED_SERVER_TAG"] = 1024] = "AUTOMOD_QUARANTINED_SERVER_TAG";
  return GuildMemberFlags2;
})(GuildMemberFlags || {});
var RoleFlags = /* @__PURE__ */ ((RoleFlags2) => {
  RoleFlags2[RoleFlags2["IN_PROMPT"] = 1] = "IN_PROMPT";
  return RoleFlags2;
})(RoleFlags || {});
var RecurrenceRuleFrequency = /* @__PURE__ */ ((RecurrenceRuleFrequency2) => {
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["YEARLY"] = 0] = "YEARLY";
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["MONTHLY"] = 1] = "MONTHLY";
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["WEEKLY"] = 2] = "WEEKLY";
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["DAILY"] = 3] = "DAILY";
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["HOURLY"] = 4] = "HOURLY";
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["MINUTELY"] = 5] = "MINUTELY";
  RecurrenceRuleFrequency2[RecurrenceRuleFrequency2["SECONDLY"] = 6] = "SECONDLY";
  return RecurrenceRuleFrequency2;
})(RecurrenceRuleFrequency || {});

// ../../../../refs/Vencord/packages/discord-types/enums/messages.ts
var ComponentType = /* @__PURE__ */ ((ComponentType2) => {
  ComponentType2[ComponentType2["UNKNOWN"] = -1] = "UNKNOWN";
  ComponentType2[ComponentType2["ACTION_ROW"] = 1] = "ACTION_ROW";
  ComponentType2[ComponentType2["BUTTON"] = 2] = "BUTTON";
  ComponentType2[ComponentType2["STRING_SELECT"] = 3] = "STRING_SELECT";
  ComponentType2[ComponentType2["TEXT_INPUT"] = 4] = "TEXT_INPUT";
  ComponentType2[ComponentType2["USER_SELECT"] = 5] = "USER_SELECT";
  ComponentType2[ComponentType2["ROLE_SELECT"] = 6] = "ROLE_SELECT";
  ComponentType2[ComponentType2["MENTIONABLE_SELECT"] = 7] = "MENTIONABLE_SELECT";
  ComponentType2[ComponentType2["CHANNEL_SELECT"] = 8] = "CHANNEL_SELECT";
  ComponentType2[ComponentType2["SECTION"] = 9] = "SECTION";
  ComponentType2[ComponentType2["TEXT_DISPLAY"] = 10] = "TEXT_DISPLAY";
  ComponentType2[ComponentType2["THUMBNAIL"] = 11] = "THUMBNAIL";
  ComponentType2[ComponentType2["MEDIA_GALLERY"] = 12] = "MEDIA_GALLERY";
  ComponentType2[ComponentType2["FILE"] = 13] = "FILE";
  ComponentType2[ComponentType2["SEPARATOR"] = 14] = "SEPARATOR";
  ComponentType2[ComponentType2["CONTENT_INVENTORY_ENTRY"] = 16] = "CONTENT_INVENTORY_ENTRY";
  ComponentType2[ComponentType2["CONTAINER"] = 17] = "CONTAINER";
  ComponentType2[ComponentType2["LABEL"] = 18] = "LABEL";
  ComponentType2[ComponentType2["FILE_UPLOAD"] = 19] = "FILE_UPLOAD";
  ComponentType2[ComponentType2["CHECKPOINT_CARD"] = 20] = "CHECKPOINT_CARD";
  return ComponentType2;
})(ComponentType || {});
var ButtonStyle = /* @__PURE__ */ ((ButtonStyle2) => {
  ButtonStyle2[ButtonStyle2["PRIMARY"] = 1] = "PRIMARY";
  ButtonStyle2[ButtonStyle2["SECONDARY"] = 2] = "SECONDARY";
  ButtonStyle2[ButtonStyle2["SUCCESS"] = 3] = "SUCCESS";
  ButtonStyle2[ButtonStyle2["DESTRUCTIVE"] = 4] = "DESTRUCTIVE";
  ButtonStyle2[ButtonStyle2["LINK"] = 5] = "LINK";
  ButtonStyle2[ButtonStyle2["PREMIUM"] = 6] = "PREMIUM";
  return ButtonStyle2;
})(ButtonStyle || {});
var MessageReferenceType = /* @__PURE__ */ ((MessageReferenceType2) => {
  MessageReferenceType2[MessageReferenceType2["DEFAULT"] = 0] = "DEFAULT";
  MessageReferenceType2[MessageReferenceType2["FORWARD"] = 1] = "FORWARD";
  return MessageReferenceType2;
})(MessageReferenceType || {});
var PollLayoutType = /* @__PURE__ */ ((PollLayoutType2) => {
  PollLayoutType2[PollLayoutType2["UNKNOWN"] = 0] = "UNKNOWN";
  PollLayoutType2[PollLayoutType2["DEFAULT"] = 1] = "DEFAULT";
  PollLayoutType2[PollLayoutType2["IMAGE_ONLY_ANSWERS"] = 2] = "IMAGE_ONLY_ANSWERS";
  return PollLayoutType2;
})(PollLayoutType || {});
var MessageActivityType = /* @__PURE__ */ ((MessageActivityType2) => {
  MessageActivityType2[MessageActivityType2["JOIN"] = 1] = "JOIN";
  MessageActivityType2[MessageActivityType2["LISTEN"] = 3] = "LISTEN";
  MessageActivityType2[MessageActivityType2["WATCH"] = 4] = "WATCH";
  MessageActivityType2[MessageActivityType2["JOIN_REQUEST"] = 5] = "JOIN_REQUEST";
  MessageActivityType2[MessageActivityType2["STREAM_REQUEST"] = 6] = "STREAM_REQUEST";
  return MessageActivityType2;
})(MessageActivityType || {});
var StickerType = /* @__PURE__ */ ((StickerType2) => {
  StickerType2[StickerType2["STANDARD"] = 1] = "STANDARD";
  StickerType2[StickerType2["GUILD"] = 2] = "GUILD";
  return StickerType2;
})(StickerType || {});
var StickerFormatType = /* @__PURE__ */ ((StickerFormatType2) => {
  StickerFormatType2[StickerFormatType2["PNG"] = 1] = "PNG";
  StickerFormatType2[StickerFormatType2["APNG"] = 2] = "APNG";
  StickerFormatType2[StickerFormatType2["LOTTIE"] = 3] = "LOTTIE";
  StickerFormatType2[StickerFormatType2["GIF"] = 4] = "GIF";
  return StickerFormatType2;
})(StickerFormatType || {});
var MessageType = /* @__PURE__ */ ((MessageType2) => {
  MessageType2[MessageType2["DEFAULT"] = 0] = "DEFAULT";
  MessageType2[MessageType2["RECIPIENT_ADD"] = 1] = "RECIPIENT_ADD";
  MessageType2[MessageType2["RECIPIENT_REMOVE"] = 2] = "RECIPIENT_REMOVE";
  MessageType2[MessageType2["CALL"] = 3] = "CALL";
  MessageType2[MessageType2["CHANNEL_NAME_CHANGE"] = 4] = "CHANNEL_NAME_CHANGE";
  MessageType2[MessageType2["CHANNEL_ICON_CHANGE"] = 5] = "CHANNEL_ICON_CHANGE";
  MessageType2[MessageType2["CHANNEL_PINNED_MESSAGE"] = 6] = "CHANNEL_PINNED_MESSAGE";
  MessageType2[MessageType2["USER_JOIN"] = 7] = "USER_JOIN";
  MessageType2[MessageType2["PREMIUM_GUILD_SUBSCRIPTION"] = 8] = "PREMIUM_GUILD_SUBSCRIPTION";
  MessageType2[MessageType2["PREMIUM_GUILD_SUBSCRIPTION_TIER_1"] = 9] = "PREMIUM_GUILD_SUBSCRIPTION_TIER_1";
  MessageType2[MessageType2["PREMIUM_GUILD_SUBSCRIPTION_TIER_2"] = 10] = "PREMIUM_GUILD_SUBSCRIPTION_TIER_2";
  MessageType2[MessageType2["PREMIUM_GUILD_SUBSCRIPTION_TIER_3"] = 11] = "PREMIUM_GUILD_SUBSCRIPTION_TIER_3";
  MessageType2[MessageType2["CHANNEL_FOLLOW_ADD"] = 12] = "CHANNEL_FOLLOW_ADD";
  MessageType2[MessageType2["GUILD_STREAM"] = 13] = "GUILD_STREAM";
  MessageType2[MessageType2["GUILD_DISCOVERY_DISQUALIFIED"] = 14] = "GUILD_DISCOVERY_DISQUALIFIED";
  MessageType2[MessageType2["GUILD_DISCOVERY_REQUALIFIED"] = 15] = "GUILD_DISCOVERY_REQUALIFIED";
  MessageType2[MessageType2["GUILD_DISCOVERY_GRACE_PERIOD_INITIAL_WARNING"] = 16] = "GUILD_DISCOVERY_GRACE_PERIOD_INITIAL_WARNING";
  MessageType2[MessageType2["GUILD_DISCOVERY_GRACE_PERIOD_FINAL_WARNING"] = 17] = "GUILD_DISCOVERY_GRACE_PERIOD_FINAL_WARNING";
  MessageType2[MessageType2["THREAD_CREATED"] = 18] = "THREAD_CREATED";
  MessageType2[MessageType2["REPLY"] = 19] = "REPLY";
  MessageType2[MessageType2["CHAT_INPUT_COMMAND"] = 20] = "CHAT_INPUT_COMMAND";
  MessageType2[MessageType2["THREAD_STARTER_MESSAGE"] = 21] = "THREAD_STARTER_MESSAGE";
  MessageType2[MessageType2["GUILD_INVITE_REMINDER"] = 22] = "GUILD_INVITE_REMINDER";
  MessageType2[MessageType2["CONTEXT_MENU_COMMAND"] = 23] = "CONTEXT_MENU_COMMAND";
  MessageType2[MessageType2["AUTO_MODERATION_ACTION"] = 24] = "AUTO_MODERATION_ACTION";
  MessageType2[MessageType2["ROLE_SUBSCRIPTION_PURCHASE"] = 25] = "ROLE_SUBSCRIPTION_PURCHASE";
  MessageType2[MessageType2["INTERACTION_PREMIUM_UPSELL"] = 26] = "INTERACTION_PREMIUM_UPSELL";
  MessageType2[MessageType2["STAGE_START"] = 27] = "STAGE_START";
  MessageType2[MessageType2["STAGE_END"] = 28] = "STAGE_END";
  MessageType2[MessageType2["STAGE_SPEAKER"] = 29] = "STAGE_SPEAKER";
  MessageType2[MessageType2["STAGE_RAISE_HAND"] = 30] = "STAGE_RAISE_HAND";
  MessageType2[MessageType2["STAGE_TOPIC"] = 31] = "STAGE_TOPIC";
  MessageType2[MessageType2["GUILD_APPLICATION_PREMIUM_SUBSCRIPTION"] = 32] = "GUILD_APPLICATION_PREMIUM_SUBSCRIPTION";
  MessageType2[MessageType2["PRIVATE_CHANNEL_INTEGRATION_ADDED"] = 33] = "PRIVATE_CHANNEL_INTEGRATION_ADDED";
  MessageType2[MessageType2["PRIVATE_CHANNEL_INTEGRATION_REMOVED"] = 34] = "PRIVATE_CHANNEL_INTEGRATION_REMOVED";
  MessageType2[MessageType2["PREMIUM_REFERRAL"] = 35] = "PREMIUM_REFERRAL";
  MessageType2[MessageType2["GUILD_INCIDENT_ALERT_MODE_ENABLED"] = 36] = "GUILD_INCIDENT_ALERT_MODE_ENABLED";
  MessageType2[MessageType2["GUILD_INCIDENT_ALERT_MODE_DISABLED"] = 37] = "GUILD_INCIDENT_ALERT_MODE_DISABLED";
  MessageType2[MessageType2["GUILD_INCIDENT_REPORT_RAID"] = 38] = "GUILD_INCIDENT_REPORT_RAID";
  MessageType2[MessageType2["GUILD_INCIDENT_REPORT_FALSE_ALARM"] = 39] = "GUILD_INCIDENT_REPORT_FALSE_ALARM";
  MessageType2[MessageType2["GUILD_DEADCHAT_REVIVE_PROMPT"] = 40] = "GUILD_DEADCHAT_REVIVE_PROMPT";
  MessageType2[MessageType2["CUSTOM_GIFT"] = 41] = "CUSTOM_GIFT";
  MessageType2[MessageType2["GUILD_GAMING_STATS_PROMPT"] = 42] = "GUILD_GAMING_STATS_PROMPT";
  MessageType2[MessageType2["PURCHASE_NOTIFICATION"] = 44] = "PURCHASE_NOTIFICATION";
  MessageType2[MessageType2["VOICE_HANGOUT_INVITE"] = 45] = "VOICE_HANGOUT_INVITE";
  MessageType2[MessageType2["POLL_RESULT"] = 46] = "POLL_RESULT";
  MessageType2[MessageType2["CHANGELOG"] = 47] = "CHANGELOG";
  MessageType2[MessageType2["NITRO_NOTIFICATION"] = 48] = "NITRO_NOTIFICATION";
  MessageType2[MessageType2["CHANNEL_LINKED_TO_LOBBY"] = 49] = "CHANNEL_LINKED_TO_LOBBY";
  MessageType2[MessageType2["GIFTING_PROMPT"] = 50] = "GIFTING_PROMPT";
  MessageType2[MessageType2["IN_GAME_MESSAGE_NUX"] = 51] = "IN_GAME_MESSAGE_NUX";
  MessageType2[MessageType2["GUILD_JOIN_REQUEST_ACCEPT_NOTIFICATION"] = 52] = "GUILD_JOIN_REQUEST_ACCEPT_NOTIFICATION";
  MessageType2[MessageType2["GUILD_JOIN_REQUEST_REJECT_NOTIFICATION"] = 53] = "GUILD_JOIN_REQUEST_REJECT_NOTIFICATION";
  MessageType2[MessageType2["GUILD_JOIN_REQUEST_WITHDRAWN_NOTIFICATION"] = 54] = "GUILD_JOIN_REQUEST_WITHDRAWN_NOTIFICATION";
  MessageType2[MessageType2["HD_STREAMING_UPGRADED"] = 55] = "HD_STREAMING_UPGRADED";
  MessageType2[MessageType2["CHAT_WALLPAPER_SET"] = 56] = "CHAT_WALLPAPER_SET";
  MessageType2[MessageType2["CHAT_WALLPAPER_REMOVED"] = 57] = "CHAT_WALLPAPER_REMOVED";
  MessageType2[MessageType2["REPORT_TO_MOD_DELETED_MESSAGE"] = 58] = "REPORT_TO_MOD_DELETED_MESSAGE";
  MessageType2[MessageType2["REPORT_TO_MOD_TIMEOUT_USER"] = 59] = "REPORT_TO_MOD_TIMEOUT_USER";
  MessageType2[MessageType2["REPORT_TO_MOD_KICK_USER"] = 60] = "REPORT_TO_MOD_KICK_USER";
  MessageType2[MessageType2["REPORT_TO_MOD_BAN_USER"] = 61] = "REPORT_TO_MOD_BAN_USER";
  MessageType2[MessageType2["REPORT_TO_MOD_CLOSED_REPORT"] = 62] = "REPORT_TO_MOD_CLOSED_REPORT";
  MessageType2[MessageType2["EMOJI_ADDED"] = 63] = "EMOJI_ADDED";
  MessageType2[MessageType2["PREMIUM_GROUP_INVITE"] = 64] = "PREMIUM_GROUP_INVITE";
  return MessageType2;
})(MessageType || {});
var MessageFlags = /* @__PURE__ */ ((MessageFlags2) => {
  MessageFlags2[MessageFlags2["CROSSPOSTED"] = 1] = "CROSSPOSTED";
  MessageFlags2[MessageFlags2["IS_CROSSPOST"] = 2] = "IS_CROSSPOST";
  MessageFlags2[MessageFlags2["SUPPRESS_EMBEDS"] = 4] = "SUPPRESS_EMBEDS";
  MessageFlags2[MessageFlags2["SOURCE_MESSAGE_DELETED"] = 8] = "SOURCE_MESSAGE_DELETED";
  MessageFlags2[MessageFlags2["URGENT"] = 16] = "URGENT";
  MessageFlags2[MessageFlags2["HAS_THREAD"] = 32] = "HAS_THREAD";
  MessageFlags2[MessageFlags2["EPHEMERAL"] = 64] = "EPHEMERAL";
  MessageFlags2[MessageFlags2["LOADING"] = 128] = "LOADING";
  MessageFlags2[MessageFlags2["FAILED_TO_MENTION_SOME_ROLES_IN_THREAD"] = 256] = "FAILED_TO_MENTION_SOME_ROLES_IN_THREAD";
  MessageFlags2[MessageFlags2["GUILD_FEED_HIDDEN"] = 512] = "GUILD_FEED_HIDDEN";
  MessageFlags2[MessageFlags2["SHOULD_SHOW_LINK_NOT_DISCORD_WARNING"] = 1024] = "SHOULD_SHOW_LINK_NOT_DISCORD_WARNING";
  MessageFlags2[MessageFlags2["SUPPRESS_NOTIFICATIONS"] = 4096] = "SUPPRESS_NOTIFICATIONS";
  MessageFlags2[MessageFlags2["IS_VOICE_MESSAGE"] = 8192] = "IS_VOICE_MESSAGE";
  MessageFlags2[MessageFlags2["HAS_SNAPSHOT"] = 16384] = "HAS_SNAPSHOT";
  MessageFlags2[MessageFlags2["IS_COMPONENTS_V2"] = 32768] = "IS_COMPONENTS_V2";
  MessageFlags2[MessageFlags2["SENT_BY_SOCIAL_LAYER_INTEGRATION"] = 65536] = "SENT_BY_SOCIAL_LAYER_INTEGRATION";
  return MessageFlags2;
})(MessageFlags || {});

// ../../../../refs/Vencord/packages/discord-types/enums/misc.ts
var CloudUploadPlatform = /* @__PURE__ */ ((CloudUploadPlatform2) => {
  CloudUploadPlatform2[CloudUploadPlatform2["REACT_NATIVE"] = 0] = "REACT_NATIVE";
  CloudUploadPlatform2[CloudUploadPlatform2["WEB"] = 1] = "WEB";
  return CloudUploadPlatform2;
})(CloudUploadPlatform || {});
var DraftType = /* @__PURE__ */ ((DraftType2) => {
  DraftType2[DraftType2["ChannelMessage"] = 0] = "ChannelMessage";
  DraftType2[DraftType2["ThreadSettings"] = 1] = "ThreadSettings";
  DraftType2[DraftType2["FirstThreadMessage"] = 2] = "FirstThreadMessage";
  DraftType2[DraftType2["ApplicationLauncherCommand"] = 3] = "ApplicationLauncherCommand";
  DraftType2[DraftType2["Poll"] = 4] = "Poll";
  DraftType2[DraftType2["SlashCommand"] = 5] = "SlashCommand";
  DraftType2[DraftType2["ForwardContextMessage"] = 6] = "ForwardContextMessage";
  DraftType2[DraftType2["InteractionModal"] = 7] = "InteractionModal";
  DraftType2[DraftType2["ScheduledMessage"] = 8] = "ScheduledMessage";
  return DraftType2;
})(DraftType || {});
var EmojiIntention = /* @__PURE__ */ ((EmojiIntention2) => {
  EmojiIntention2[EmojiIntention2["REACTION"] = 0] = "REACTION";
  EmojiIntention2[EmojiIntention2["STATUS"] = 1] = "STATUS";
  EmojiIntention2[EmojiIntention2["COMMUNITY_CONTENT"] = 2] = "COMMUNITY_CONTENT";
  EmojiIntention2[EmojiIntention2["CHAT"] = 3] = "CHAT";
  EmojiIntention2[EmojiIntention2["GUILD_STICKER_RELATED_EMOJI"] = 4] = "GUILD_STICKER_RELATED_EMOJI";
  EmojiIntention2[EmojiIntention2["GUILD_ROLE_BENEFIT_EMOJI"] = 5] = "GUILD_ROLE_BENEFIT_EMOJI";
  EmojiIntention2[EmojiIntention2["SOUNDBOARD"] = 6] = "SOUNDBOARD";
  EmojiIntention2[EmojiIntention2["VOICE_CHANNEL_TOPIC"] = 7] = "VOICE_CHANNEL_TOPIC";
  EmojiIntention2[EmojiIntention2["GIFT"] = 8] = "GIFT";
  EmojiIntention2[EmojiIntention2["AUTO_SUGGESTION"] = 9] = "AUTO_SUGGESTION";
  EmojiIntention2[EmojiIntention2["POLLS"] = 10] = "POLLS";
  EmojiIntention2[EmojiIntention2["PROFILE"] = 11] = "PROFILE";
  EmojiIntention2[EmojiIntention2["MESSAGE_CONFETTI"] = 12] = "MESSAGE_CONFETTI";
  EmojiIntention2[EmojiIntention2["GUILD_PROFILE"] = 13] = "GUILD_PROFILE";
  EmojiIntention2[EmojiIntention2["CHANNEL_NAME"] = 14] = "CHANNEL_NAME";
  EmojiIntention2[EmojiIntention2["DEFAULT_REACT_EMOJI"] = 15] = "DEFAULT_REACT_EMOJI";
  return EmojiIntention2;
})(EmojiIntention || {});
var LoadState = /* @__PURE__ */ ((LoadState2) => {
  LoadState2[LoadState2["NOT_LOADED"] = 0] = "NOT_LOADED";
  LoadState2[LoadState2["LOADING"] = 1] = "LOADING";
  LoadState2[LoadState2["LOADED"] = 2] = "LOADED";
  LoadState2[LoadState2["ERROR"] = 3] = "ERROR";
  return LoadState2;
})(LoadState || {});
var InviteTargetType = /* @__PURE__ */ ((InviteTargetType2) => {
  InviteTargetType2[InviteTargetType2["STREAM"] = 1] = "STREAM";
  InviteTargetType2[InviteTargetType2["EMBEDDED_APPLICATION"] = 2] = "EMBEDDED_APPLICATION";
  InviteTargetType2[InviteTargetType2["ROLE_SUBSCRIPTIONS_PURCHASE"] = 3] = "ROLE_SUBSCRIPTIONS_PURCHASE";
  return InviteTargetType2;
})(InviteTargetType || {});
var PremiumType = /* @__PURE__ */ ((PremiumType2) => {
  PremiumType2[PremiumType2["NONE"] = 0] = "NONE";
  PremiumType2[PremiumType2["TIER_1"] = 1] = "TIER_1";
  PremiumType2[PremiumType2["TIER_2"] = 2] = "TIER_2";
  PremiumType2[PremiumType2["TIER_0"] = 3] = "TIER_0";
  return PremiumType2;
})(PremiumType || {});
var ToastPosition = /* @__PURE__ */ ((ToastPosition2) => {
  ToastPosition2[ToastPosition2["TOP"] = 0] = "TOP";
  ToastPosition2[ToastPosition2["BOTTOM"] = 1] = "BOTTOM";
  return ToastPosition2;
})(ToastPosition || {});

// ../../../../refs/Vencord/packages/discord-types/enums/settings.ts
var Theme = /* @__PURE__ */ ((Theme2) => {
  Theme2[Theme2["UNSET"] = 0] = "UNSET";
  Theme2[Theme2["DARK"] = 1] = "DARK";
  Theme2[Theme2["LIGHT"] = 2] = "LIGHT";
  Theme2[Theme2["DARKER"] = 3] = "DARKER";
  Theme2[Theme2["MIDNIGHT"] = 4] = "MIDNIGHT";
  return Theme2;
})(Theme || {});
var UIDensity = /* @__PURE__ */ ((UIDensity2) => {
  UIDensity2[UIDensity2["UNSET"] = 0] = "UNSET";
  UIDensity2[UIDensity2["COMPACT"] = 1] = "COMPACT";
  UIDensity2[UIDensity2["COZY"] = 2] = "COZY";
  UIDensity2[UIDensity2["RESPONSIVE"] = 3] = "RESPONSIVE";
  UIDensity2[UIDensity2["DEFAULT"] = 4] = "DEFAULT";
  return UIDensity2;
})(UIDensity || {});
var StickerAnimationSetting = /* @__PURE__ */ ((StickerAnimationSetting2) => {
  StickerAnimationSetting2[StickerAnimationSetting2["ALWAYS"] = 0] = "ALWAYS";
  StickerAnimationSetting2[StickerAnimationSetting2["ON_INTERACTION"] = 1] = "ON_INTERACTION";
  StickerAnimationSetting2[StickerAnimationSetting2["NEVER"] = 2] = "NEVER";
  return StickerAnimationSetting2;
})(StickerAnimationSetting || {});
var UserNotificationSetting = /* @__PURE__ */ ((UserNotificationSetting2) => {
  UserNotificationSetting2[UserNotificationSetting2["ALL_MESSAGES"] = 0] = "ALL_MESSAGES";
  UserNotificationSetting2[UserNotificationSetting2["ONLY_MENTIONS"] = 1] = "ONLY_MENTIONS";
  UserNotificationSetting2[UserNotificationSetting2["NO_MESSAGES"] = 2] = "NO_MESSAGES";
  return UserNotificationSetting2;
})(UserNotificationSetting || {});
var ChannelOverrideFlags = /* @__PURE__ */ ((ChannelOverrideFlags2) => {
  ChannelOverrideFlags2[ChannelOverrideFlags2["UNREADS_ONLY_MENTIONS"] = 512] = "UNREADS_ONLY_MENTIONS";
  ChannelOverrideFlags2[ChannelOverrideFlags2["UNREADS_ALL_MESSAGES"] = 1024] = "UNREADS_ALL_MESSAGES";
  ChannelOverrideFlags2[ChannelOverrideFlags2["FAVORITED"] = 2048] = "FAVORITED";
  ChannelOverrideFlags2[ChannelOverrideFlags2["OPT_IN_ENABLED"] = 4096] = "OPT_IN_ENABLED";
  ChannelOverrideFlags2[ChannelOverrideFlags2["NEW_FORUM_THREADS_OFF"] = 8192] = "NEW_FORUM_THREADS_OFF";
  ChannelOverrideFlags2[ChannelOverrideFlags2["NEW_FORUM_THREADS_ON"] = 16384] = "NEW_FORUM_THREADS_ON";
  return ChannelOverrideFlags2;
})(ChannelOverrideFlags || {});
var NotifyHighlights = /* @__PURE__ */ ((NotifyHighlights2) => {
  NotifyHighlights2[NotifyHighlights2["NULL"] = 0] = "NULL";
  NotifyHighlights2[NotifyHighlights2["DISABLED"] = 1] = "DISABLED";
  NotifyHighlights2[NotifyHighlights2["ENABLED"] = 2] = "ENABLED";
  return NotifyHighlights2;
})(NotifyHighlights || {});

// ../../../../refs/Vencord/packages/discord-types/enums/user.ts
var RelationshipType = /* @__PURE__ */ ((RelationshipType2) => {
  RelationshipType2[RelationshipType2["NONE"] = 0] = "NONE";
  RelationshipType2[RelationshipType2["FRIEND"] = 1] = "FRIEND";
  RelationshipType2[RelationshipType2["BLOCKED"] = 2] = "BLOCKED";
  RelationshipType2[RelationshipType2["INCOMING_REQUEST"] = 3] = "INCOMING_REQUEST";
  RelationshipType2[RelationshipType2["OUTGOING_REQUEST"] = 4] = "OUTGOING_REQUEST";
  RelationshipType2[RelationshipType2["IMPLICIT"] = 5] = "IMPLICIT";
  RelationshipType2[RelationshipType2["SUGGESTION"] = 6] = "SUGGESTION";
  return RelationshipType2;
})(RelationshipType || {});
var GiftIntentType = /* @__PURE__ */ ((GiftIntentType2) => {
  GiftIntentType2[GiftIntentType2["FRIEND_ANNIVERSARY"] = 0] = "FRIEND_ANNIVERSARY";
  return GiftIntentType2;
})(GiftIntentType || {});
var ReadStateType = /* @__PURE__ */ ((ReadStateType2) => {
  ReadStateType2[ReadStateType2["CHANNEL"] = 0] = "CHANNEL";
  ReadStateType2[ReadStateType2["GUILD_EVENT"] = 1] = "GUILD_EVENT";
  ReadStateType2[ReadStateType2["NOTIFICATION_CENTER"] = 2] = "NOTIFICATION_CENTER";
  ReadStateType2[ReadStateType2["GUILD_HOME"] = 3] = "GUILD_HOME";
  ReadStateType2[ReadStateType2["GUILD_ONBOARDING_QUESTION"] = 4] = "GUILD_ONBOARDING_QUESTION";
  ReadStateType2[ReadStateType2["MESSAGE_REQUESTS"] = 5] = "MESSAGE_REQUESTS";
  return ReadStateType2;
})(ReadStateType || {});
var UserFlags = /* @__PURE__ */ ((UserFlags2) => {
  UserFlags2[UserFlags2["STAFF"] = 1] = "STAFF";
  UserFlags2[UserFlags2["PARTNER"] = 2] = "PARTNER";
  UserFlags2[UserFlags2["HYPESQUAD"] = 4] = "HYPESQUAD";
  UserFlags2[UserFlags2["BUG_HUNTER_LEVEL_1"] = 8] = "BUG_HUNTER_LEVEL_1";
  UserFlags2[UserFlags2["MFA_SMS"] = 16] = "MFA_SMS";
  UserFlags2[UserFlags2["PREMIUM_PROMO_DISMISSED"] = 32] = "PREMIUM_PROMO_DISMISSED";
  UserFlags2[UserFlags2["HYPESQUAD_ONLINE_HOUSE_1"] = 64] = "HYPESQUAD_ONLINE_HOUSE_1";
  UserFlags2[UserFlags2["HYPESQUAD_ONLINE_HOUSE_2"] = 128] = "HYPESQUAD_ONLINE_HOUSE_2";
  UserFlags2[UserFlags2["HYPESQUAD_ONLINE_HOUSE_3"] = 256] = "HYPESQUAD_ONLINE_HOUSE_3";
  UserFlags2[UserFlags2["PREMIUM_EARLY_SUPPORTER"] = 512] = "PREMIUM_EARLY_SUPPORTER";
  UserFlags2[UserFlags2["TEAM_PSEUDO_USER"] = 1024] = "TEAM_PSEUDO_USER";
  UserFlags2[UserFlags2["IS_HUBSPOT_CONTACT"] = 2048] = "IS_HUBSPOT_CONTACT";
  UserFlags2[UserFlags2["SYSTEM"] = 4096] = "SYSTEM";
  UserFlags2[UserFlags2["HAS_UNREAD_URGENT_MESSAGES"] = 8192] = "HAS_UNREAD_URGENT_MESSAGES";
  UserFlags2[UserFlags2["BUG_HUNTER_LEVEL_2"] = 16384] = "BUG_HUNTER_LEVEL_2";
  UserFlags2[UserFlags2["UNDERAGE_DELETED"] = 32768] = "UNDERAGE_DELETED";
  UserFlags2[UserFlags2["VERIFIED_BOT"] = 65536] = "VERIFIED_BOT";
  UserFlags2[UserFlags2["VERIFIED_DEVELOPER"] = 131072] = "VERIFIED_DEVELOPER";
  UserFlags2[UserFlags2["CERTIFIED_MODERATOR"] = 262144] = "CERTIFIED_MODERATOR";
  UserFlags2[UserFlags2["BOT_HTTP_INTERACTIONS"] = 524288] = "BOT_HTTP_INTERACTIONS";
  UserFlags2[UserFlags2["SPAMMER"] = 1048576] = "SPAMMER";
  UserFlags2[UserFlags2["DISABLE_PREMIUM"] = 2097152] = "DISABLE_PREMIUM";
  UserFlags2[UserFlags2["ACTIVE_DEVELOPER"] = 4194304] = "ACTIVE_DEVELOPER";
  UserFlags2[UserFlags2["PROVISIONAL_ACCOUNT"] = 8388608] = "PROVISIONAL_ACCOUNT";
  return UserFlags2;
})(UserFlags || {});
var StandingState = /* @__PURE__ */ ((StandingState2) => {
  StandingState2[StandingState2["ALL_GOOD"] = 100] = "ALL_GOOD";
  StandingState2[StandingState2["LIMITED"] = 200] = "LIMITED";
  StandingState2[StandingState2["VERY_LIMITED"] = 300] = "VERY_LIMITED";
  StandingState2[StandingState2["AT_RISK"] = 400] = "AT_RISK";
  StandingState2[StandingState2["SUSPENDED"] = 500] = "SUSPENDED";
  return StandingState2;
})(StandingState || {});

// ../../../../refs/Vencord/packages/discord-types/enums/voice.ts
var ParticipantType = /* @__PURE__ */ ((ParticipantType2) => {
  ParticipantType2[ParticipantType2["STREAM"] = 0] = "STREAM";
  ParticipantType2[ParticipantType2["HIDDEN_STREAM"] = 1] = "HIDDEN_STREAM";
  ParticipantType2[ParticipantType2["USER"] = 2] = "USER";
  ParticipantType2[ParticipantType2["ACTIVITY"] = 3] = "ACTIVITY";
  return ParticipantType2;
})(ParticipantType || {});
var RTCPlatform = /* @__PURE__ */ ((RTCPlatform2) => {
  RTCPlatform2[RTCPlatform2["DESKTOP"] = 0] = "DESKTOP";
  RTCPlatform2[RTCPlatform2["MOBILE"] = 1] = "MOBILE";
  RTCPlatform2[RTCPlatform2["XBOX"] = 2] = "XBOX";
  RTCPlatform2[RTCPlatform2["PLAYSTATION"] = 3] = "PLAYSTATION";
  return RTCPlatform2;
})(RTCPlatform || {});
var VideoSourceType = /* @__PURE__ */ ((VideoSourceType2) => {
  VideoSourceType2[VideoSourceType2["VIDEO"] = 0] = "VIDEO";
  VideoSourceType2[VideoSourceType2["CAMERA_PREVIEW"] = 1] = "CAMERA_PREVIEW";
  return VideoSourceType2;
})(VideoSourceType || {});
var ConnectionStatsFlags = /* @__PURE__ */ ((ConnectionStatsFlags2) => {
  ConnectionStatsFlags2[ConnectionStatsFlags2["TRANSPORT"] = 1] = "TRANSPORT";
  ConnectionStatsFlags2[ConnectionStatsFlags2["OUTBOUND"] = 2] = "OUTBOUND";
  ConnectionStatsFlags2[ConnectionStatsFlags2["INBOUND"] = 4] = "INBOUND";
  ConnectionStatsFlags2[ConnectionStatsFlags2["ALL"] = 7] = "ALL";
  return ConnectionStatsFlags2;
})(ConnectionStatsFlags || {});
var SpeakingFlags = /* @__PURE__ */ ((SpeakingFlags2) => {
  SpeakingFlags2[SpeakingFlags2["NONE"] = 0] = "NONE";
  SpeakingFlags2[SpeakingFlags2["VOICE"] = 1] = "VOICE";
  SpeakingFlags2[SpeakingFlags2["SOUNDSHARE"] = 2] = "SOUNDSHARE";
  SpeakingFlags2[SpeakingFlags2["PRIORITY"] = 4] = "PRIORITY";
  SpeakingFlags2[SpeakingFlags2["HIDDEN"] = 8] = "HIDDEN";
  return SpeakingFlags2;
})(SpeakingFlags || {});
var GoLiveQualityMode = /* @__PURE__ */ ((GoLiveQualityMode2) => {
  GoLiveQualityMode2[GoLiveQualityMode2["AUTO"] = 1] = "AUTO";
  GoLiveQualityMode2[GoLiveQualityMode2["FULL"] = 2] = "FULL";
  return GoLiveQualityMode2;
})(GoLiveQualityMode || {});
var VoiceProcessingStateReason = /* @__PURE__ */ ((VoiceProcessingStateReason2) => {
  VoiceProcessingStateReason2[VoiceProcessingStateReason2["CPU_OVERUSE"] = 1] = "CPU_OVERUSE";
  VoiceProcessingStateReason2[VoiceProcessingStateReason2["FAILED"] = 2] = "FAILED";
  VoiceProcessingStateReason2[VoiceProcessingStateReason2["VAD_CPU_OVERUSE"] = 3] = "VAD_CPU_OVERUSE";
  VoiceProcessingStateReason2[VoiceProcessingStateReason2["INITIALIZED"] = 4] = "INITIALIZED";
  return VoiceProcessingStateReason2;
})(VoiceProcessingStateReason || {});
var VideoQualityMode = /* @__PURE__ */ ((VideoQualityMode2) => {
  VideoQualityMode2[VideoQualityMode2["AUTO"] = 1] = "AUTO";
  VideoQualityMode2[VideoQualityMode2["FULL"] = 2] = "FULL";
  return VideoQualityMode2;
})(VideoQualityMode || {});
export {
  ActivityFlags,
  ActivityGameMode,
  ActivityLabelType,
  ActivityLayout,
  ActivityStatusDisplayType,
  ActivityType,
  ApplicationCommandHandlerType,
  ApplicationCommandInputType,
  ApplicationCommandOptionType,
  ApplicationCommandPermissionType,
  ApplicationCommandSectionType,
  ApplicationCommandType,
  ApplicationFlags,
  ApplicationIntegrationType,
  ApplicationType,
  ButtonStyle,
  CarouselItemType,
  ChannelFlags,
  ChannelOverrideFlags,
  ChannelType,
  CloudUploadPlatform,
  ComponentType,
  ConnectionStatsFlags,
  DraftType,
  EmojiIntention,
  ForumLayout,
  GiftIntentType,
  GoLiveQualityMode,
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildMFALevel,
  GuildMemberFlags,
  GuildNSFWLevel,
  GuildPremiumTier,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  GuildScheduledEventStatus,
  GuildSettingsFlags,
  GuildVerificationLevel,
  InteractionContextType,
  InteractionType,
  InviteTargetType,
  LinkedGameType,
  LoadState,
  MessageActivityType,
  MessageFlags,
  MessageReferenceType,
  MessageType,
  NotifyHighlights,
  OrientationLockState,
  ParticipantType,
  PermissionOverwriteRowType,
  PermissionOverwriteSectionType,
  PermissionOverwriteType,
  PollLayoutType,
  PremiumType,
  RTCPlatform,
  ReadStateType,
  RecurrenceRuleFrequency,
  RelationshipType,
  RoleFlags,
  SafetyWarningType,
  SpeakingFlags,
  StandingState,
  StickerAnimationSetting,
  StickerFormatType,
  StickerType,
  SystemChannelFlags,
  Theme,
  ToastPosition,
  UIDensity,
  UserFlags,
  UserNotificationSetting,
  VideoQualityMode,
  VideoSourceType,
  VoiceProcessingStateReason
};

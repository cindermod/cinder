# Vencord plugin triage for Cinder (Phoenix)

Source: Vencord's `src/plugins` (v1.15.22, a272554). Generated 2026-12-14. Every plugin was scanned by script (definePlugin name/description, patch finds, flux handlers, context menus, message events, chat/popover buttons, REST/fetch/native use, option types); about 40 plugins whose verdict hinged on details were read in full or in part (all small A/B rows, editUsers, noReplyMention, hideAttachments, platformIndicators, gifProviderSwitcher, the empty-signal D rows). Large UI-only D plugins were judged from their patch targets.
Rows: 188 = 168 plugins + 14 `_api` + 6 `_core`.

## Summary

| Tier | Meaning | Count |
|---|---|---|
| A | fully portable with existing/planned primitives | 14 |
| B | portable with reduced UX | 45 |
| C | needs a new primitive (named) | 42 |
| D | impossible / meaningless on Phoenix | 87 (20 internal, 46 UI-only, 21 web/Electron/devtools/CSS) |

Conventions:
- Tier is judged on the effect, not Vencord's mechanism: a webpack patch whose effect equals rewriting data in or out (e.g. iLoveSpam, NoBlockedMessages) is A/B; a `flux:` handler on a client-local action (RUNNING_GAMES_CHANGE, IDLE, CHANNEL_SELECT, SPOTIFY_PLAYER_STATE, AUDIO_TOGGLE_*) is not FLUX_IN, since those never arrive from the gateway.
- `onBeforeMessageSend/Edit` plugins map to HTTP_OUT body rewrites of POST/PATCH `/channels/:id/messages`.
- Anything that transforms inbound messages lists FLUX_IN (live) and HTTP_IN (history fetch); most also need STORE.
- Plugin-originated Discord REST is NOT assumed: HTTP_OUT/HTTP_IN only intercept Phoenix's own requests and NATIVE fetch is for external APIs. Plugins that must call Discord REST themselves are C with REST_CALL (the most common blocker, see Primitive demand).
- A vs B: moving a secondary on/off toggle or config editor into SETTINGS/MENU keeps A; replacing the plugin's main interaction (its button, modal, accessory, inline indicator) is B. On-demand info shown in a profile/modal/tooltip becomes B via MENU + toast; ambient always-visible UI (counters, timers, sidebars) is D.
- SETTINGS offers bool/string/number/select only; Vencord COMPONENT/CUSTOM settings become JSON strings or selects (noted per row).
- NATIVE is read as Win32 side effects generally; VcNarrator (SAPI TTS) and XSOverlay (local WebSocket) assume that. If NATIVE stays limited to the listed calls they become C.
- PARTIAL in notes: a B port that covers only part of the plugin; the rest needs the named new primitive (counted separately in Primitive demand).
- `val` = rough user value 1-10 (popularity and usefulness), used for ordering within each tier.
- Requests: HTTP_OUT/GW_OUT rewrites keep official request shapes but change content (FakeNitro links, CustomRPC/MusicRichPresence activities, AutoDND status). ShowHiddenChannels can make Phoenix issue requests for channels it should not see; ship it only with outbound guards.
- `_core/noTrack.ts` is marked D (internal) as instructed, but its behaviour is fully portable via HTTP_OUT; treat it as a Cinder core feature.

New primitives named in tier C (not in the current list):

- **REST_CALL**: plugin-originated authenticated Discord REST request (reusing Phoenix session headers), e.g. PATCH message flags, ack-bulk, uploads
- **ACTION**: invoke a Phoenix native action (nav::*, voice::*, status, streamer mode); Phoenix has ~250 JSON-buildable actions.
- **LOGIC_HOOK**: per-feature native hook/patch of a Phoenix client-logic function (idle timers, badge counts, trust checks, list ordering)
- **INPUT**: keyboard/mouse hooks (keybinds, double-click, modifier-click) on chat/channel surfaces
- **COMPOSER**: read/insert text in the chat input
- **AUDIO**: control Phoenix's sound playback / media-engine volume
- **MENU_EXT**: context menus beyond message/user/channel/guild (expression picker, role, stream, image, textarea)
- **PHX_SETTINGS**: write Phoenix settings keys (desktop.appearance.custom_theme etc.)
- **EXPERIMENTS**: local experiment/feature-gate overrides (the patcher does it for phoenix-app-access)
- **UI_INJECT** (tracking only, D tier): real GPUI render hooks for new UI elements; listed on D plugins whose only blocker is UI.

## Top 25 picks

Ordered by value vs effort: needs only existing or planned primitives (FLUX_IN/PAINT/MENU exist; HTTP_OUT, STORE, GW_OUT planned). #2 NoTrack is a D (internal) row picked for its A-grade behaviour.

| # | Plugin | Tier | Primitives | Why |
|---|---|---|---|---|
| 1 | MessageLogger | B | FLUX_IN, PAINT, STORE, MENU, SETTINGS, HTTP_IN | most requested Vencord feature; FLUX_IN + PAINT exist now, STORE needed |
| 2 | NoTrack | D (internal; A-grade) | HTTP_OUT | privacy baseline; pure HTTP_OUT block, ship as Cinder core |
| 3 | SilentTyping | A | HTTP_OUT, SETTINGS, MENU | trivial HTTP_OUT block, high demand |
| 4 | NoBlockedMessages | A | FLUX_IN, HTTP_IN, STORE, SETTINGS | FLUX_IN drop + STORE; exists today except history |
| 5 | FakeNitro | B | HTTP_OUT, FLUX_IN, HTTP_IN, STORE, SETTINGS | high demand; emoji link rewrite in/out |
| 6 | Translate | B | MENU, NATIVE, FLUX_IN, HTTP_OUT, SETTINGS | MENU + NATIVE fetch + injected update |
| 7 | ClearURLs | A | HTTP_OUT, NATIVE | simple HTTP_OUT content rewrite |
| 8 | RelationshipNotifier | A | FLUX_IN, STORE, NATIVE, HTTP_OUT, SETTINGS | FLUX_IN observe + toast |
| 9 | ShowHiddenChannels | B | FLUX_IN, HTTP_IN, STORE, PAINT, HTTP_OUT, GW_OUT | high demand; do with outbound guards |
| 10 | NoReplyMention | B | HTTP_OUT, STORE, SETTINGS | simple HTTP_OUT |
| 11 | TextReplace | A | HTTP_OUT, SETTINGS | HTTP_OUT, same rewrite path as ClearURLs |
| 12 | VcNarrator | A | FLUX_IN, GW_OUT, STORE, NATIVE, SETTINGS | FLUX_IN + TTS |
| 13 | SilentMessageToggle | B | HTTP_OUT, MENU, SETTINGS | HTTP_OUT flag + MENU toggle |
| 14 | ShowMeYourName | B | FLUX_IN, HTTP_IN, STORE, SETTINGS | FLUX_IN name rewrite |
| 15 | CustomRPC | B | GW_OUT, SETTINGS | first GW_OUT consumer |
| 16 | PlatformIndicators | B | FLUX_IN, STORE, PAINT, SETTINGS | FLUX_IN presence + PAINT |
| 17 | OnePingPerDM | B | FLUX_IN, STORE, HTTP_OUT, SETTINGS | FLUX_IN flag trick |
| 18 | AnonymiseFileNames | A | HTTP_OUT, SETTINGS | HTTP_OUT |
| 19 | IgnoreActivities | A | GW_OUT, SETTINGS | GW_OUT filter |
| 20 | ViewRaw | B | MENU, STORE, NATIVE | MENU + STORE, great dev aid for Cinder itself |
| 21 | ReverseImageSearch | B | MENU, NATIVE, SETTINGS | MENU + open URL |
| 22 | PermissionsViewer | B | MENU, STORE, NATIVE | MENU + STORE |
| 23 | ViewIcons | B | MENU, STORE, HTTP_IN, NATIVE, SETTINGS | MENU + open URL |
| 24 | RoleColorEverywhere | B | PAINT, STORE, SETTINGS | PAINT + STORE |
| 25 | EditUsers | B | FLUX_IN, HTTP_IN, STORE, SETTINGS | FLUX_IN rewrite, names only |

## Required / enabled by default in Vencord

`required: true` (always on): BadgeAPI (`_api/badges`), ContextMenuAPI (`_api/contextMenu.ts`), NoticesAPI (`_api/notices.ts`), ConcatenatedComponentExtractor (`_core/concatenatedComponentExtractor.tsx`), FixDiscordCss (`_core/fixDiscordCss.ts`), NoTrack (`_core/noTrack.ts`), Settings (`_core/settings.tsx`), SupportHelper (`_core/supportHelper.tsx`), VesktopPatches (`_core/vesktopPatches.vesktop.tsx`), DisableDeepLinks (`noDeepLinks.web`).

Note: the `required: true` in customCommands is a command option, not the plugin. The other `_api` plugins are pulled in as dependencies when a plugin needs them.

`enabledByDefault: true`: CrashHandler (`crashHandler`), WebContextMenus (`webContextMenus.web`), WebKeybinds (`webKeybinds.web`), WebPWA (`webPWA.browser`), WebScreenShare (`webScreenShare.browser`), WebScreenShareFixes (`webScreenShareFixes.web`).

All default-enabled plugins except CrashHandler are web/browser-only builds; none of them is relevant to Phoenix. Of the required set, only NoTrack has a Phoenix equivalent worth building.

## Tier A: fully portable (14)

| Plugin (folder) | What it does | Tier | val | Primitives | Notes |
|---|---|---|---|---|---|
| NoBlockedMessages (`noBlockedMessages`) | Hide blocked/ignored users' messages completely | A | 8 | FLUX_IN, HTTP_IN, STORE, SETTINGS | Drop MESSAGE_CREATE from blocked authors and filter them from history; relationships from READY/RELATIONSHIP_*. Also removes the "N blocked messages" rows since messages never arrive. |
| SilentTyping (`silentTyping`) | Do not send typing indicators | A | 8 | HTTP_OUT, SETTINGS, MENU | Block POST /channels/:id/typing (with per-channel allowlist setting). The on/off toggle is secondary; the chat-bar icon becomes a setting/MENU toggle (Vencord also offers a textarea menu toggle). |
| ClearURLs (`clearURLs`) | Strip tracking parameters from URLs you send | A | 7 | HTTP_OUT, NATIVE | Rewrite content in POST/PATCH /channels/:id/messages; rules JSON fetched via NATIVE fetch (as Vencord does from ClearURLs repo). |
| RelationshipNotifier (`relationshipNotifier`) | Notify when removed by friends, group DMs, servers | A | 7 | FLUX_IN, STORE, NATIVE, HTTP_OUT, SETTINGS | Observe RELATIONSHIP_REMOVE, GUILD_DELETE, CHANNEL_DELETE/recipient removal; HTTP_OUT to ignore self-initiated removals; STORE snapshot diff on READY for offline changes; NATIVE notification (Vencord also uses OS notifications; its in-app notice is the only difference). |
| TextReplace (`textReplace`) | Find/replace rules applied to messages you send | A | 6 | HTTP_OUT, SETTINGS | Rewrite content on POST messages. Rules stored as Vencord's arrays (a Vencord import keeps them), with Vencord's rule editor as a COMPONENT setting (Move Up/Down instead of dragging). |
| VcNarrator (`vcNarrator`) | Announce voice channel joins/leaves/moves via TTS | A | 6 | FLUX_IN, GW_OUT, STORE, NATIVE, SETTINGS | VOICE_STATE_UPDATE + names from STORE; self mute/deafen from outgoing op 4 (GW_OUT observe). Assumes NATIVE covers Win32 TTS (SAPI); if NATIVE stays limited to the listed calls this is C. Voice picker becomes a select setting. |
| AnonymiseFileNames (`anonymiseFileNames`) | Randomise filenames of uploaded attachments | A | 5 | HTTP_OUT, SETTINGS | Rewrite filename in POST /channels/:id/attachments and the message attachments array. The per-file toggle in the upload UI is secondary; it moves to a global setting. |
| IgnoreActivities (`ignoreActivities`) | Hide selected activities from your status | A | 5 | GW_OUT, SETTINGS | Filter activities in outgoing presence op 3 by type/app id/name. Config moves from the registered-games menu to a settings list (string). GW_OUT is "maybe". |
| NoProfileThemes (`noProfileThemes`) | Remove others' Nitro profile themes | A | 4 | HTTP_IN | Strip theme_colors (and profile effect if wanted) from GET /users/:id/profile for other users. |
| CopyUserURLs (`copyUserURLs`) | Copy user profile URL from user menu | A | 3 | MENU, NATIVE | User MENU (planned) + clipboard. |
| iLoveSpam (`iLoveSpam`) | Show messages from likely spammers | A | 3 | FLUX_IN, HTTP_IN | Clear the spammer user flag (1<<20) on authors in MESSAGE_CREATE and history. Verify which field Phoenix reads. |
| Unindent (`unindent`) | Trim leading indentation in codeblocks | A | 3 | HTTP_OUT, FLUX_IN, HTTP_IN | Outgoing: same content rewrite as Vencord. Incoming: rewrite content of codeblocks (Vencord does it at render time only). |
| XSOverlay (`xsOverlay`) | Forward notifications to XSOverlay (VR) | A | 3 | FLUX_IN, STORE, NATIVE, SETTINGS | MESSAGE_CREATE / CALL_UPDATE + avatar fetch, sent to XSOverlay's local WebSocket. Assumes NATIVE covers a local WebSocket client; otherwise C. |
| OverrideForumDefaults (`overrideForumDefaults`) | Override default forum layout and sort order | A | 2 | FLUX_IN, HTTP_IN, SETTINGS | Done natively instead (`runtime/plugins/overrideForumDefaults`): Phoenix's two default getters are hooked, as Vencord patches the record's getters. Rewriting the channel objects was not done: the admin channel settings would show the override as the server's and could save it. |

## Tier B: portable with reduced UX (45)

| Plugin (folder) | What it does | Tier | val | Primitives | Notes |
|---|---|---|---|---|---|
| MessageLogger (`messageLogger`) | Keep deleted and edited messages visible | B | 10 | FLUX_IN, PAINT, STORE, MENU, SETTINGS, HTTP_IN | Drop MESSAGE_DELETE/_BULK and PAINT the kept message (red/faded); on MESSAGE_UPDATE keep old versions in STORE and show them by rewriting content with old lines painted struck-through. Edit-history modal, ignore lists via settings; MENU for clear/remove. Lost on history reload unless re-inserted via HTTP_IN. |
| FakeNitro (`fakeNitro`) | Send emojis/stickers without Nitro, nitro stream quality | B | 8 | HTTP_OUT, FLUX_IN, HTTP_IN, STORE, SETTINGS | Outbound: rewrite unusable <:emoji:> markup into CDN links. Inbound: turn fake-emoji links back into emojis. PARTIAL: only works if Phoenix lets you insert locked emojis (picker locks need LOGIC_HOOK); stickers, stream quality and client themes need LOGIC_HOOK/PHX_SETTINGS. |
| Translate (`translate`) | Translate messages (Google, DeepL, Kagi) | B | 8 | MENU, NATIVE, FLUX_IN, HTTP_OUT, SETTINGS | Message MENU "Translate", NATIVE fetch, show by injecting a local MESSAGE_UPDATE with the translation appended (or toast). Auto-translate outgoing via HTTP_OUT. Translate modal / accessory with "dismiss" lost. |
| ShowHiddenChannels (`showHiddenChannels`) | Show channels you cannot view | B | 7 | FLUX_IN, HTTP_IN, STORE, PAINT, HTTP_OUT, GW_OUT | Rewrite permission overwrites in READY/GUILD_CREATE/CHANNEL_* so Phoenix lists the channels (name, topic, voice users); mark them via PAINT. Guards: HTTP_OUT/GW_OUT must block the message fetches and subscriptions Phoenix would then issue for them (otherwise 403s and abnormal traffic, against the read-side rule). Hidden-channel info screen lost. |
| CustomRPC (`customRPC`) | Fully custom rich presence activity | B | 6 | GW_OUT, SETTINGS | Inject/modify activities in outgoing presence op 3 (GW_OUT must allow inject, it is "maybe"). Live preview UI lost; settings are bool/string/number/select. PARTIAL: external image URLs need asset registration (REST_CALL), else app asset keys only. |
| NoReplyMention (`noReplyMention`) | Disable reply pings by default | B | 6 | HTTP_OUT, STORE, SETTINGS | Force allowed_mentions.replied_user=false on outgoing replies, with user/role allow or deny lists (roles from STORE). Lost: shift-click inversion and per-message re-enable, and the composer @ON toggle no longer reflects what is sent. |
| ShowMeYourName (`showMeYourName`) | Show usernames next to nicknames | B | 6 | FLUX_IN, HTTP_IN, STORE, SETTINGS | Message header author name through Cinder's messageAuthorName hook (header only, as Vencord); no separate styling of the username part. |
| SilentMessageToggle (`silentMessageToggle`) | Toggle sending messages silently | B | 6 | HTTP_OUT, MENU, SETTINGS | Set flag bit 4096 (SUPPRESS_NOTIFICATIONS) on outgoing messages while enabled; chat-bar toggle becomes a channel MENU item or setting. |
| EditUsers (`editUsers`) | Local custom names, avatars, tags and cosmetics for users | B | 5 | FLUX_IN, HTTP_IN, STORE, SETTINGS | Rewrite username/global_name/nick, bot/app tag flags and collectibles (avatar_decoration_data, nameplate: Discord-CDN shop assets) in user/member objects (READY, MESSAGE_CREATE, GUILD_MEMBER*, history, profile). Custom avatar/banner image URLs are not possible (Phoenix loads CDN hashes). Per-user editor modal becomes a settings JSON map. |
| MusicRichPresence (`musicRichPresence`) | Last.fm / ListenBrainz rich presence | B | 5 | GW_OUT, NATIVE, SETTINGS | NATIVE polling of the scrobbler API, inject a listening activity in outgoing presence. PARTIAL: album art as external image needs REST_CALL asset registration. |
| OnePingPerDM (`onePingPerDM`) | Only one notification ping per unread DM | B | 5 | FLUX_IN, STORE, HTTP_OUT, SETTINGS | Trick: set the SUPPRESS_NOTIFICATIONS flag on inbound DM MESSAGE_CREATE when the DM already has unread messages (read state from READY, MESSAGE_ACK and observed POST /ack). Verify Phoenix honours the flag for DMs. |
| PermissionsViewer (`permissionsViewer`) | View permissions of users, channels, roles | B | 5 | MENU, STORE, NATIVE | User/channel/guild MENU "Copy permissions" computing from STORE roles + overwrites; result via clipboard/toast instead of modal. |
| PlatformIndicators (`platformIndicators`) | Show which platforms a user is online from | B | 5 | FLUX_IN, STORE, PAINT, SETTINGS | client_status from PRESENCE_UPDATE/READY into STORE; tint author names in messages per platform instead of icons (conflicts with role colours; opt-in). Member-list and profile indicators not reachable. |
| ReverseImageSearch (`reverseImageSearch`) | Reverse image search from image menu | B | 5 | MENU, NATIVE, SETTINGS | Message MENU item using the message's image attachments/embeds (image-context menu not planned); NATIVE open URL. |
| RoleColorEverywhere (`roleColorEverywhere`) | Role colours in mentions, typing, member lists etc. | B | 5 | PAINT, STORE, SETTINGS | Paint mention runs in message text with role colour from STORE (members + roles). Other surfaces (typing, voice users, reactions) not reachable. |
| ViewIcons (`viewIcons`) | View/open avatars, banners, server icons full size | B | 5 | MENU, STORE, HTTP_IN, NATIVE, SETTINGS | User/guild MENU "Open avatar/banner/icon" building the CDN URL (banner hash from observed profile fetches via HTTP_IN); opens in browser instead of the image modal; clickable avatars lost. |
| ViewRaw (`viewRaw`) | View/copy raw JSON of messages, users, channels, guilds | B | 5 | MENU, STORE, NATIVE | MENU "Copy raw" from STORE objects (gateway JSON) to clipboard; modal viewer lost. |
| AutoDNDWhilePlaying (`autoDndWhilePlaying.discordDesktop`) | Set DND automatically while a game is running | B | 4 | GW_OUT, SETTINGS | Vencord reacts to client-local RUNNING_GAMES_CHANGE and writes the status setting. Cinder: watch outgoing presence (op 3) for a game activity and rewrite status to dnd, so others see DND but Phoenix's own status setting is unchanged. PARTIAL: full port needs ACTION or REST_CALL to change the real status. |
| BlurNSFW (`blurNsfw`) | Blur attachments in NSFW channels | B | 4 | FLUX_IN, HTTP_IN, STORE, SETTINGS | Vencord uses CSS. Cinder trick: set the spoiler flag on attachments (filename SPOILER_ / flags) in MESSAGE_CREATE and history for nsfw channels, so Phoenix blurs them. Click-to-reveal instead of hover; embeds not covered. |
| CopyFileContents (`copyFileContents`) | Copy contents of text-file attachments | B | 4 | MENU, NATIVE | Message MENU item instead of attachment button; NATIVE fetch + clipboard. |
| CustomCommands (`customCommands`) | User-defined slash commands / tags | B | 4 | HTTP_OUT, FLUX_IN, SETTINGS | No slash command UI. Text trigger: HTTP_OUT rewrites an outgoing message like "!!tag args" into the tag text, or blocks it and injects a local (ephemeral-style) MESSAGE_CREATE. No autocomplete. Check Phoenix does not swallow unknown "/x" input; use a prefix. |
| CustomIdle (`customIdle`) | Custom idle timeout or disable auto-idle | B | 4 | GW_OUT, SETTINGS | Disable-idle works by rewriting outgoing idle presence to online. The custom timeout is a LOGIC_HOOK on Phoenix's idle timer (Windows). "Stay idle until confirmed" works where `idle_state_set` is found (Windows). |
| GameActivityToggle (`gameActivityToggle`) | Toggle showing your game activity | B | 4 | GW_OUT, SETTINGS | Strip game activities from outgoing presence while toggled; button next to mic lost (settings toggle). PARTIAL: changing the real show-activity setting needs ACTION or REST_CALL. |
| HideMedia (`hideAttachments`) | Hide attachments/embeds of individual messages | B | 4 | MENU, FLUX_IN, HTTP_IN, STORE | Message MENU "Hide media" (instead of hover button) injects a local MESSAGE_UPDATE without attachments/embeds/stickers; originals kept in STORE so "Show media" can restore; re-applied to history via HTTP_IN. No "Media hidden" placeholder. |
| IrcColors (`ircColors`) | Unique per-user username colours | B | 4 | PAINT, STORE, SETTINGS | Hash user id to colour and paint author name runs. Requires PAINT to reach author-name runs (exists for message text). **Partial (ui/message_header.cpp, 2.0.101989):** no painting needed, `header_author_name`'s argument 4 is the name's colour. The member list is not done. |
| OpenInApp (`openInApp`) | Open Spotify/Steam/Epic/Tidal/iTunes links in apps | B | 4 | MENU, NATIVE | Message MENU "Open in app" + NATIVE protocol URL. PARTIAL: intercepting normal link clicks (the plugin's main behaviour) needs LOGIC_HOOK. |
| SendTimestamps (`sendTimestamps`) | Turn `hh:mm` text into Discord timestamps | B | 4 | HTTP_OUT | Text-shortcut part maps 1:1 to an outgoing content rewrite; timestamp picker chat-bar button lost. |
| SpotifyCrack (`spotifyCrack`) | No Spotify auto-pause in VC, free listen-along | B | 4 | HTTP_OUT, HTTP_IN, SETTINGS | Block Phoenix's Spotify pause call (HTTP_OUT, if it goes through Phoenix's HTTP stack), spoof product=premium in the Spotify profile response (HTTP_IN). PARTIAL: keep-activity-on-idle needs LOGIC_HOOK. |
| Dearrow (`dearrow`) | De-clickbait YouTube embed titles and thumbnails | B | 3 | FLUX_IN, HTTP_IN, NATIVE, STORE | Rewrite embed title/thumbnail from DeArrow API (NATIVE fetch), applied via injected MESSAGE_UPDATE after the async lookup. Per-embed toggle button lost; external thumbnail URL may not load if Phoenix only loads proxied media. |
| FakeProfileThemes (`fakeProfileThemes`) | Profile theme colours via invisible bio encoding | B | 3 | HTTP_IN, SETTINGS, NATIVE | Decode 3y3 colours from bio in GET /users/:id/profile and set theme_colors. Encoder UI lost (settings + clipboard). Depends on Phoenix rendering themes for non-Nitro users. |
| GifProviderSwitcher (`gifProviderSwitcher`) | Use Tenor or Giphy instead of Klipy | B | 3 | HTTP_IN, HTTP_OUT, NATIVE, SETTINGS | Replace /gifs/search, /gifs/trending, /gifs/suggest responses with NATIVE-fetched Tenor/Giphy results shaped like Discord's; HTTP_IN must support async full-body replacement. In-picker provider selector lost. |
| MemberCount (`memberCount`) | Online, total and in-voice member counts | B | 3 | MENU, STORE, NATIVE | Guild MENU "Member counts" toast from STORE (member_count, online counts from GUILD_MEMBER_LIST_UPDATE, voice states) instead of always-visible counters. |
| ReplaceGoogleSearch (`replaceGoogleSearch`) | Search selected text with other engines | B | 3 | MENU, NATIVE, SETTINGS | The message menu says “Search Full Message” before it opens a provider. Phoenix supplies the whole message without a selection range. |
| ReviewDB (`reviewDB`) | User reviews on profiles | B | 3 | MENU, NATIVE, SETTINGS | User MENU "Show reviews" fetches the ReviewDB API (NATIVE) and shows top reviews in a toast or opens the web page. PARTIAL: writing reviews needs OAuth (REST_CALL) and text input. |
| ShikiCodeblocks (`shikiCodeblocks.desktop`) | VS Code-style syntax highlighting in codeblocks | B | 3 | PAINT, NATIVE, SETTINGS | Highlight tokens via PAINT recolour of codeblock runs (needs a native highlighter, e.g. tree-sitter/syntect). Copy button, theme background and language header lost. Skip if Phoenix already highlights well. |
| SpotifyShareCommands (`spotifyShareCommands`) | Share current Spotify track/album/artist via command | B | 3 | HTTP_OUT, STORE | Text trigger rewritten into the track link; current track from own Spotify activity (SESSIONS_REPLACE/presence) in STORE. |
| UserMessagesPronouns (`userMessagesPronouns`) | Pronouns next to names in chat | B | 3 | HTTP_IN, FLUX_IN, STORE | Pronouns from observed profile fetches; append to displayed name in message author objects. Only users whose profile Phoenix has fetched. |
| UserVoiceShow (`userVoiceShow`) | Show which voice channel a user is in | B | 3 | FLUX_IN, STORE, MENU, NATIVE | Voice states (READY/VOICE_STATE_UPDATE) in STORE; user MENU "Which voice channel?" toast (+ join via ACTION later) instead of an always-visible indicator. |
| VoiceDownload (`voiceDownload`) | Download voice messages | B | 3 | MENU, NATIVE | Message MENU item + NATIVE download/open URL. |
| DirectFileDownload (`directFileDownload.desktop`) | Download attachments directly instead of via browser | B | 2 | MENU, NATIVE | Message MENU "Download" + NATIVE file write. Phoenix may already download natively. |
| MessageLatency (`messageLatency`) | Indicator for messages that took long to send | B | 2 | FLUX_IN, PAINT, SETTINGS | Compute delta from nonce vs id snowflake; tint the message text instead of an icon. |
| MutualGroupDMs (`mutualGroupDMs`) | Show mutual group DMs with a user | B | 2 | MENU, STORE, NATIVE | User MENU item listing mutual group DMs (from STORE private channels) in a toast instead of a profile tab. |
| ServerInfo (`serverInfo`) | View server info | B | 2 | MENU, STORE, NATIVE | Guild MENU "Copy server info" (owner, created, counts, features) to clipboard/toast instead of a modal. |
| ShowConnections (`showConnections`) | Connected accounts in profile popout | B | 2 | HTTP_IN, STORE, MENU, NATIVE | connected_accounts from observed profile fetches; user MENU "Connections" toast / open profile URLs instead of icons in the popout. |
| ShowTimeoutDuration (`showTimeoutDuration`) | Remaining timeout duration of a user | B | 2 | MENU, STORE, NATIVE | communication_disabled_until from member objects in STORE; user MENU "Timeout remaining" toast instead of tooltip/inline text. |

## Tier C: needs a new primitive (42)

| Plugin (folder) | What it does | Tier | val | Primitives | Notes |
|---|---|---|---|---|---|
| Experiments (`experiments`) | Unlock experiments and developer-only features | C | 6 | EXPERIMENTS | Phoenix experiments panel exists (ids 22-24) but gate not found; needs an experiments override / static patch primitive. |
| PinDMs (`pinDms`) | Pin DMs to the top of the DM list | C | 6 | LOGIC_HOOK, MENU, STORE | DM list ordering is client-side; MENU for pin/unpin exists (channel menu) but reordering needs a hook. (Spoofing last_message_id would break unread state.) |
| ReadAllNotificationsButton (`readAllNotificationsButton`) | Mark all servers read with one click | C | 6 | REST_CALL, MENU, STORE | Guild MENU "Read all" building POST /read-states/ack-bulk from STORE unread state; needs plugin-originated REST (or ACTION if Phoenix has one). |
| ClientTheme (`clientTheme`) | Custom accent colour for the client theme | C | 5 | PHX_SETTINGS | No CSS. Phoenix has settings keys desktop.appearance.custom_theme / gradient_preset; needs a primitive to write Phoenix settings. |
| MessageLinkEmbeds (`messageLinkEmbeds`) | Preview messages linked by URL | C | 5 | REST_CALL, FLUX_IN, STORE | Fetch linked message (REST_CALL) and inject a rich embed into the message via FLUX_IN. B if limited to messages already in STORE. |
| NewGuildSettings (`newGuildSettings`) | Auto-mute and preset settings for newly joined servers | C | 5 | REST_CALL, FLUX_IN, MENU, SETTINGS | Detect join via GUILD_CREATE, then PATCH /users/@me/guilds/:id/settings (plugin-originated REST). |
| QuickReply (`quickReply`) | Ctrl+Up/Down to reply/edit messages | C | 5 | INPUT, ACTION | Keybinds + starting reply/edit. |
| VoiceMessages (`voiceMessages`) | Record and send voice messages | C | 5 | REST_CALL, NATIVE, MENU | Needs mic capture (NATIVE), waveform/ogg encode, plugin-originated upload + message with flags 8192. Start/stop via MENU toggle. |
| VolumeBooster (`volumeBooster`) | User/stream volume above 200% | C | 5 | AUDIO | Media engine gain control. |
| AlwaysTrust (`alwaysTrust`) | Skip untrusted-domain and suspicious-file warning popups | C | 4 | LOGIC_HOOK | Client-side link-trust check; needs a native hook on Phoenix's masked-link/trust gate. |
| BetterSessions (`betterSessions`) | Name sessions, exact timestamps, notify on new logins | C | 4 | REST_CALL, NATIVE, STORE, SETTINGS | Background polling of /auth/sessions needs plugin-originated REST; notification via NATIVE. Session naming UI lost (settings map). |
| ExpressionManager (`expressionManager`) | Clone, edit, delete emojis and stickers | C | 4 | MENU_EXT, REST_CALL, NATIVE | Expression-picker menu + authenticated emoji/sticker create/delete. |
| JumpToTop (`jumpToTop`) | Jump to the first message in a channel | C | 4 | ACTION, MENU | Channel MENU item plus navigation to message id 0; needs a native nav action. |
| MessageClickActions (`messageClickActions`) | Double-click edit/reply, backspace-click delete | C | 4 | INPUT, ACTION, REST_CALL | Needs mouse/key hooks and triggering reply/edit/delete. |
| NotificationVolume (`notificationVolume`) | Separate volume for notification sounds | C | 4 | AUDIO | Needs control over Phoenix's sound playback volume. **Partial (native.cpp, 2.0.101989):** hooks the app audio thread's player `0x9b7c214` (sounds.rs; volume f32 in xmm3, 4 stack args) and scales the volume; it plays the notification, voice (mute/unmute/PTT, join/leave) and other bundled sounds. A pre-hook on `0x9b7cc9d` scales the call ring in place (`0x9b7cd40` sends its own command, tag 0, volume at `+0x18`, straight to the sound thread). The sound thread `0x9a586b1` plays both through `0x9b7d674` (one-shot) and `0x9b7bafc` (looped); those are not hooked, as a sound would be scaled twice there, and soundboard sounds, previews and a stage's waiting music, which end there too, keep their volume. |
| WhoReacted (`whoReacted`) | Show who reacted to a message | C | 4 | REST_CALL, MENU, NATIVE | Avatars UI impossible; Message MENU "Who reacted" listing via GET reactions in a toast. |
| DisableCallIdle (`disableCallIdle`) | Stop auto-leave of idle DM calls / AFK move | C | 3 | LOGIC_HOOK | Client-side idle timer in Phoenix voice code. **Partial (native.cpp, 2.0.101989):** the call idle handler `0xc4e1f70` ("call_idle_disconnect") leaves the call only when the experiment `2026-10-camp-in-dm` (accessor `0xc796890`, rax:rdx) answers 1; its `cmp rax, 1` at `0xc4e2197` gets immediate 0x7f while the plugin is on (bucket 1's outcome). Not #212's evaluator: this experiment has its own location-keyed lookup. AFK channel move: not located. |
| FixImagesQuality (`fixImagesQuality`) | Load images at original resolution | C | 3 | LOGIC_HOOK | Image size params are chosen by Phoenix's media loader, not in message JSON. |
| KeepCurrentChannel (`keepCurrentChannel`) | Restore last channel after reload or account switch | C | 3 | ACTION, STORE | Needs a nav action (nav::* actions exist in Phoenix). |
| NoSystemBadge (`noSystemBadge.discordDesktop`) | Disable taskbar/tray unread badge | C | 3 | LOGIC_HOOK | Needs a hook on Phoenix's taskbar overlay / tray badge calls. |
| QuickMention (`quickMention`) | Mention button on messages | C | 3 | COMPOSER, MENU | Message MENU "Mention" exists, but inserting into the chat input needs COMPOSER. |
| StreamerModeOnStream (`streamerModeOnStream`) | Enable streamer mode when you go live | C | 3 | ACTION, GW_OUT | Detect own stream via outgoing op 18 (GW_OUT); toggling streamer mode needs ACTION/PHX_SETTINGS. |
| UnsuppressEmbeds (`unsuppressEmbeds`) | Unsuppress embeds on messages | C | 3 | REST_CALL, MENU | Message MENU + PATCH message flags. |
| VoiceChatDoubleClick (`vcDoubleClick`) | Join voice channels by double click | C | 3 | INPUT | Click handling on channel list. **Partial (ui/channel_click.cpp, 2.0.101989):** a click on a channel row runs `0x3c14e66` (window, app, row, event); plugins' `onChannelClick` can prevent it. The invite part is not done. |
| AddAttachments (`addAttachments`) | Add new attachments while editing a message | C | 2 | REST_CALL, MENU, NATIVE | Needs plugin-originated authenticated upload + PATCH message; NATIVE file-open dialog; trigger via message MENU instead of composer button. |
| BetterRoleContext (`betterRoleContext`) | Role right-click: copy colour, edit role, view icon | C | 2 | MENU_EXT, NATIVE | Needs a role context menu (only message/user/channel/guild planned). |
| BiggerStreamPreview (`biggerStreamPreview`) | View stream preview image enlarged | C | 2 | MENU_EXT, MENU, REST_CALL, NATIVE | Needs stream context menu (or user MENU) plus preview URL (GET /streams/:key/preview); open in browser instead of modal. |
| CopyEmojiMarkdown (`copyEmojiMarkdown`) | Copy emoji as <:name:id> markdown | C | 2 | MENU_EXT, NATIVE | Uses the expression-picker context menu. A message-menu variant ("copy emojis of this message") would be B with MENU. |
| FriendInvites (`friendInvites`) | Create/list/revoke friend invites via commands | C | 2 | REST_CALL, HTTP_OUT | Text trigger possible but each action is an authenticated REST call. |
| GifPaste (`gifPaste`) | GIF picker inserts link instead of sending | C | 2 | COMPOSER | Needs to insert text into the chat input. |
| NoPendingCount (`noPendingCount`) | Hide friend request / message request counts | C | 2 | LOGIC_HOOK | Badge counts computed client-side; stripping requests via FLUX_IN would hide the requests themselves. **Partial (native.cpp, 2.0.101989):** hooks the Friends row count `0xcb8f8b0` (A `0xcd867d0`[+8] + B `0xcd8b0c0`[+8]) and the friend + message requests total `0xccecba0`; not yet the Message Requests row badge (`0xcbc2280` returns (requests, spam) in rax:rdx, the row shows on requests + spam), the other friend requests sum `0xcce8fc0` (rax:rdx) or the Nitro offers count. |
| NoUnblockToJump (`noUnblockToJump`) | Jump to blocked users' messages without unblocking | C | 2 | LOGIC_HOOK | Client-side modal guard. |
| PauseInvitesForever (`pauseInvitesForever`) | Pause server invites indefinitely | C | 2 | REST_CALL, MENU | Guild MENU item + PATCH guild features (INVITES_DISABLED). |
| petpet (`petpet`) | Create headpet GIFs from avatars via /petpet | C | 2 | REST_CALL, NATIVE, HTTP_OUT | Text trigger + NATIVE GIF encode, but sending the file needs plugin-originated upload. |
| PreviewMessage (`previewMessage`) | Preview your message before sending | C | 2 | COMPOSER, FLUX_IN | Needs composer contents; then inject a local MESSAGE_CREATE. Text done (`runtime/plugins/previewMessage`). Attachments, possible later work: (A) a native reader for the message box's pending uploads in ui/ui_inject.cpp (name, size, spoiler, is image; found from the composer entity as the draft text is, with a build scan per version), shown as file cards in the preview; (B) A plus images as data: URLs, if a live check shows Phoenix's attachment loader takes them (needs the file bytes from native too). Not done: a per-build reader for a preview only (2026-12-20). |
| RevealAllSpoilers (`revealAllSpoilers`) | Ctrl-click reveals all spoilers | C | 2 | INPUT | Click modifier hook. **Partial (ui/spoilers.cpp, 2.0.101989):** Phoenix's lookup of opened spoilers also says yes for messages a plugin opened. Images and files are not done. |
| ValidReply (`validReply`) | Fix "Message could not be loaded" replies | C | 2 | REST_CALL, FLUX_IN | Fetch missing referenced message and inject. May be unnecessary on Phoenix. |
| ValidUser (`validUser`) | Fix @unknown-user mentions | C | 2 | REST_CALL, FLUX_IN | Fetch unknown users and inject. May be unnecessary on Phoenix. |
| NoF1 (`noF1`) | Disable F1 help keybind | C | 1 | INPUT | Needs keybind interception. |
| PermissionFreeWill (`permissionFreeWill`) | Remove client-side permission lockout guards | C | 1 | LOGIC_HOOK | Guards are in Phoenix's guild settings UI logic. |
| SecretRingToneEnabler (`secretRingTone`) | Always play the secret ringtone | C | 1 | AUDIO | Sound selection in Phoenix. **Partial (native.cpp, 2.0.101989):** the ring's pick `0x9b7cd40` rolls 1 in 1000 for a secret ring; while the plugin is on, the `jae` at `0x9b7d045` goes to the next instruction (rel8 4c -> 00) and, for onlySnow, the `and rax, rcx` at `0x9b7d051` is a `mov` (21 -> 89; an `or` would leave random bits in the name's length). The pick is kept per sound pack (`0x9910448`). |
| StickerPaste (`stickerPaste`) | Sticker picker inserts instead of sending | C | 1 | COMPOSER | Needs chat input insertion. **Partial (ui/composer_sticker.cpp, 2.0.101989):** Phoenix has the check Vencord patches, `0x79b2ccc` (core, channel, source, text, len); for source 0 (the picker) plugins' `stickerToDraft` can turn "send" into "the message box". |

## Tier D: impossible / meaningless (87)

| Plugin (folder) | What it does | Tier | val | Primitives | Notes |
|---|---|---|---|---|---|
| NoTrack (`_core/noTrack.ts`) | Blocks analytics/science, metrics and Sentry | D | 9 | HTTP_OUT | internal (required in Vencord). Behaviour is fully portable (A-grade): HTTP_OUT block of /science, /metrics, Sentry hosts. Recommend shipping as a Cinder core feature; Cinder already kills Phoenix crash reports via patch. |
| ImageZoom (`imageZoom`) | Magnifier lens for images | D | 5 | UI_INJECT | Image viewer UI. |
| SpotifyControls (`spotifyControls`) | Spotify player above the account panel | D | 5 | UI_INJECT | New UI panel. |
| BetterFolders (`betterFolders`) | Server folders in a dedicated sidebar | D | 4 | UI_INJECT | Layout change. |
| CallTimer (`callTimer`) | Timer showing call duration | D | 4 | UI_INJECT | New UI element. |
| TypingIndicator (`typingIndicator`) | Typing indicator on channel list entries | D | 4 | UI_INJECT | Channel list UI. |
| AlwaysAnimate (`alwaysAnimate`) | Animate avatars, banners, emojis, role icons always | D | 3 | UI_INJECT | Render-only (animation gating in components). Maybe a Phoenix setting exists; then PHX_SETTINGS. |
| CharacterCounter (`characterCounter`) | Character counter in chat input | D | 3 | UI_INJECT | Composer UI. |
| PictureInPicture (`pictureInPicture`) | Picture-in-picture for videos | D | 3 | UI_INJECT | Video player UI. |
| ShowHiddenThings (`showHiddenThings`) | Show mod-only UI (timeouts, mod view, invites paused) | D | 3 | UI_INJECT | Render conditions in UI. |
| AccountPanelServerProfile (`accountPanelServerProfile`) | Right-click account panel opens server profile | D | 2 | UI_INJECT | UI-only (account panel click handler + profile popout). |
| AlwaysExpandRoles (`alwaysExpandRoles`) | Profile popout role list always expanded | D | 2 | UI_INJECT | UI-only. |
| BetterGifPicker (`betterGifPicker`) | GIF picker opens favourites tab by default | D | 2 | UI_INJECT | Picker UI. |
| BetterSearch (`betterSearch`) | Extra search filter autocomplete options | D | 2 | UI_INJECT | Search autocomplete UI. |
| BetterUploadButton (`betterUploadButton`) | Upload button: left-click upload, right-click menu | D | 2 | UI_INJECT | Composer UI. |
| BetterYouTubeEmbeds (`betterYoutubeEmbeds.desktop`) | Block ads / bypass blocks in YouTube embeds | D | 2 | - | Electron webFrameMain script injection into the embed iframe; no equivalent in Phoenix. |
| Decor (`decor`) | Custom avatar decorations from Decor service | D | 2 | UI_INJECT | Decorations are external assets; Phoenix renders Discord-CDN decoration ids only. Creation UI is modals. |
| FavoriteEmojiFirst (`favEmojiFirst`) | Favourite emojis first in autocomplete | D | 2 | UI_INJECT | Autocomplete UI. |
| FullSearchContext (`fullSearchContext`) | Full message menu in search results | D | 2 | - | Patches Discord's own menus; Phoenix decides its search menus. |
| ImplicitRelationships (`implicitRelationships`) | Show implicit relationships in Friends tab | D | 2 | UI_INJECT | Friends tab UI. |
| MentionAvatars (`mentionAvatars`) | Avatars inside mentions | D | 2 | UI_INJECT | Render-only. |
| MoreQuickReactions (`moreQuickReactions`) | More quick reactions in hover bar | D | 2 | UI_INJECT | Hover bar UI. |
| NoMosaic (`noMosaic`) | Disable image mosaic layout | D | 2 | UI_INJECT | Layout. |
| ReplyTimestamp (`replyTimestamp`) | Timestamp on reply previews | D | 2 | UI_INJECT | Render-only. |
| ServerListIndicators (`serverListIndicators`) | Friend/server count in server list | D | 2 | UI_INJECT | New UI element. |
| ShowAllMessageButtons (`showAllMessageButtons`) | Always show all hover-bar buttons | D | 2 | UI_INJECT | Hover bar UI. |
| TypingTweaks (`typingTweaks`) | Avatars and role colours in typing indicator | D | 2 | UI_INJECT | UI-only. |
| USRBG (`usrbg`) | Community banners from USRBG | D | 2 | UI_INJECT | External banner URLs; Phoenix loads banners from Discord CDN hashes. Would need a media URL override. |
| BetterGifAltText (`betterGifAltText`) | Better GIF alt text | D | 1 | UI_INJECT | DOM alt attributes. |
| BetterRoleDot (`betterRoleDot`) | Click role dot to copy colour; dot plus coloured names | D | 1 | UI_INJECT | UI-only. |
| BetterSettings (`betterSettings`) | Faster settings opening, settings sub-menus | D | 1 | UI_INJECT | UI-only. |
| ColorSighted (`colorSighted`) | Remove colourblind status icon shapes | D | 1 | UI_INJECT | Render-only. |
| DontRoundMyTimestamps (`dontRoundMyTimestamps`) | Round relative timestamps down | D | 1 | UI_INJECT | Sets moment.js relativeTimeRounding; Phoenix formats relative times natively (LOGIC_HOOK at most). |
| FixCodeblockGap (`fixCodeblockGap`) | Remove gap under codeblocks | D | 1 | UI_INJECT | Tweaks the markdown codeblock regex (render-side); Phoenix uses its own discord-markdown crate. |
| FixSpotifyEmbeds (`fixSpotifyEmbeds.desktop`) | Lower Spotify embed volume | D | 1 | - | Electron webview/iframe audio. |
| ForceOwnerCrown (`forceOwnerCrown`) | Owner crown even in large servers | D | 1 | UI_INJECT | Render-only. |
| GreetStickerPicker (`greetStickerPicker`) | Choose any greet sticker | D | 1 | UI_INJECT | Picker UI. |
| ImageFilename (`imageFilename`) | Show image filename tooltip | D | 1 | UI_INJECT | UI-only. |
| ImageLink (`imageLink`) | Do not hide image-only links | D | 1 | UI_INJECT | Render logic. |
| LoadingQuotes (`loadingQuotes`) | Custom loading screen quotes | D | 1 | UI_INJECT | Loading screen UI. |
| MutedServersActivityBadge (`mutedServersActivityBadge`) | Activity badge visible on muted servers | D | 1 | UI_INJECT | Server list render condition. |
| NoMaskedUrlPaste (`noMaskedUrlPaste`) | Paste over selection does not make masked link | D | 1 | UI_INJECT | Composer behaviour. |
| NoOnboardingDelay (`noOnboardingDelay`) | Skip onboarding delay animation | D | 1 | UI_INJECT | UI-only. |
| NoServerEmojis (`noServerEmojis`) | Hide server emojis from autocomplete | D | 1 | UI_INJECT | Autocomplete UI. |
| NoTypingAnimation (`noTypingAnimation`) | Disable typing dots animation | D | 1 | UI_INJECT | Render-only. |
| oneko (`oneko`) | Cat follows the mouse | D | 1 | UI_INJECT | Overlay DOM. **Done on Windows (`runtime/plugins/oneko`):** a click-through window of Cinder's own. **And on Linux:** drawn into Discord's window after its own views. |
| PlainFolderIcon (`plainFolderIcon`) | Plain folder icons | D | 1 | UI_INJECT | Render-only. |
| SortFriendRequests (`sortFriendRequests`) | Sort friend requests by date | D | 1 | UI_INJECT | Friends UI. |
| SuperReactionTweaks (`superReactionTweaks`) | Super reaction defaults and playback limit | D | 1 | UI_INJECT | Picker UI and animation. |
| UnlockedAvatarZoom (`unlockedAvatarZoom`) | More zoom in avatar crop tool | D | 1 | UI_INJECT | UI-only. |
| BadgeAPI (`_api/badges`) | Profile badge API (Vencord contributor/donor badges) | D | 0 | - | internal (required). No badge surface in Phoenix; would need UI_INJECT. |
| ChatInputButtonAPI (`_api/chatButtons.ts`) | API for chat input bar buttons | D | 0 | - | internal. Chat bar buttons impossible; Cinder substitutes MENU/SETTINGS toggles. |
| CommandsAPI (`_api/commands.ts`) | Slash command registration API | D | 0 | - | internal. Cinder analogue: HTTP_OUT text triggers (see CustomCommands) or a future CMD primitive. |
| ConcatenatedComponentExtractor (`_core/concatenatedComponentExtractor.tsx`) | Webpack component extraction helper | D | 0 | - | internal (required), webpack-only. |
| ConsoleJanitor (`consoleJanitor`) | Silence console spam | D | 0 | - | JS devtools only. |
| ConsoleShortcuts (`consoleShortcuts`) | Console aliases for Discord internals | D | 0 | - | JS devtools only. |
| ContextMenuAPI (`_api/contextMenu.ts`) | Context menu patching API | D | 0 | - | internal (required). Cinder analogue: MENU. |
| CrashHandler (`crashHandler`) | Recover from renderer crashes | D | 0 | - | React crash recovery; enabled by default in Vencord. |
| DevCompanion (`devCompanion.dev`) | Dev tooling bridge for plugin authors | D | 0 | - | Vencord dev-only. |
| DisableDeepLinks (`noDeepLinks.web`) | Disable web deep-link to app prompts | D | 0 | - | web-only (required on web). |
| DynamicImageModalAPI (`_api/dynamicImageModalApi.ts`) | Image modal size helper | D | 0 | - | internal. Modals impossible. |
| F8Break (`f8break`) | F8 pauses JS when devtools open | D | 0 | - | JS devtools only. |
| FixDiscordCss (`_core/fixDiscordCss.ts`) | Fixes Discord CSS lag | D | 0 | - | internal (required), CSS-only. |
| MemberListDecoratorsAPI (`_api/memberListDecorators`) | Member list decorator API | D | 0 | - | internal. UI_INJECT. |
| MessageAccessoriesAPI (`_api/messageAccessories.ts`) | Message accessory API | D | 0 | - | internal. Accessories impossible; nearest Cinder trick: inject rich embeds via FLUX_IN. |
| MessageDecorationsAPI (`_api/messageDecorations`) | Message decoration (icons next to names) API | D | 0 | - | internal. UI_INJECT; nearest Cinder analogue: PAINT tint. |
| MessageEventsAPI (`_api/messageEvents.ts`) | Pre-send / pre-edit / click message hooks | D | 0 | - | internal. Cinder analogue: HTTP_OUT body rewrite on POST/PATCH messages (click part needs INPUT). |
| MessagePopoverAPI (`_api/messagePopover.ts`) | Message hover-bar button API | D | 0 | - | internal. Cinder analogue: MENU (message). |
| MessageUpdaterAPI (`_api/messageUpdater.ts`) | Force re-render of a message | D | 0 | - | internal. Cinder analogue: FLUX_IN inject MESSAGE_UPDATE. |
| NoDevtoolsWarning (`noDevtoolsWarning`) | Remove console self-XSS warning | D | 0 | - | JS devtools only. |
| NoMiddleClickPaste (`noMiddleClickPaste`) | Disable Linux middle-click paste | D | 0 | - | Linux-only DOM. |
| NoticesAPI (`_api/notices.ts`) | Top-of-app notice banner API | D | 0 | - | internal (required). Cinder analogue: NATIVE toast. |
| ReactErrorDecoder (`reactErrorDecoder`) | Decode minified React errors | D | 0 | - | React-only. |
| ServerListAPI (`_api/serverList.ts`) | Server list element API | D | 0 | - | internal. UI_INJECT. |
| Settings (`_core/settings.tsx`) | Vencord settings UI and debug info | D | 0 | - | internal (required). Cinder has its own SETTINGS page. |
| StartupTimings (`startupTimings`) | Startup timing stats | D | 0 | - | Electron/React dev info. |
| SupportHelper (`_core/supportHelper.tsx`) | Vencord support channel helpers | D | 0 | - | internal (required). |
| ThemeAttributes (`themeAttributes`) | data- attributes for CSS themes | D | 0 | - | CSS-only. |
| UserSettingsAPI (`_api/userSettings.ts`) | Exposes Discord UserSettings internals | D | 0 | - | internal. Phoenix settings keys would be PHX_SETTINGS. |
| VencordToolbox (`vencordToolbox`) | Vencord quick-actions titlebar button | D | 0 | - | Vencord-internal UI. |
| VesktopPatches (`_core/vesktopPatches.vesktop.tsx`) | Vesktop-specific patches | D | 0 | - | internal (required), Vesktop-only. |
| WebContextMenus (`webContextMenus.web`) | Re-add context menus missing on web | D | 0 | - | web-only (default on). |
| WebKeybinds (`webKeybinds.web`) | Re-add keybinds missing on web | D | 0 | - | web-only (default on). |
| WebPWA (`webPWA.browser`) | Make Discord web installable as PWA | D | 0 | - | browser-only (default on). |
| WebRichPresence (arRPC) (`arRPC.web`) | Rich presence bridge for Discord web | D | 0 | - | web-only. |
| WebScreenShare (`webScreenShare.browser`) | Screen share options menu for web | D | 0 | - | browser-only (default on). |
| WebScreenShareFixes (`webScreenShareFixes.web`) | Remove web screenshare bitrate cap | D | 0 | - | web-only (default on). |

## Primitive demand

Existing/planned primitives: number of A+B plugins that need each one (a plugin counts once per primitive).

| Primitive | A+B plugins | A | B | Plugins |
|---|---|---|---|---|
| SETTINGS | 36 | 9 | 27 | MessageLogger, FakeNitro, NoBlockedMessages, SilentTyping, Translate, RelationshipNotifier, CustomRPC, NoReplyMention, ShowMeYourName, SilentMessageToggle, TextReplace, VcNarrator, AnonymiseFileNames, EditUsers, IgnoreActivities, MusicRichPresence, OnePingPerDM, PlatformIndicators, ReverseImageSearch, RoleColorEverywhere, ViewIcons, AutoDNDWhilePlaying, BlurNSFW, CustomCommands, CustomIdle, GameActivityToggle, IrcColors, SpotifyCrack, FakeProfileThemes, GifProviderSwitcher, ReplaceGoogleSearch, ReviewDB, ShikiCodeblocks, XSOverlay, MessageLatency, OverrideForumDefaults |
| STORE | 28 | 4 | 24 | MessageLogger, FakeNitro, NoBlockedMessages, RelationshipNotifier, ShowHiddenChannels, NoReplyMention, ShowMeYourName, VcNarrator, EditUsers, OnePingPerDM, PermissionsViewer, PlatformIndicators, RoleColorEverywhere, ViewIcons, ViewRaw, BlurNSFW, HideMedia, IrcColors, Dearrow, MemberCount, SpotifyShareCommands, UserMessagesPronouns, UserVoiceShow, XSOverlay, MutualGroupDMs, ServerInfo, ShowConnections, ShowTimeoutDuration |
| NATIVE | 27 | 5 | 22 | Translate, ClearURLs, RelationshipNotifier, VcNarrator, MusicRichPresence, PermissionsViewer, ReverseImageSearch, ViewIcons, ViewRaw, CopyFileContents, OpenInApp, CopyUserURLs, Dearrow, FakeProfileThemes, GifProviderSwitcher, MemberCount, ReplaceGoogleSearch, ReviewDB, ShikiCodeblocks, UserVoiceShow, VoiceDownload, XSOverlay, DirectFileDownload, MutualGroupDMs, ServerInfo, ShowConnections, ShowTimeoutDuration |
| FLUX_IN | 22 | 7 | 15 | MessageLogger, FakeNitro, NoBlockedMessages, Translate, RelationshipNotifier, ShowHiddenChannels, ShowMeYourName, VcNarrator, EditUsers, OnePingPerDM, PlatformIndicators, BlurNSFW, CustomCommands, HideMedia, Dearrow, iLoveSpam, Unindent, UserMessagesPronouns, UserVoiceShow, XSOverlay, MessageLatency, OverrideForumDefaults |
| MENU | 22 | 2 | 20 | MessageLogger, SilentTyping, Translate, SilentMessageToggle, PermissionsViewer, ReverseImageSearch, ViewIcons, ViewRaw, CopyFileContents, HideMedia, OpenInApp, CopyUserURLs, MemberCount, ReplaceGoogleSearch, ReviewDB, UserVoiceShow, VoiceDownload, DirectFileDownload, MutualGroupDMs, ServerInfo, ShowConnections, ShowTimeoutDuration |
| HTTP_IN | 19 | 5 | 14 | MessageLogger, FakeNitro, NoBlockedMessages, ShowHiddenChannels, ShowMeYourName, EditUsers, ViewIcons, BlurNSFW, HideMedia, NoProfileThemes, SpotifyCrack, Dearrow, FakeProfileThemes, GifProviderSwitcher, iLoveSpam, Unindent, UserMessagesPronouns, OverrideForumDefaults, ShowConnections |
| HTTP_OUT | 17 | 6 | 11 | FakeNitro, SilentTyping, Translate, ClearURLs, RelationshipNotifier, ShowHiddenChannels, NoReplyMention, SilentMessageToggle, TextReplace, AnonymiseFileNames, OnePingPerDM, CustomCommands, SendTimestamps, SpotifyCrack, GifProviderSwitcher, SpotifyShareCommands, Unindent |
| GW_OUT | 8 | 2 | 6 | ShowHiddenChannels, CustomRPC, VcNarrator, IgnoreActivities, MusicRichPresence, AutoDNDWhilePlaying, CustomIdle, GameActivityToggle |
| PAINT | 7 | 0 | 7 | MessageLogger, ShowHiddenChannels, PlatformIndicators, RoleColorEverywhere, IrcColors, ShikiCodeblocks, MessageLatency |

Also: NoTrack (internal, A-grade) needs HTTP_OUT.

New primitives: number of C plugins that name each one, and the value they would unlock.

| New primitive | C plugins | Sum of val | Plugins | B rows that need it for a full port (PARTIAL) |
|---|---|---|---|---|
| REST_CALL | 16 | 54 | ReadAllNotificationsButton, MessageLinkEmbeds, NewGuildSettings, VoiceMessages, BetterSessions, ExpressionManager, MessageClickActions, WhoReacted, UnsuppressEmbeds, AddAttachments, BiggerStreamPreview, FriendInvites, PauseInvitesForever, petpet, ValidReply, ValidUser | AutoDNDWhilePlaying, CustomRPC, GameActivityToggle, MusicRichPresence, ReviewDB |
| LOGIC_HOOK | 8 | 24 | PinDMs, AlwaysTrust, DisableCallIdle, FixImagesQuality, NoSystemBadge, NoPendingCount, NoUnblockToJump, PermissionFreeWill | CustomIdle, FakeNitro, OpenInApp, SpotifyCrack |
| ACTION | 5 | 19 | QuickReply, JumpToTop, MessageClickActions, KeepCurrentChannel, StreamerModeOnStream | AutoDNDWhilePlaying, GameActivityToggle |
| INPUT | 5 | 15 | QuickReply, MessageClickActions, VoiceChatDoubleClick, RevealAllSpoilers, NoF1 | - |
| COMPOSER | 4 | 8 | QuickMention, GifPaste, PreviewMessage, StickerPaste | - |
| MENU_EXT | 4 | 10 | ExpressionManager, BetterRoleContext, BiggerStreamPreview, CopyEmojiMarkdown | - |
| AUDIO | 3 | 10 | VolumeBooster, NotificationVolume, SecretRingToneEnabler | - |
| EXPERIMENTS | 1 | 6 | Experiments | - |
| PHX_SETTINGS | 1 | 5 | ClientTheme | FakeNitro |

UI_INJECT (future GPUI render hooks) would unlock 46 UI-only D plugins; the most valuable: ImageZoom (5), SpotifyControls (5), BetterFolders (4), CallTimer (4), TypingIndicator (4), AlwaysAnimate (3), CharacterCounter (3), PictureInPicture (3), ShowHiddenThings (3), AccountPanelServerProfile (2).

Build-order takeaway: SETTINGS (36) and NATIVE (27) are near-universal. STORE (28) is the most demanded planned primitive: it backs every name/permission/relationship/voice-state lookup. Then FLUX_IN (22), MENU (22, mostly the planned user/channel/guild menus), HTTP_IN (19, the history-side twin of every FLUX_IN rewrite) and HTTP_OUT (17). GW_OUT unlocks the whole presence group (CustomRPC, IgnoreActivities, MusicRichPresence, AutoDND, GameActivityToggle, CustomIdle). Of the new ones, REST_CALL unlocks the most plugins but is the one most at odds with the design rule of not originating sends; ACTION, PHX_SETTINGS and EXPERIMENTS are already planned and so cheaper; LOGIC_HOOK is per-feature patches through the existing patcher.

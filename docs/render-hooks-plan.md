# Render hooks: a plan for the plugins blocked on drawing

Static research, 2026-12-18. Nothing here was built or run. Builds: Windows 2.0.101321 (addresses
below are its RVAs unless marked 101652) and 2.0.101652 (`_ref/phoenix-2.0.101652`). Confidence tags:

- **[live]** checked live by earlier work (cited doc or source file)
- **[static]** read from code or the binary for this plan
- **[guess]** inferred, not checked

## TL;DR

- The render work that matters most sits in 14 rows of PROGRESS.md (listed after group G):
  12 ⚠️ partials (tooltips, hover cards, clickable avatars, profile badges, colours on more
  surfaces, code block backgrounds, typing rows) and 2 ⌛ (ImplicitRelationships, PictureInPicture).
  ImplicitRelationships has since become ⚠️ with its list in the plugin's settings; the Friends-page
  section is still render work.
  So the best return is to extend what already works (paint-time recolour, element sites, redraws),
  not to chase the ❌ list.
- New static finding: Phoenix's gpui keeps the **element id stack** at `Window+0x39d0`
  (`SmallVec<[ElementId; 32]>`, 0x28-byte entries, capacity/length word at `Window+0x3ed0`), the same
  offset on 101321 and 101652. *If* it is filled while painting (upstream gpui does that; unverified
  here, one live log decides it), reading it inside the paint hooks Cinder already has would tell each
  paint *which element* it belongs to (`member-row`, `typing-dots`, a view's type name...) and turn
  today's text-and-colour heuristics into selectors.
- Second finding: the binary names 1218 gpui views by Rust type (`gpui::view::ViewElement<...>`),
  286 of them entity views such as `ChannelRowView`, `MemberListView`, `TypingIndicator`,
  `FriendsSidebar`, `RailFolderTileView`, `VideoView`. The type names lead to per-type functions,
  which could become a generic "site by view type". Only the first link of that chain is verified.
- Recommended order: (1) more element sites with wrap (input), hide and replace modes, on the
  live-checked `ui_inject` mechanism (8 of the 14 rows), (2) redraw of cached views (`App::notify`
  on Windows, then the right entity), (3) element id path plus scoped paint. Step 3's diagnostic (log
  the id path at text paint) costs almost nothing and can ride along in step 1's first live session.

## 1. How Cinder draws into Phoenix today

| # | Mechanism | Where | What it does | Can | Cannot |
|---|---|---|---|---|---|
| 1 | Paint-time text recolour | `plugins/messageLogger/render.cpp`, installed in `core/vpcore.cpp` (symbols `text_paint`, `wrapped_line_paint`, `shaped_line_paint`, `shaped_line_paint_runs`, `rich_text_glyph_runs`); Linux: the `paint_line` hook of `core/inline_icons.cpp`, which draws the line with a recoloured copy of its runs | Pre-hooks gpui's text paints and rewrites the colours of the decoration runs (0x5c bytes, colour at +0x4c) before they are drawn. Picks what to change from the text and its colour: invisible markers (MessageLogger), `"@Name"` in the mention colour, grey role headers, `"... typing..."`, Shiki token colours. Also shrinks a cached LineLayout (the small "(edited)") | Recolour or dim any text run; resize glyphs of one cached layout [live] | Know which element a text belongs to (everything is a heuristic); touch backgrounds, borders, icons or images; split one run into several; change a view Phoenix does not re-render (see 3.C) |
| 2 | Icons and images inside text | `core/inline_icons.cpp` (`paint_svg`, `paint_image`; Linux `paint_line`); styled names `ui/display_name.cpp` (Windows: `display_name_paint`, `display_name_glyphs`, `paint_glyph`, `paint_glyph_plain`) | A marker (U+2003, VS17+n, U+2009) in text reserves room; at text paint Cinder finds the glyph and paints an SVG or a Cinder-owned `RenderImage` there. A styled display name (gradient, glow) is painted glyph by glyph in a canvas (always in some rows, on hover in DM rows), past text paint: its effect painter is pre-hooked for the name, and the first glyph it paints (gpui's two glyph paints, pre-hooked with a one-TLS-check fast path, or its glyph loop) draws the icons from the painter's glyph list, under the content mask the painter was entered with | Icons after names, typing dots in channel rows, avatars in the typing bar [live]; pictures on Linux checked against a pretend Discord | Tooltips or clicks on the icon (no hitbox); places where Cinder cannot change the text |
| 3 | Text substitution at builders | `ui/message_header.cpp` (`header_time_build` arg 10, `header_author_name`), `ui/member_row.cpp` (MemberRowProps name +0x240, is_owner +0x29e), `ui/dm_row.cpp` (Arc<str> +0x48), `ui/channel_list.cpp` (`label_new`, sidebar item +0x28), `core/smolstr.cpp` (shared `SmolStr::new` filter, ~6400 callers) | Swaps the string a builder is about to show | Decorations as text after names and times [live] | Styling the added part differently; adding elements |
| 4 | Element sites | `ui/ui_inject.cpp` (`rail_item`, `account_panel`, `typing`, `settings_footer`, six chat bar kinds, `message:<id>`), `ui/message_top.cpp` (`msg_text_build`, node API keyed element) | Hooks a builder that returns an `AnyElement` through sret and wraps it in a column with the slot's elements (`native_tree_wrap`, built from `native_page.cpp` builders). Clicks, hover and right-click through `ui/click_actions.cpp` (`click_actions_add_press`, `click_actions_wrap_context`) | New interactive elements before or after a known element; chat bar buttons with tooltips [live] | Reach inside an element; hide or replace it; each site is hand-found (a finder plus an ABI check per site) |
| 5 | Per-plugin builder patches | `plugins/*/native.cpp` (`profile_roles_*`, `char_counter_*`, `hover_bar_render`, `reply_quote`, `relative_time_bucket`, `dm_sort_key`...), `ui/role_colors.cpp` (`Div::text_color` post-hook on `voice_name_leaf`) | Changes one argument, flag or constant in one builder | Exactly one behaviour per patch [live] | Anything general |
| 6 | Cinder-built trees | `ui/native_page.cpp`, `ui/modal.cpp` | Whole gpui trees from Phoenix's own builders: settings pages, modals, deferred (z-index) layers painted over Phoenix (SpotifyControls) | Full custom UI in Cinder-owned surfaces [live] | Changing Phoenix's own trees |
| 7 | Themes | `ui/themes.cpp` | Writes the live colour token tables and refreshes (`theme_resolve`, `theme_rebuild_derived`, `app_refresh_windows`) | Recolour everything tied to a token [live] | Per-element styling; the "selectors, layout rules" part of Vencord themes (PROGRESS: Themes ⚠️) |
| 8 | Redraw | `requestRedraw` (message 0x405), `app_refresh_windows`; `ui_app_notify` on Linux and macOS only | Forces a frame | Repaint of views that are not cached | Re-render of cached views: text channel rows were not rebuilt by any of these, nor by `App::notify` on the renderer's entity (docs/research-text-injection.md 3.8) [live] |
| 9 | Per-message paint (Linux) | `platform/linux/grey_images.cpp` (`div_element_paint`, `paint_image`), rules in `ui/grey_rules.h` | The row's wrapper div gets a copy of its element vtable with Cinder's paint, which knows the message while Phoenix paints everything in the row. Meanwhile `paint_image` is told to draw grey, and text runs in the theme's text, muted and link colours turn red | Pictures and text of one message [live] | Name the element a picture belongs to: told by size, corners and place |

## 2. Blocked plugins by the render capability they need

Statuses from PROGRESS.md (grepped, 2026-12-18). A plugin can be in more than one group; the
note says which part of it the group covers.

### A. Recolour or restyle what an element paints (scoped paint) - 10 plugins

| Plugin | Status | Part |
|---|:-:|---|
| RoleColorEverywhere | ⚠️ | reactors list, poll results, message text (colorChatMessages) |
| ShikiCodeblocks | ⚠️ | the code block background (needed for light themes) |
| MessageLogger | ⚠️ | grey pictures of deleted messages on Windows (Linux: row 9 above) |
| TypingTweaks | ⚠️ | role colours on the names inside "A, B, and N others" (one text: needs run splitting) |
| IrcColors | ➖ | author name colour per user |
| BetterRoleDot | ❌ | role dot and coloured name together (plus a click: group B) |
| ColorSighted | ❌ | swap the status mask icons |
| EditUsers | ⌛ | the role colour override (avatars: group F) |
| MentionAvatars | ❌ | avatar image inside the mention text (inline image marker, mechanism 2) |
| LoadingQuotes | ❌ | replace the loading screen's text (string swap) |

### B. Insert, wrap, replace or hide an element, or attach input to one - 19 plugins

| Plugin | Status | Part |
|---|:-:|---|
| ImplicitRelationships | ⚠️ | a section in the Friends page (the list is in its settings for now) |
| PictureInPicture | ⌛ | a button in the video player (and a PiP surface) |
| CallTimer | ⚠️ | the timer in the voice member hover card |
| PlatformIndicators | ⚠️ | profile badges |
| ShowHiddenThings | ⚠️ | mod view entry, invites-paused tooltip in the server list |
| BetterFormatting | ⚠️ | the formatting toolbar above the message box |
| AccountPanelServerProfile | ⚠️ | "Prioritize": replace the panel's left click |
| BadgeAPI | ⚠️ | component badges and onClick |
| FakeProfileThemes | ⚠️ | the profile editor section |
| ViewIcons | ⚠️ | clicking avatars and banners |
| JumpToTop | ⌛ | the button (also needs a jump action) |
| QuickMention | ➖ | a hover bar button |
| RevealAllSpoilers | ➖ | Ctrl+click on a spoiler |
| VoiceChatDoubleClick | ➖ | double-click on channel rows |
| PlainFolderIcon | ❌ | replace the folder's stacked guild icons |
| GreetStickerPicker | ❌ | right-click on the "Wave to say hi!" button |
| ImageFilename | ❌ | tooltip on images |
| BetterFolders | ❌ | a folder sidebar (also layout; the largest item here) |
| BlurNSFW | 🚧 | embeds (#52 covers attachments as spoilers) |

### C. Re-render cached views on demand - 1 plugin directly

| Plugin | Status | Part |
|---|:-:|---|
| TypingIndicator | ⚠️ | text channel rows are built once and never again |

Also makes updates prompt for what already works: UserMessagesPronouns ("at the header's next
redraw"), message decorations, member list decorators, live RoleColorEverywhere toggles, animated
inline icons that stay on their first frame (research-text-injection.md 3.8), and every new hook
in A and B (a recolour only shows when the element is painted again).

### D. Overlay with its own hit regions - 4 plugins

| Plugin | Status | Part |
|---|:-:|---|
| MemberListDecoratorsAPI | ⚠️ | tooltips on decorators (they are inline icons, mechanism 2) |
| PlatformIndicators | ⚠️ | tooltips in the member list and DM rows |
| oneko | ❌ | a sprite over everything that follows the mouse |
| ImageZoom | ❌ | a lens over images (plus wheel input) |

### E. Gate or force animations - 3 plugins

NoTypingAnimation ❌, AlwaysAnimate ❌, BetterSettings ❌ (only its "no open animation" part; the rest
is menus).

### F. Draw an image from another source - 5 plugins

Decor ❌ (decorations), USRBG ❌ (banners), EditUsers ⌛ (avatar and banner from a URL), BadgeAPI ⚠️
(non-CDN badge images), FixImagesQuality ⌛ (original resolution: a URL parameter, not drawing).

### G. A render condition or layout inside one builder - 8 plugins

No general hook here; each is a small per-feature patch in the style of mechanism 5: NoMosaic ❌,
ImageLink ❌, MutedServersActivityBadge ❌, MoreQuickReactions ❌, UnlockedAvatarZoom ❌,
BetterGifPicker ❌, NoPendingCount ⌛, MessageLogger ⚠️ (collapseDeleted).

**The 14 rows this plan is about, across A to G** (RoleColorEverywhere, ShikiCodeblocks, MessageLogger,
TypingTweaks, ImplicitRelationships, PictureInPicture, CallTimer, PlatformIndicators,
ShowHiddenThings, BetterFormatting, AccountPanelServerProfile, BadgeAPI, TypingIndicator,
MemberListDecoratorsAPI).

### Blocked, but not on rendering

So the groups stay honest: these need logic hooks, actions or data, not drawing. AlwaysTrust,
DisableCallIdle, NoSystemBadge, NotificationVolume, SecretRingToneEnabler, StreamerModeOnStream,
OverrideForumDefaults, PermissionFreeWill (logic gates); MusicRichPresence (sending presence);
KeepCurrentChannel and JumpToTop's jump (navigation action); NoOnboardingDelay, NoUnblockToJump,
SuperReactionTweaks (untestable here); BetterGifAltText (accessibility text), BetterSearch,
NoMaskedUrlPaste, SortFriendRequests, GifPaste, StickerPaste (input, picker or list logic);
NoServerEmojis (the `emoji_query` hook from FavoriteEmojiFirst already sees the list); SpotifyControls
(a slider row is a menu item kind); FullSearchContext, BetterRoleContext (menus); PreviewMessage,
VoiceMessages, VolumeBooster, SpotifyCrack, CustomRPC, NoBlockedMessages (data or engine);
ClientTheme (writing Phoenix's custom theme setting; themes.cpp already writes tokens).

## 3. Hook points per capability

### 3.0 Shared finding: the element id stack [static]

gpui computes element identity from a stack of `ElementId`s on the `Window`. Phoenix's fork keeps it at
**`Window+0x39d0`**, a `SmallVec<[ElementId; 32]>`:

- entries are 0x28 bytes: a tag byte at +0 (2 in the push below; guess: the `Name` variant), a
  SharedString/SmolStr-shaped string at +8 (tag byte +8, `0x18` = `&'static str`, pointer +0x10,
  length +0x18), the rest unused for names;
- the capacity word is at `+0x3ed0` (`0x39d0 + 32 * 0x28`): below 0x21 it is also the length and
  the entries are inline; above, the entries are on the heap (pointer `+0x39d0`, length `+0x39d8`).

Evidence: the helper at `0x9bdd880` (101321; 1389 call sites) does `lea rbx, [r9+0x39d0]`,
reads `[r9+0x3ed0]` and compares it with 0x21, builds `{2, 0x18, name ptr, name len}` on the stack and
calls a push (`0x9b926f0`), then calls a closure through its vtable. The code that builds this value occurs exactly once in each
build's `Discord.exe` (101321: inside `0x9bdd880`; 101652: at RVA `0xa943cad`, preceded by the same
`lea rbx, [r9+0x39d0]`, `mov r12, [r9+0x3ed0]`, `cmp r12, 0x21`; its push is `0xa8fd3d0`). So the
offset did not move between the two builds, and the sequence works as an anchor on both.

What the stack holds is a path like Phoenix's own element ids: `member-row`, `rail-home`, `ch-name`,
`typing-dots`, `mosaic-item-hover`, `chat-typing-fade`, plus view type names pushed by the helper above.

Not verified:
- **That the stack is filled while painting.** Upstream gpui pushes an element's id in each of
  request_layout, prepaint and paint, so it should be [guess]. One live log settles it (section 4).
- Which elements push. Only elements with an id do; plain `div()`s without `.id()` are invisible in
  the path.
- Whether the tag value 2 is `Name`.
- The 101321 helper's callers beyond the count.
- macOS and Linux. Their offsets need their own finder (mac-ui-abi.md style), and Linux inlines more.

Element ids also change between builds: `typing-users-dots` (1 occurrence) and `mosaic-item-hover`
(2) are in 101652's `Discord.exe` and absent from 101321's (byte search of both files). Selectors are therefore plugin-facing strings that can go stale, the same
way Vencord's `find` patches can.

### 3.A Scoped paint (recolour, swap, hide what an element paints)

**Idea.** Keep the paint hooks Cinder has. Give each one a cheap "where am I": the id path from 3.0.
Plugins register rules: "under an id path matching X, recolour text / fill / icon to C, swap the SVG for
P, or skip painting". Static ids are `&'static str` (tag 0x18), so a rule can compare the top entries'
string pointers against literal addresses the patcher resolves once. That is a pointer compare per
entry and string compares only on a hit. The rule mask is read without a lock, as `ui_inject.cpp`
already does with `g_hook_slots`.

**Hook points.**

| Primitive | Symbol | State | Gets `Window*`? |
|---|---|---|---|
| text block | `text_paint` | hooked (render.cpp ctx 0) | yes, r8 [live] |
| wrapped / shaped lines | `wrapped_line_paint`, `shaped_line_paint`, `shaped_line_paint_runs`, `rich_text_glyph_runs` | hooked | not in the stub's arguments today; take it from a stack argument [guess] or use the last `Window*` seen by `text_paint` (single main window; popouts would need care) |
| SVG icons | `paint_svg` | found on w/l/m, only *called* today | yes, first argument [live, as callee] |
| images | `paint_image` | found on w/m/l; hooked on Linux (row 9 above), else only called | yes [live, as callee; Linux: with Cinder's own pictures against a pretend Discord] |
| rectangles and backgrounds | `Window::paint_quad` | **not in the map** | yes [guess] |
| text substitution | `smolstr_new` filters (core/smolstr.cpp) | hooked | no (build time, not paint): would need the build-time stack, which 3.0 also gives if read during request_layout [guess] |

Finding `paint_quad` [guess]: it is a non-generic gpui `window.rs` function with very many callers that
pushes a quad primitive into the scene. Candidates: the `window.rs` panic Location anchors used for
`paint_image`'s pattern refs, plus a shape check against the neighbouring `paint_svg`/`paint_image`
(same file, same "push primitive" callee). Not attempted.

**Unblocks.** RoleColorEverywhere's reactors and polls (the reactor row builder `0x35fed30` uses ids
`reactor-name`, `reactor-username`; role-color-research.md (4)), IrcColors (header author name id),
BetterRoleDot (name colour under the role-dot look; `RoleDotLook` is in the strings), ColorSighted
(swap the status mask SVG under the avatar status element; `profile-avatar-status`,
`mana_gpui::components::avatar_status`; which SVG is the mask is a guess), ShikiCodeblocks' background
and MessageLogger's overlay (both need `paint_quad`), TypingTweaks (run splitting: hand gpui a
Cinder-owned run array for the duration of the paint call, restore it after [guess]), LoadingQuotes
(smolstr filter under the splash, `discord_desktop::app::Splash`; whether the quotes go through
`SmolStr::new` at all is unverified), MentionAvatars (an image marker in the mention's text, then
mechanism 2).

An alternative for name colours only: the `member_color` detour (role-color-research.md 4, RAX:RDX
return, needs a thunk) recolours every place Phoenix role-colours a member, at model build time. It
suits IrcColors and EditUsers' colour override, but not text Phoenix paints in its own colour.

**Limits.** A skipped paint leaves the element's space and hitbox (no layout change). A rule shows
only when Phoenix paints the element again, and some views are not re-rendered for a long time (text
channel rows, 3.C). Whether gpui's cached views also replay the last frame's primitives without
calling the paint functions at all is a [guess] from upstream gpui; render.cpp's note that runs are
"painted again from a cached layout" shows paints do run for at least some cached text.

**Robustness.** Offset 0x39d0 held across the only update seen. The paint functions are gpui code;
their finders already survived 101321 to 101652 with the 0x38/0x5c stride checks. Selectors are the
weak part (ids churn, see 3.0).

**Effort.** S for the id path in the existing text hooks. M for `paint_quad`, `paint_svg`/`paint_image`
hooks and the JS rule API.

### 3.B Element sites: insert, wrap, replace, hide, add input

Mechanism 4 is proven. Two extensions:

**B1. More sites, same style [static for the anchors, guess for each ABI].** Every current site is found
from a Discord source file's panic Location plus strings (`native_anchors.py`, e.g. `ui_site_typing`:
`chat/typing.rs`, `TypingUsers`, `typing-row-tree`). Candidate sites, by anchor:

| Surface | For | Anchors to start from |
|---|---|---|
| profile badge row | PlatformIndicators, BadgeAPI | view type `discord_desktop_profile::features_ui::profile_badges::ProfileBadges`, `profile_badges.rs` |
| voice member hover card | CallTimer | `discord-desktop-voice` crate (36 view types); not narrowed |
| hover bar | QuickMention, MoreQuickReactions | `hover_bar_render` (already found, w/m) |
| message box top | BetterFormatting | `composer_render` (already found, w/m) |
| Friends page | ImplicitRelationships | `discord_desktop_friends::ui::friends_sidebar::sidebar::FriendsSidebar` and the friends crate |
| video player | PictureInPicture | `discord_desktop_media_viewer::video::VideoView`; note `discord_desktop_chat::chat::media_pip::CardView` exists, so Phoenix may have a PiP surface of its own [guess] |
| server rail folder | PlainFolderIcon, BetterFolders | `discord_desktop_guild_rail::rail::tile_view::RailFolderTileView` / `RailFolderView`, `mana_gpui::components::stacked_guild_icons::StackedGuildIcons` |
| server list item | ShowHiddenThings (invites paused) | `ui_site_rail_item` (exists) |

Three additions to `decorate()` make B1 serve more than "add before or after":
- **wrap with listeners**: put Phoenix's element in a Div with press, hover and tooltip handlers. This
  is what `click_actions_wrap_context` already does for the account panel's right-click [live]. It
  serves AccountPanelServerProfile, ViewIcons, VoiceChatDoubleClick, RevealAllSpoilers,
  GreetStickerPicker and ImageFilename.
- **hide**: wrap Phoenix's element in a Div styled hidden or zero-sized, so Phoenix's `AnyElement`
  is still owned and dropped by the tree as usual [guess that the native_page style builders can
  express it].
- **replace**: put a Cinder tree in the sret and drop Phoenix's element. No Cinder code drops a
  Phoenix `AnyElement` today and ui-inject-research.md section 8 warns about ownership, so this needs
  Phoenix's own drop for the element and a live check [guess]. Prefer hide plus an inserted element
  where that looks the same.

**B2. Sites by view type (generic, mostly unverified).** 101652's strings name 1218
`gpui::view::ViewElement<T>` types, 286 of them `ViewElement<gpui::app::entity_map::Entity<T>>` (entity
views). Among them: `discord_desktop_channel_list::channel_row_view::ChannelRowView`,
`...::channels::ChannelListView`, `discord_desktop_channel_members_view::dom_list::MemberListView`,
`discord_desktop_chat::chat::typing::TypingIndicator`, `leyline::typing_dots_native::TypingDots`,
`discord_desktop::app::Splash`, the rail and friends views above.

The chain, checked for TypingDots on 101321 [static]:
1. The bare name `leyline::typing_dots_native::TypingDots` (`0x14deacb0`) is loaded by three small
   per-type functions. One of them, `0x8bca360` (1 caller, `0x88ca2f0`), passes `(name, 0x27)` and a
   per-type closure vtable (`0x14deac88`) to the id helper `0x9bdd880` from 3.0. That helper pushes the
   name and calls the closure through `vtable+0x20`. The 0x28-byte result is copied to `*out`.
2. It does so on **one of three branches**. The other two call `0x9bdd0e0` (2778 call sites) and
   `0x9bfadf0` (1389 call sites) with other per-type vtables (`0x14dd0ae8`, `0x14deac60`) and no name.
   A hook on `0x9bdd880` alone would therefore miss components on the other branches.
3. Entity views' names (ChannelRowView, TypingIndicator, RailFolderTileView) each have 8 to 12 code
   references in small per-type helpers (sizes 0x7e to 0x1b7; likely entity lease/update panics). Which
   of them is the render path was not identified.

Not verified: what the closure returns (rendered element, layout or paint), what the 0x28 bytes are,
and whether wrapping or replacing them is safe. Proposal: a patcher table "type name string to its
per-type function(s) and closure vtable(s)" for **only the types a plugin asks for**, plus a slot
`view:<Type>` with the same before / after / replace / hide as B1. These names look like profiler or
debug labels, so a future build could strip them; then B2 falls back to B1.

**Robustness.** B1: as good as today's sites (Location and string anchors held across 101652 after the
`refs` check was added; discord-updates.md). Each new site still needs its ABI checked live. B2:
type names change only when Discord renames a type, but see the stripping risk.

**Effort.** B1: M per surface (finder, ABI, live check); S for the listener wrap (it exists), S to M
for hide and replace in `decorate()` (ownership unchecked). B2: M to L for the first type, then S per type if the shape holds.

### 3.C Re-render cached views

What is known [live, research-text-injection.md 3.8]:
- `App::notify` is `0x9b8e350` on 101321: `(App*, u32, u32)`, the entity key. Per-entity window
  invalidators are the hashmap at `App+0x578`. Hooked once: ids are notified every ~32 ms, and opening
  a server notifies about 100.
- Notifying the list renderer's entity (`self+0x38`), `App::refresh_windows` (`0x9b8b9f0`) and the
  0x405 frame did not rebuild text rows. Their builder `0xffb964e` is reached from `0x8766175` through
  a boxed `dyn Fn`.
- The same on Windows 2.0.102170 (Jan 2027) [live]: `modal_redraw_channels()` tells the list's view
  (`channel_list_row`), and text rows stay as they were. Seen with colours: with a theme turned off, three
  rows kept its red, also after that call.
- Only the mouse over a row, or opening or leaving its channel, had it drawn again. Scrolling did not, nor
  did opening and closing the settings.
- So telling the list does not reach text rows after a theme change, nor for plugins' channel names
  (TypingIndicator makes this very call). The next step is lead 2: note each row's own entity id while it is
  built, and tell every row [guess that this rebuilds them].
- `ui_app_notify` has a finder on Linux (phxpatch.py, `S["ui_app_notify"]`) and macOS
  (mac_ui_symbols.py `ui_app_notify`), not on Windows.

Leads:
1. Port `ui_app_notify` to Windows (the address is known on 101321; anchor it the Linux way).
2. Text rows look like entity views of their own: `ChannelRowView` is an entity view type (B2). Log the
   entity ids of ChannelRowView entities through one of its per-type helpers (10 code refs on 101321,
   e.g. functions `0x4008729`, `0x40088c2`, `0x40263a0`). Then notify the row whose channel is typing
   [guess that this rebuilds the row].
3. Location anchors for the caching code, in the style of `sym_text_paint`:
   `gpui-pre/src\view\discord_cached.rs`, `gpui-pre/src\window\discord_cached_views.rs`,
   `gpui-pre/src\elements\div\discord_cached_views.rs`, `gpui-pre/src\window\discord_invalidation.rs`.
   A per-view "dirty" or Window `refreshing` flag would be the app-wide hammer. The earlier search for
   `refreshing` (Window+0x2b28 was a SmallVec; writes to Window+0x26c0 at `0x9bbf732` and `0x9bc6564`
   are unconfirmed) is in plugin-status.md (TypingIndicator).

**Robustness.** `App::notify` is gpui, stable. Entity ids are runtime values, so no offsets in plugins.
**Effort.** S for the Windows symbol. M to find the right entity per surface. L if the rows turn out to
be cached by Phoenix's virtual list (`mana-gpui ... virtual_list\views.rs`, `runs.rs`), not by gpui.

### 3.D Overlay with hit regions (tooltips on inline icons, free drawing)

Parts that exist: deferred z-index layers painted over Phoenix (native_page.cpp; SpotifyControls),
the gpui window procedure hook (`ui_gpui_wndproc`), `click_hitbox_is_hovered`, and inline_icons.cpp,
which knows the bounds it painted each icon at.

Plan [guess for the details]: inline_icons records `(bounds, slot, tooltip text)` per frame. On mouse
move (the wndproc hook) Cinder hit-tests those rects. A hit shows a tooltip from a Cinder overlay: a
deferred element in an always-present site such as `account_panel`, or a root-level site still to find.
Phoenix's own tooltip components (`mana_gpui ... anchored_tooltip.rs`, `tooltip_trigger.rs`) might be
callable instead; not looked at. oneko is the same overlay plus a timer that requests frames. ImageZoom
also needs wheel input inside the media viewer (`discord_desktop_media_viewer` views) and is L.

**Robustness.** Mostly Cinder code over symbols it already uses. **Effort.** M (tooltips),
L (ImageZoom).

### 3.E Animations

Candidates, all [guess]:
- NoTypingAnimation: replace `leyline::typing_dots_native::TypingDots` with a static Cinder tree (B2),
  or freeze it under its id (`typing-dots`) once A exists.
- Phoenix has a reduced-motion setting (`ACCESSIBILITY_PREFERS_REDUCED_MOTION`, `reduced_motion`,
  `sync_reduced_motion`, `a11y-reduced-motion`). If animations read one getter, overriding that read
  under an id path would freeze a subtree. Not checked whether typing dots honour it.
- AlwaysAnimate: avatars animate on hover, decided in `mana_gpui::components::avatar` (`avatar.rs`).
  Find the hover flag passed to the animated variant. The user settings `animate_emoji`,
  `gif_auto_play` and `animate_stickers` gate the rest. A read-side override is fine; Cinder must never
  write synced settings.
- Animation primitives: the type name `gpui::elements::animation::AnimationElement<Div>` exists (one
  code ref on 101321, in the small function `0x1156ce55`, likely a cold panic path like the
  TypingDots one, so only a starting point), `mana_gpui::components::motion::looping::Looped`, Lottie
  and Rive components.

**Effort.** M to L. Value: low.

### 3.F Images from another source

Two routes:
1. **Paint-time substitution [guess].** Under a selector (avatar, banner, badge or decoration
   element), have the `paint_image` hook draw a Cinder-owned `RenderImage` (inline_icons.cpp already
   paints those) instead of Phoenix's. Cinder fetches and decodes the external image itself.
2. **Host allowlist [guess].** 101321's `.rdata` has the host list `cdn.discordapp.com`,
   `media.discordapp.net` (`0x1722ef98`, one pointer at `0x1722efc0`, used by code at `0xfd49db1` in
   function `0xfd49d22`). Another list adds `data:`, `blob:`, `cdn.discord.com`, `images-ext`, tenor
   hosts. One of these is probably what refuses non-Discord image hosts (BadgeAPI's "images on other
   hosts" note). Widening it is a one-function logic hook, but then Phoenix itself fetches from
   external hosts. That exposes the user's IP to them, as Vencord's Decor and USRBG do.

FixImagesQuality is a different problem: the media URL builder's size parameters. Not located.

**Robustness.** Route 1 inherits 3.A's. Route 2 depends on one function. **Effort.** M (route 1, after
3.A), S to M (route 2, unknown side effects).

### 3.G Per-feature conditions (no general hook)

Leads only, each S to M through `NativePatch`:
- MoreQuickReactions: the count inside `hover_bar_render`.
- NoMosaic: `MosaicImageComponentForMessageAttach`, `mana_gpui ... media\layout_image.rs`.
- MutedServersActivityBadge: inside the `rail_item` site's builder.
- ImageLink: markup and embed code, not located.
- UnlockedAvatarZoom: a constant in the crop tool.
- BetterGifPicker: the picker's initial tab.
- NoPendingCount: the badge count.
- MessageLogger collapseDeleted: the message list.

## 4. Recommended order

Ranked by rows freed (of the 14) per unit of work, preferring mechanisms already checked live. Counted against
the tables in section 2: element sites (B) hold 8 of the 14 rows on a live-checked mechanism;
redraws (C) free 1 directly but every other hook needs them; scoped paint (A) frees about one
row (RoleColorEverywhere's reactors and polls) with its cheap first step, and needs the unlocated
`paint_quad` or run splitting for the other three.

**1. More element sites, with wrap (input), hide and replace modes (3.B1). S for the listener wrap,
then M per surface.**
- Frees, surface by surface, the largest group (8): AccountPanelServerProfile (a left click on the
  existing `account_panel` site), ShowHiddenThings (tooltip on the existing `rail_item` site),
  BetterFormatting (`composer_render` is already found), PlatformIndicators and BadgeAPI (profile
  badges), CallTimer (voice hover card), ImplicitRelationships (Friends page), PictureInPicture (video
  player). Also: QuickMention, ViewIcons, PlainFolderIcon, VoiceChatDoubleClick, RevealAllSpoilers.
- First step: add a `wrap` mode to `decorate()` in `ui/ui_inject.cpp`, built on
  `click_actions_wrap_context`, and prove it on the existing `account_panel` site:
  AccountPanelServerProfile's "Prioritize" becomes a left-click listener on the wrapped panel. Then
  the profile badge row as the first new site (two rows), anchored on `profile_badges.rs` /
  `ProfileBadges`. Hide and replace come after a live check of who drops Phoenix's element.
- Free diagnostic in the same live session: step 3's id-path log (below), so step 3 starts from data.
- On the side, before any B2 work: one live probe that hooks the TypingDots per-type function
  (`0x8bca360` on 101321; find its 101652 copy from the type name) and logs, for one frame, which
  branch ran and the 0x28 output bytes. Build B2 only if that shows a wrappable element.

**2. Re-render cached views (3.C). S for the symbol, M for the entity.**
- Frees: TypingIndicator (text rows). Removes the staleness every other render hook inherits
  (decorations, pronouns, colour toggles, paint rules from step 3 that would otherwise wait for an
  unrelated repaint).
- First step: port the `ui_app_notify` finder to Windows (`phxpatch.SYMBOLS` plus `cinder_symbols.py`
  "w"; the 101321 address `0x9b8e350` is known from the Dec 16 run). Then, in a diagnostic build, log
  entity ids from one `ChannelRowView` per-type helper alongside the channel shown, and call
  `App::notify` on one of them after a faked `TYPING_START` to see whether that row's builder
  (`channel_list_item`) runs again.

**3. Element id path plus scoped paint (3.0, 3.A). S for the diagnostic, then M.**
- Frees: RoleColorEverywhere (reactors, polls), IrcColors, BetterRoleDot; with a `paint_svg` hook
  ColorSighted; with `paint_quad` (not located) ShikiCodeblocks and MessageLogger (overlay); with
  run splitting [guess] TypingTweaks. It is also the base for 3.D's hit regions and 3.F route 1.
- First step: add a field `window_element_id_stack` to `patcher/fields.py`, found from the push
  sequence in 3.0 (unique in both builds). Read the `lea rbx, [r9+X]` displacement; check that
  `[r9+X+0x500]` is the capacity word compared with 0x21. In `render.cpp`'s ctx 0 path (`text_paint`
  has `Window*` in r8), under `CINDER_DIAG=1`, log the id path of the first few hundred text paints
  with their text. One live session then:
  - shows whether the stack is filled during paint (the open question in 3.0);
  - gives the selector vocabulary for author names, reactors, poll voters, code blocks and the typing
    bar.

  If the stack is filled, move the existing heuristics (mentions, role headers, typing names) onto
  selectors, keeping the heuristics as a fallback when the id path is empty. If it is empty during
  paint, read it during request_layout instead and carry the decision to paint by element bounds
  [guess], or drop 3.A back to per-builder hooks.

Not recommended now: 3.E (no), 3.F route 2 (sends requests to new hosts), ImageZoom and
BetterFolders (L each).

## What I could not verify

- That `Window+0x39d0` is populated during paint (only its use around the view helper was read).
- The meaning of ElementId tag 2, and which Phoenix elements carry ids.
- Anything about `paint_quad`: not located.
- The B2 chain beyond the first function; what the closure returns; branch frequencies.
- Whether `App::notify` on a `ChannelRowView` entity rebuilds a text row.
- Every "[guess]" hook named for ColorSighted, AlwaysAnimate, reduced motion, the image host list,
  the PiP card and LoadingQuotes' text path.
- macOS and Linux: nothing here was checked on those builds; the offsets are Windows ones.
- Counts of rows are from PROGRESS.md as of 2026-12-18; the grouping (which part of a plugin
  needs what) is my reading of each row's note and of plugin-status.md.

Tools used: bounded `mmap` string and byte searches on both `Discord.exe` builds, the existing
101321 xref and call caches (`analysis/*.npz`), and capstone on single functions. No full-binary load,
no new caches.

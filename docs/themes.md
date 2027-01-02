# Themes

Cinder themes recolour Phoenix. This file is the short version. For a step-by-step guide with a live preview, examples
and the most useful names, see [Make a theme](https://cinder.inimi.dev/docs-themes).

To add a theme, open **Cinder Settings → Themes**:

1. Choose **Open Themes Folder** (on Windows `%LOCALAPPDATA%\Cinder\themes`) and put the theme file there.
2. Choose **Reload Themes**, which reads the folder again.
3. Turn the theme on. The list is saved as `Cinder.enabledThemes` in settings.json, in the order you turned them on.
   If two themes set the same colour, the one you turned on last wins.

A file with a mistake in it never holds up the others: it stays in the list with a note that says what is wrong ("not valid
JSON", "2 colours that could not be read"). Files larger than 4 MiB are skipped. A theme folder must contain `theme.json`.

Phoenix has no CSS: every colour comes from one table of named tokens (752 on 2.0.101321, e.g.
`text-default`, `background-base-lower`, `chat-background`). A theme sets some of them. How it
works inside: [themes-research.md](themes-research.md).

## An example with everything

`python runtime/tools/example-theme.py FOLDER` makes the theme **Embers**, as a folder and as `Embers.ctheme`. Everything in it is
drawn or calculated by that program, so you can take any part of it as a start for your own theme. Its `theme.json` has this, in
the order of the sections below:

| In `theme.json` | What it shows |
| --- | --- |
| `pages` | `login` has a gradient, `settings` a colour and `friends` a picture with `fit`, `focus` and `dim` |
| `base`, `colors` | six colours for Discord's dark themes. Only two of the five large backgrounds are in it: Cinder fills in the others |
| `icons` | the Home button, the taskbar, the badge and all six pictures for the tray |
| `sounds` | all ten sounds |
| `boost` | a character, what flies around it, and the boost row |

## A page's own background

`pages` in a theme.json (or a plain .json theme) gives one page a background of its own. It goes before the shared colours and
counts on every base theme:

```json
"pages": {
  "login": { "background": "linear-gradient(135deg, #ff7a3d, #5a2a7a)" },
  "settings": { "background": "#1d1426" }
}
```

`background` is a colour (`#1d1426`) or two of them with an angle from 0 to 360, counted as in CSS: 0 goes to the top, 90 to the
right. A page can also have a picture, see below. Other forms are skipped with a note on the Themes page. Fields of a page that Cinder doesn't know get a note too, and its
colour shows all the same. If more than one theme sets a page, the one you turned on last wins.

| Page | What gets the background | Works |
| --- | --- | --- |
| `login` | the login page and the ones around it, in place of Discord's picture | on both systems |
| `settings` | the page beside the menu of your settings | on both systems |
| `plugins`, `themes` | Cinder's own pages there; without one they take that of `settings` | on both systems |
| `channel` | a server's channel: the area beside the channel list | on both systems, not on Discord Canary yet |
| `direct` | the same area in a direct message or a group | the same |
| `friends` | the Friends page | the same: on Canary it stays Discord's |
| `voice` | | not yet, the Themes page says so |

Where a page isn't possible in your version of Discord, the theme's card names it and the page keeps the shared colours. With one of
Nitro's colour themes on, `channel`, `direct` and `friends` stay Discord's gradient.

On the Friends page the picture ends where the "Active Now" column begins. That column shows the page's `background` without the picture.

Discord keeps the login picture once it has drawn it, and it draws it before Cinder has read your themes. So the login page shows a
theme that you turn on, change or turn off from the next start of Discord. The picture is made in the shape that the
login page had last, or Discord's window since then. Of it, 5:3 fits best in the window that Discord opens with (1280 x 768), and 16:9 or a little wider
in one that fills the screen. Cards and fields on the login page take the shared colours.

### A picture behind a page

A theme in a folder or a `.ctheme` can put a picture over the page's background:

```json
"pages": {
  "friends": { "background": "#1d1426", "image": "assets/friends.png", "fit": "cover", "focus": "50% 30%", "dim": 0.4 }
}
```

| Field | What it does | Without it |
| --- | --- | --- |
| `image` | a PNG, JPEG or GIF in the theme's folder `assets` | no picture |
| `fit` | `cover`: fills the page and is cut at the edges; `contain`: all of it is seen, and the background beside it. In the settings, Plugins and Themes the bar with the page's title covers the top of a picture that is as high as the page | `cover` |
| `focus` | the point that stays in view, in whole percents from the left and the top | `50% 50%` |
| `dim` | how strongly the background lies over the picture, from 0 to 1, so that text stays readable | 0 |
| `background` | the colour or gradient for all of that | Discord's own colour, on the login page black |

- A file can have 2 MiB and 3840 x 2160 pixels, and all pictures of a theme together 4 MiB. Cinder draws at most 1920 x 1080.
- Until the picture is ready, and if it can't be used, the page shows its background. The theme's card then says why.
- A GIF stands still until you turn on "Play GIFs in themes" in Cinder's settings. Then it moves while its page is on the screen and
  Discord is the window you work in, with at most twelve pictures a second; a large one can be slower. When your system asks for less
  movement, it stays still.
- Playing takes noticeably more of the processor, and a lot on a computer without a graphics card.
- On the login page a GIF stands still.
- A moving GIF can have 1280 x 720 pixels, 600 frames, and 256 MB for all frames together when they are unpacked: about 72 frames at
  1280 x 720 and 291 at 640 x 360. Of a larger one the first frame is shown, and the theme's card says why.
- Where a version of Discord can only show colours, the card says so.

## Large backgrounds a theme forgot

Five colours fill most of the window: `app-frame-background`, `background-base-lowest`, `background-base-lower`,
`background-base-low` and `chat-background`. If the themes that are on set at least two of them, Cinder gives each of the others
the colour of the nearest one. Otherwise they keep Discord's colour, which is black in midnight: that is how the page beside
the settings menu (`background-base-low`) stayed black with many themes.

Discord draws the chat with `background-base-lower` and, on the pages we looked at, nothing with `chat-background`. So a theme that
sets `chat-background` and not `background-base-lower` gets its colour there, also when it is the only one of the five.

Nothing that a theme or a plugin sets is changed, and a colour that can be seen through isn't copied. To keep one of the five in
Discord's colour, set it to that colour. Which page uses which one: [the list](themes-research.md#7-the-large-background-of-each-page).

With one of Nitro's colour themes on, Discord's gradient goes before the large areas: the server list, the channel list, the chat,
Friends and Discover keep it. The theme still changes the settings, menus, cards and text. To see all of a theme, choose one of
Discord's plain themes under Appearance.

Known: with a picture behind a channel, a small piece in the channel's plain colour can stay left of the buttons at the top.

Known: after changing a theme, some channel names keep the old colour until you point at them or open them.

## Sharing the colours of a theme

On builds with package support, put a folder such as `Dusk` in the themes folder and save
the theme as `Dusk/theme.json`. Choose **Reload Themes** and enable **Dusk**.

```json
{
  "format": 1,
  "name": "Dusk",
  "base": "dark",
  "colors": { "chat-background": "#2b1d35", "text-default": "#ecdff0" }
}
```

To share it, zip `theme.json` at the top level and rename the archive to `Dusk.ctheme`.
Use either the folder or the archive. Keeping both adds two switches with the same name.
Cinder reads the shared colours in memory and leaves the files in place.
A package needs a name, can have up to 128 entries and must fit in 4 MiB both compressed
and uncompressed. Keep `theme.json` within 256 KiB. For earlier builds, share the same
colours as a plain `Dusk.json` file.

## Icons in a theme

A theme folder or a `.ctheme` can also have pictures for the Home button, for Discord's icon in the taskbar, its badge and its icon in the tray. It
needs no colours: one picture is a theme, too. They work on Windows and Linux,
except for two: the taskbar icon and its badge can't be changed on Linux.

```json
{
  "format": 1,
  "name": "Embers",
  "icons": {
    "home": "icons/home.png",
    "taskbar": "icons/taskbar.png",
    "badge": "icons/badge.png",
    "tray": "icons/tray.png",
    "tray-unread": "icons/tray-unread.png"
  }
}
```

| Name | Where |
| --- | --- |
| `home` | the Home button, top left in the server list. 40 x 40 at a zoom of 100%, with round corners |
| `taskbar` | Discord's windows in the taskbar and in Alt+Tab |
| `badge` | the small picture on the taskbar button while something is unread. It takes the place of the number |
| `tray` | the icon next to the clock |
| `tray-unread` | the same while something is unread |
| `tray-call` | the same during a call |
| `tray-muted` | the same while you are muted in a call |
| `tray-speaking`, `tray-deafened` | the same while you speak, and while you are deafened. Without them, `tray-call` and `tray-muted` are used |

- The files are `.png`, in the folder `icons` of the theme, at least 16 x 16 and at most 1024 x 1024 pixels, and at most 2 MiB
  each. A square with 256 x 256 pixels is best. A picture can be used for several names.
- For what a theme doesn't name, and for a picture that can't be used, Discord's own icon stays. The Themes page says what was
  left out and why. If several themes that are on have the same icon, the one you turned on last wins.
- Turning the theme off brings Discord's icons back at once. Icons only change while Discord runs: a shortcut, and a button
  that is pinned to the taskbar while Discord is closed, keep theirs. A badge that Discord showed before the first theme with
  one was turned on changes with the next unread message.
- On Linux the tray changes at once on desktops that show Discord's icon through the session bus, such as KDE, and GNOME with
  an extension for it. In an older X11 tray it changes the next time Discord's own icon does.
- The Home button keeps its click and its number of unread messages, with the gap around it. A picture that fills the button
  hides its colours, also the one under the mouse. Where less than three quarters of your picture are solid, such as a sign on
  nothing, the button's own colour shows around it. If you chose an app icon in Discord (with Nitro), the button shows that
  one, and a theme's picture stays away. The Themes page says so.
- With the plugin NoSystemBadge there is no badge and no `tray-unread`, as without a theme.

## Sounds in a theme

In the same way a theme can have sounds, alone or with colours and icons. They work on Windows and Linux.

```json
{
  "format": 1,
  "name": "Bells",
  "sounds": { "message": "sounds/message.wav", "ring": "sounds/ring.wav" }
}
```

| Name | When |
| --- | --- |
| `message` | a new message or a mention, whichever sound pack is chosen in Discord |
| `ring` | somebody calls you |
| `join`, `leave` | somebody joins or leaves your call, or you leave it |
| `mute`, `unmute`, `deafen`, `undeafen` | you do that |
| `ptt`, `ptt-release` | push to talk begins, and ends |

- The files are `.wav` (PCM with 8, 16, 24 or 32 bits or 32 bit float, one or two channels, 8,000 to 96,000 Hz), in the folder
  `sounds` of the theme, at most 2 MiB each. A sound can have up to 10 seconds, `ring` up to 30.
- Discord decides when a sound plays and how loud. What is turned off there stays silent, and a theme's sound is never louder
  than the one of Discord's that it replaces: a louder file is turned down. NotificationVolume counts too.
- A `ring` shorter than Discord's own (5.3 seconds) gets silence behind it, so that it doesn't ring without a pause.
- **Use this theme's sounds** on the theme's card turns only its sounds off. Turning the theme off brings all of Discord's
  sounds back. A sound that is playing at that moment ends first.
- The halloween and winter sounds of Discord are replaced too. The ring tones of SecretRingToneEnabler are not.

## A boost character in a theme

A theme can replace the character that looks out of a boost message while the mouse is on its boost icon, what flies around it,
and the animation behind the boost row of the channel list. They work on Windows and Linux with an Intel or AMD processor.

```json
{
  "format": 1,
  "name": "Embers",
  "boost": "art/character.json"
}
```

One animation is enough: Cinder lets it come out of each corner of the message and go back. With more files:

```json
"boost": {
  "character": "art/character.json",
  "particles": "art/spark.json",
  "row": "art/row.json",
  "top-left": "art/upside-down.json"
}
```

| Name | What |
| --- | --- |
| `character` | the character, up to 160 pixels wide or high. Draw it for the corner at the bottom right; on the left it is mirrored, and at the top it hangs upside down, as Discord's does |
| `top-left`, `top-right`, `bottom-left`, `bottom-right` | another file for this corner. It is shown as it is drawn |
| `particles` | something small (30 pixels). Eight of them fly out from behind the character, and fade before the edge of a square of 196 x 196 in that corner: that is all the room Discord gives the animation |
| `row` | the boost row, 224 x 32. Discord repeats it every 10 seconds, so a length such as 2, 5 or 10 seconds has no jump |

- The files are Lottie animations (`.json`), in the folder `art` of the theme, at most 1 MiB each and 3 MiB together. They have 16
  to 1024 pixels a side, up to 60 frames a second and last half a second to 10 seconds. Shorter ones start again until the
  character leaves, after about 3 seconds.
- An animation can have paths, rectangles, ellipses, polygons, fills, lines, gradients, trimmed paths, rounded corners, groups and
  compositions, up to 200 layers (`particles` 12). It can't have pictures, text, masks, effects, expressions, merged paths,
  repeaters, stars or dashed lines. Turn text and stars into paths before you export.
- Pictures (`.png`) can't be used for this yet.
- What can't be used is left out, the card on the Themes page says why, and Discord's own stays. If a plugin replaces the same
  animation, the plugin's is shown.
- Turning the theme on or off counts from the next time the animation starts. Where the card says so, it takes a restart of Discord.
- Only the looks change: what a click does stays Discord's.

## Themes on macOS

No part of a theme works on macOS yet, and Cinder has no Themes page there. Read from the code, not tried on a Mac:

| Part | On macOS |
| --- | --- |
| Colours, and the ones a theme forgot | not built. The theme that is on is found in Discord, its colours aren't |
| Backgrounds of pages, and pictures behind them | not built, no page is found. What draws a picture is found |
| Login page | not built, the place where Discord reads its picture isn't found |
| Home button | not built. What draws an icon is found |
| Taskbar, badge and tray | not built |
| Sounds | not built, no place is found |
| Boost character and boost row | not built, no place is found |
| `.ctheme` packages | the reader is built, nothing uses it for themes |

## Limits for icons and sounds

Cinder reads nothing outside the theme, follows no links and loads nothing from the internet. What it can't use it leaves out,
and the card says what and why.

Programs that make or check themes can be stricter than Cinder. A theme within the right column works everywhere:

| | Cinder reads | To be safe |
| --- | --- | --- |
| One picture | 2 MiB, 16 to 1024 pixels a side | 256 KiB, a square with 16 to 512 pixels a side |
| One sound | 2 MiB, 10 seconds (`ring` 30), the kinds of WAV above | 2 seconds, WAV with 16 bits and up to 48,000 Hz |
| All together | 4 MiB for the whole theme | 448 KiB for the pictures |
| Names | all of the above | without `tray-speaking`, `tray-deafened` and `ptt-release` |

## Phoenix theme files (.json)

Phoenix's own format. `base` is `dark`, `light`, `midnight` or `darker`; `dark` (or no base) also
covers midnight and darker. Colours: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `white`,
`black` and `transparent`. No other names of colours, and no newer forms such as `oklch()`.

```json
{
  "name": "My theme", "author": "me", "description": "...",
  "themes": [
    { "base": "dark", "colors": { "chat-background": "#142737", "text-default": "#dbe7ee" } }
  ]
}
```

With only one part, `base` and `colors` can stand at the top, without `themes`. Comments (`//` and `/* */`) are fine, a comma
after the last entry isn't. The names in `colors` are used from a to z and not in the order of the file, so where two of them
set the same token (an older name and the new one, `brand` and `background-brand`), the later one in the alphabet wins.

`"brand"` in `colors` (or CSS `--brand-experiment` / `--brand-500`) sets Discord's blurple everywhere: every
token whose default is blurple or one of its shades (hover, active, lighter text) gets the new
colour in the same shade, with its own transparency.

The token names are the keys of Phoenix's built-in theme file; the patcher locates it on each
build (`theme_tokens_json`), and the runtime reads the names from there.

## Vencord-style themes (.css)

Only custom-property declarations (`--name: colour;`) are used. `:root`, `html`, `body` and
`.visual-refresh` apply to every base, `.theme-dark` / `.theme-darker` / `.theme-midnight` /
`.theme-light` to theirs; in a list with commas each of them counts. `var()` works between variables of the same file. A variable is used
when its name is a Phoenix token or one of the older Discord names Cinder maps (e.g.
`--background-primary`, `--text-normal`, `--brand-experiment`; all of them are on
[the page](https://cinder.inimi.dev/docs-themes#older-names)). The older names work in .json files too. Where two lines set the
same token, the later one wins. What is inside `@media` always counts, whatever its condition says.
Selectors, layout rules and `@import` do nothing; the Themes page says how many were skipped.

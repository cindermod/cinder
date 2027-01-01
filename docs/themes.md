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

## A page's own background

`pages` in a theme.json (or a plain .json theme) gives one page a background of its own. It goes before the shared colours and
counts on every base theme:

```json
"pages": {
  "login": { "background": "linear-gradient(135deg, #ff7a3d, #5a2a7a)" }
}
```

`background` is a colour (`#1d1426`) or two of them with an angle from 0 to 360, counted as in CSS: 0 goes to the top, 90 to the
right. Other forms are skipped with a note on the Themes page. If more than one theme sets a page, the one you turned on last wins.

| Page | What gets the background | Works |
| --- | --- | --- |
| `login` | the login page and the ones around it, in place of Discord's picture | on Windows |
| `settings`, `plugins`, `themes`, `channel`, `voice`, `direct`, `friends` | | not yet, the Themes page says so |

Discord keeps the login picture once it has drawn it. So if the login page was already on the screen, a theme that you turn on or
off shows there after the next start of Discord. Cards and fields on the login page take the shared colours.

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
Sounds stay unchanged. A package needs a name, can have up
to 128 entries and must fit in 4 MiB both compressed and uncompressed. Keep `theme.json`
within 256 KiB. For earlier builds, share the same colours as a plain `Dusk.json` file.

## Icons in a theme

A theme folder or a `.ctheme` can also have pictures for Discord's icon in the taskbar, its badge and its icon in the tray. It
needs no colours: one picture is a theme, too. They work on Windows, for now.

```json
{
  "format": 1,
  "name": "Embers",
  "icons": {
    "taskbar": "icons/taskbar.png",
    "badge": "icons/badge.png",
    "tray": "icons/tray.png",
    "tray-unread": "icons/tray-unread.png"
  }
}
```

| Name | Where |
| --- | --- |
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
- With the plugin NoSystemBadge there is no badge and no `tray-unread`, as without a theme.

Cinder reads nothing outside the theme, follows no links and loads nothing from the internet.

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

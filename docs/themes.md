# Themes

Cinder themes recolour Phoenix. To add one, open **Cinder Settings → Themes**:

1. Choose **Open Themes Folder** (on Windows `%LOCALAPPDATA%\Cinder\themes`) and put the theme file there.
2. Choose **Reload Themes**, which reads the folder again.
3. Switch the theme on. The list is saved as `Cinder.enabledThemes` in settings.json; later themes win where two
   set the same colour.

A file with a mistake in it never holds up the others: it stays in the list with a note that says what is wrong ("not valid
JSON", "2 colours that could not be read"). Files of more than 4 MB aren't read, and neither is anything that isn't a plain file.

Phoenix has no CSS: every colour comes from one table of named tokens (752 on 2.0.101321, e.g.
`text-default`, `background-base-lower`, `chat-background`). A theme sets some of them. How it
works inside: [themes-research.md](themes-research.md).

## Phoenix theme files (.json)

Phoenix's own format. `base` is `dark`, `light`, `midnight` or `darker`; `dark` (or no base) also
covers midnight and darker. Colours: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `hsl()`.

```json
{
  "name": "My theme", "author": "me", "description": "...",
  "themes": [
    { "base": "dark", "colors": { "chat-background": "#1e1e2e", "text-default": "#cdd6f4" } }
  ]
}
```

`"brand"` (or CSS `--brand-experiment` / `--brand-500`) sets Discord's blurple everywhere: every
token whose default is blurple or one of its shades (hover, active, lighter text) gets the new
colour in the same shade, with its own transparency.

The token names are the keys of Phoenix's built-in theme file; the patcher locates it on each
build (`theme_tokens_json`), and the runtime reads the names from there.

## Vencord-style themes (.css)

Only custom-property declarations (`--name: colour;`) are used. `:root`, `html`, `body` and
`.visual-refresh` apply to every base, `.theme-dark` / `.theme-darker` / `.theme-midnight` /
`.theme-light` to theirs; in a list with commas each of them counts. `var()` works between
variables of the same file. A variable is used when its name is a Phoenix token or one of the
older Discord names Cinder maps (e.g. `--background-primary`, `--text-normal`,
`--brand-experiment`; list in `runtime/ui/themes.cpp`).
Selectors, layout rules and `@import` do nothing; the Themes page says how many were skipped.

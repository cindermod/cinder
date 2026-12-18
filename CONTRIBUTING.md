# Contributing

## Commit and PR titles

Titles follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`.
Plugin work uses the type `plugins`, with the plugin's name (as `definePlugin` declares it) as the scope.

```
plugins(ShowAllMessageButtons): find hover_bar_render on 2.0.101652
plugins(PinDMs, BetterUploadButton): port to 2.0.101652
fix(mac): keep the symbol map loaded from the constructor
feat(installer): progress window on Linux
docs: priority-status for 2.0.101652
feat(core)!: drop the old symbol map format
```

- **Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`,
  and `plugins` for a plugin.
- **Scope:**
  - `plugins` needs one: the plugin's name, or several separated by commas.
  - For every other type the scope is optional and lowercase, e.g. `mac`, `linux`, `windows`, `core`,
    `installer`, `patcher`, `settings`, `menus`.
- **Subject:**
  - Imperative and lowercase: "add", "fix", "keep".
  - A name or identifier can start it as written, e.g. `RestAPI`, `IDENTIFY`.
  - No full stop at the end.
- **Length:** at most 100 characters for the whole title.
- **Breaking change:** add `!` before the colon.
- **Left as they are:**
  - The titles git and GitHub write themselves: `Merge pull request #...`, `Merge branch ...`, `Revert "..."`.
  - `fixup!` and `squash!` commits.

### Checking titles

`tools/commit-title.mjs` checks titles.
- **Locally:** turn the `commit-msg` hook on once per clone, and it checks every commit as you make it:
  ```
  git config core.hooksPath .githooks
  ```
- **On GitHub:** the "Commit titles" workflow checks every PR's title and each of its commits. Direct pushes to `main` are not checked there, so turn the hook on.

To check by hand:

```
node tools/commit-title.mjs "plugins(PinDMs): sort by last message"
node tools/commit-title.mjs --range origin/main..HEAD
```

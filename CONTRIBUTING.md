# Contributing

## Commit and PR titles

Titles follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`.
Plugin work uses the type `plugin` (singular), with the plugin's name (as `definePlugin` declares it) as the scope.

```
plugin(ShowAllMessageButtons): find hover_bar_render on 2.0.101652
plugin(PinDMs, BetterUploadButton): port to 2.0.101652
fix(mac): keep the symbol map loaded from the constructor
feat(installer): progress window on Linux
docs: plugin status for 2.0.101652
feat(core)!: drop the old symbol map format
```

- **Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`,
  and `plugin` for a plugin. (Older commits say `plugins`; new ones use `plugin`.)
- **Scope:**
  - `plugin` needs one: the plugin's name, or several separated by commas.
  - For every other type the scope is optional and lowercase, e.g. `mac`, `linux`, `windows`, `core`,
    `installer`, `patcher`, `settings`, `menus`.
- **Subject:**
  - Imperative, and it starts in lowercase: "add", "fix", "keep".
  - An identifier can start it as written, e.g. `RestAPI`, `IDENTIFY`. A first word with only its first letter in
    uppercase is refused, also a name such as `Discord` or `Windows`: put another word first.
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
- **Reviews:** a PR whose title or commits don't follow this gets a change request.

To check by hand:

```
node tools/commit-title.mjs "plugin(PinDMs): sort by last message"
node tools/commit-title.mjs --range origin/main..HEAD
```

## Progress

[PROGRESS.md](PROGRESS.md) lists every Vencord plugin (and the other parts of Cinder) with a status
emoji. A PR that changes a plugin's status:

1. updates its row there, and its row in [docs/plugin-status.md](docs/plugin-status.md) if it has one. That file is only
   for notes of more than 300 characters. PROGRESS.md gets one short line;
2. moves "Last updated" in PROGRESS.md;
3. runs `node tools/progress-counts.mjs --write`. It recounts the summary lines of both files from their tables, and the
   counts in README.md.

Run step 3 again after merging main into a branch: git merges those lines without recounting them.
`runtime/test/progress_counts_test.mjs` fails while they are stale.

## Versions

Nobody edits a version number by hand. `tools/version.py` works it out from the commit titles on
`main`, so the title types above decide it:

| Commit | Bump | Example |
| --- | --- | --- |
| `!` before the colon, or a `BREAKING CHANGE:` footer | major: 0.4.2 -> 1.0.0 | `feat(core)!: move settings to a new format` |
| `feat` | minor: 0.4.2 -> 0.5.0 | `feat(installer): add a repair button` |
| `fix`, `perf`, `revert`, `plugin` | patch: 0.4.2 -> 0.4.3 | `plugin(NoTrack): block science` |
| `docs`, `style`, `refactor`, `test`, `build`, `ci`, `chore` | none | `docs: explain the patcher` |

- **What counts as a step:** each commit on `main`'s first-parent line. A merged PR is one step, and
  it bumps by the biggest change among its commits.
- **Setting the version outright:** add a `Release-As: 1.0.0` footer.
- **Counting starts** at 2351239, which is 0.1.0.
- **Where it shows:** builds put "Cinder X.Y.Z (commit)" in the installer on both Windows and macOS,
  and at the bottom of Discord's settings.

```
python tools/version.py            # 0.4.2
python tools/version.py --full     # 0.4.2+1a2b3c4
python tools/version.py --explain  # every step and what it bumped
```

The version needs the full history. In a shallow clone (`git clone --depth 1`) it comes out as 0.0.0: run
`git fetch --unshallow` first. A copy without git history (a `git archive` tree) can't work it out either. Build it with
`CINDER_VERSION=$(python tools/version.py)` and `CINDER_BUILD_HASH=<commit>` set from a checkout.

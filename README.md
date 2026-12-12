![](docs/logo.svg)

# floorplan

**Plan with your agent before it builds.**

Your agent writes the plan as a page. You answer its decisions, comment on any part of it, and send.
Nothing gets built until you press **Build it**. Part of the [lens](https://github.com/miha53cevic/lens) family.

## Install

macOS (Apple silicon):

```bash
curl -fsSL https://raw.githubusercontent.com/miha53cevic/floorplan/main/install.sh | sh
```

Installs the `floorplan` command and the `/floorplan` skill. Update later with `floorplan update`. Once a day the planner asks GitHub whether a newer release is out and marks the ⋯ menu when one is; ⋯ → Check for updates turns that off.

## Use it

In your agent, in the repository you're planning for:

```
/floorplan add a keyboard shortcut for the theme menu
```

The plan opens in your browser. Plans live in `.floorplan/`, which git ignores; ⋯ → Clear saved data… (or `floorplan clear`) removes the closed ones.

To talk instead of type, press the mic in the composer (or ⌘., which works while typing). It runs [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on your Mac (`brew install whisper-cpp`, plus a model); ⋯ → Integrations… walks you through both and keeps a list of your own words (names, libraries) for it. Words Whisper wasn't sure of are underlined in the box, with a fix from your list one click away; a fix you pick is applied by itself next time. No audio leaves the machine.

## Commands

| Command                  | What it does                                                   |
| ------------------------ | -------------------------------------------------------------- |
| `floorplan open <plan>`  | show a plan (reopens a closed one)                             |
| `floorplan list`         | this repository's plans                                        |
| `floorplan ps`           | every running planner, its plans and agents                    |
| `floorplan stop [--all]` | stop this repository's planner (`--all`: every one)            |
| `floorplan clear`        | closed plans and timings kept; `clear plans --all` clears them |
| `floorplan timings`      | how long each step took (`--repo <name>`, `--json`)            |
| `floorplan update`       | install the latest release                                     |
| `floorplan uninstall`    | remove the command, the skill and `~/.floorplan` (plans stay)  |
| `floorplan --version`    | the version                                                    |

The agent uses `open --listen`, `listen`, `reply`, `end` and `guide`; `floorplan help` lists them all.

Each step's time goes to `~/.floorplan/timings.jsonl`, to hand over when something is slow
(`"timings": false` in `~/.floorplan/settings.json` turns it off).

## Development

Needs [Bun](https://bun.com) 1.4+.

```bash
bun install
bun run install-local     # link this checkout's command and skill (uninstall-local removes them)
bun run planner …         # run the live source (the page rebuilds as you edit it; floorplan ps
                          # says when the server's own code changed and it needs a restart)
bun run test              # typecheck, format check, tests
```

## License

[AGPL-3.0](LICENSE).

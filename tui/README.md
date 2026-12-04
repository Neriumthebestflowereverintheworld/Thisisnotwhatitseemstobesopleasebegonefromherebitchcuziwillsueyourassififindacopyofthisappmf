# neritium-tui

A keyboard-first terminal player for YouTube Music. Search, play through `mpv`
or `ffplay`, build a queue and follow synced lyrics.

```sh
npx neritium-tui
```

Or install it once:

```sh
npm install --global neritium-tui
neritium-tui
```

Requires Node 18+ and either `mpv` or `ffplay` on `PATH` for audio. With `mpv`
you also get pause/resume, seeking, live volume, and a truthful progress bar
over mpv's IPC channel; `ffplay` plays fine but cannot be controlled.

## Keys

| Key | Action |
| --- | --- |
| Type | Search for an artist, track, or album |
| Enter | Search, or play the selected track |
| Up / Down | Move through results or queue |
| Tab | Switch between results and queue |
| `a` | Add the selected track to the queue |
| `d` | Remove the selected queue item |
| `n` | Skip to the next queued track |
| `space` / `p` | Pause or resume (mpv) |
| Left / Right | Seek 10 seconds (mpv) |
| `+` / `-` | Volume up / down (mpv) |
| `j` / `k` | Move the selected queue item |
| `r` | Repeat the queue |
| `z` | Shuffle the queue |
| `s` | Stop playback |
| `l` | Show or hide the lyric line |
| `/` | Start a new search |
| `?` | Show key help |
| `x` | Quit |

Playback uses YouTube Music search and direct YouTube audio URLs. Synced lyrics
are looked up from LRCLIB; the sung line is highlighted with the next line as a
dim preview. The TUI does not use a Neritium API host, account, or user
credentials.

## Piped mode

Without a TTY the same player reads line commands: `help`, `next`, `stop`,
`queue`, `pause`, `resume`, `seek <sec>`, `vol <n>`, `repeat`, `shuffle`,
`quit`. A result number plays that row.

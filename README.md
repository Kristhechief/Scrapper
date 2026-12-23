# Nuvio plugins by Kristhechief

Two providers for [Nuvio](https://nuvio.wiki).

| Provider | Source | Gives |
| --- | --- | --- |
| **1TamilMV** (primary) | Torrentio | Magnet links for movies and episodes, with seeds, size and release badges |
| **1TamilMV Direct** | 1tamilmv.de | Direct `.mkv` / `.mp4` links that play in the normal player |

## Files

```
manifest.json            repository manifest (the URL you give Nuvio)
providers/1tamilmv.js    primary provider: torrent magnets
providers/direct.js      direct link provider: 1tamilmv.de files
test/local.js            local runner that copies the Nuvio sandbox
```

## Install

1. Put this folder in a public GitHub repository.
2. Open Nuvio → **Settings → Content & Discovery → Plugins**.
3. Choose **Add Repository** and paste the raw manifest URL, for example
   `https://raw.githubusercontent.com/Kristhechief/1tamilmv/main/manifest.json`.
4. Enable both providers. Adding the repository alone does not turn a provider on.
5. For the primary provider, turn on **P2P** in Nuvio, or add a debrid key.

Only side-loaded Nuvio builds run plugins. Store builds have plugins turned off.

## Badges

Nuvio reads a stream for badges from `name`, `title`, `description` and
`behaviorHints.filename`. Both providers now put the release words in that text:

* resolution: `2160p`, `1080p`, `720p`
* source: `Remux`, `BluRay`, `WEB-DL`, `WEBRip`, `HDRip`, `HDTV`, `CAM`
* codec: `x264 AVC`, `x265 HEVC`, `AV1`
* audio: `Atmos`, `TrueHD`, `DTS-HD MA`, `DD+`, `DD`, `AAC`
* channels: `7.1`, `5.1`, `2.0`
* visual: `DV`, `HDR10+`, `HDR`, `10bit`
* the size in `size`, the seed count in `seeders`
* `behaviorHints.filename` holds the real file name, which Nuvio also reads

Example title: `Interstellar (2014) • BluRay • x265 HEVC • DTS-HD MA 5.1 • HDR • 33.34 GB • 160 seeds • RARBG`

If your Nuvio build uses a custom badge set (**Settings → Stream badges**), add
the same words to that set.

## Runtime rules both files obey

* no `require`, no `Buffer`, no `setTimeout` (the TV build has no timers)
* `fetch` only, then regex parsing (no cheerio)
* `getStreams` never throws; it returns `[]` on any error
* `getStreams` is set on `module.exports`, `globalThis` and `global`
* a 30 s (primary) or 35 s (direct) budget inside the app's 60 s limit
* `title` holds the year for a movie and `SxxExx` for an episode, so Nuvio can
  score the stream

## Settings

Primary provider:

| Setting | Default | Meaning |
| --- | --- | --- |
| Maximum results | 25 | Cap on returned magnets |
| TMDB API key | empty | Leave empty to use the app key |

Direct provider:

| Setting | Default | Meaning |
| --- | --- | --- |
| Site domain | `1tamilmv.de` | Mirror to use |
| Direct links to resolve | 4 | More links give more streams, take longer |
| Topic pages to read | 3 | More pages give more files, take longer |
| TMDB API key | empty | Leave empty to use the app key |

## Limits to know

* A torrent stream needs Nuvio P2P or a debrid service. The direct links play in
  the normal player.
* Some 1TamilMV topics hold only third-party short links (`gplinks.co`,
  `manalinks.in`, `shrinki.cc`, Google Drive). Those gates need a browser and a
  Cloudflare check that the sandbox cannot pass.
* The 1TamilMV CDN link has an expiry token. Nuvio asks for a source each time
  you play, so the token is fresh.
* The primary provider reads a public API. If that API is down, it returns
  nothing and the direct provider still works.

## Test

```
node test/local.js providers/1tamilmv.js 157336 movie
node test/local.js providers/1tamilmv.js 343170 tv 1 1
node test/local.js providers/direct.js 157336 movie
```

The runner wraps the file in a function, gives it no `module`, no `require` and
no timers, then calls `getStreams`. That is close to the Nuvio sandbox. If the
runner prints `getStreams is not exported on globalThis`, Nuvio would show 0
sources for that file.

## Disclaimer

These providers only read pages and APIs that are already public. They do not
host or upload anything. You are responsible for what you download and for the
laws where you live.

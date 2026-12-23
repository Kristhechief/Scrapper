# Nuvio plugins by Kristhechief

Two providers for [Nuvio](https://nuvio.wiki). Both return magnets that the Nuvio
P2P engine can play, plus direct links where the source has them.

| Provider | Source | Gives |
| --- | --- | --- |
| **1TamilMV** | 1tamilmv.de | Magnet links, direct `.mkv` links, `.torrent` files as fallback |
| **Torrent Search** | Torrentio | Magnet links for any movie or episode |

## Files

```
manifest.json            repository manifest (the URL you give Nuvio)
providers/1tamilmv.js    the 1TamilMV scraper
providers/torrents.js    the torrent scraper
test/local.js            local runner that copies the Nuvio sandbox
```

## Install

1. Put this folder in a public GitHub repository.
2. Open Nuvio → **Settings → Content & Discovery → Plugins**.
3. Choose **Add Repository** and paste the raw manifest URL, for example
   `https://raw.githubusercontent.com/Kristhechief/1tamilmv/main/manifest.json`.
4. Enable each provider you want. Adding the repository alone does not turn a
   provider on.
5. For torrent results, turn on **P2P** in Nuvio, or add a debrid key.

Only side-loaded Nuvio builds run plugins. Store builds have plugins turned off.

## Why the old version showed no sources

Nuvio runs a provider inside QuickJS and wraps the file in a function. It then
looks for `getStreams` on `module.exports` and on `globalThis`. The old file only
set `module.exports`. When the sandbox has no `module`, the app found no function
and showed 0 sources. Both files now set `globalThis.getStreams`.

Other rules both files obey:

* no `require`, no `Buffer`, no `setTimeout` (the TV build has no timers)
* `fetch` only, then regex parsing (no cheerio)
* `getStreams` never throws; it returns `[]` on any error
* a 35 s budget inside the app's 60 s limit
* `title` holds the year for a movie and `SxxExx` for an episode, so Nuvio can
  score the stream

## 1TamilMV settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Site domain | `1tamilmv.de` | Mirror to use |
| Show magnet links | on | Magnet + info hash results |
| Show direct stream links | on | Resolved `.mkv` results |
| Direct links to resolve | 2 | More links give more streams, take longer |
| Topic pages to read | 2 | More pages give more files, take longer |
| TMDB API key | empty | Leave empty to use the app key |

## Torrent Search settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Maximum results | 25 | Cap on returned magnets |
| TMDB API key | empty | Leave empty to use the app key |

## Limits to know

* A torrent stream needs Nuvio P2P or a debrid service. The direct 1TamilMV
  `.mkv` links play in the normal player.
* Some 1TamilMV topics hold only third-party short links (`gplinks.co`,
  `manalinks.in`, `shrinki.cc`, Google Drive). Those gates need a browser and a
  Cloudflare check that the sandbox cannot pass. Such topics also carry no
  `.torrent` attachment, so the fallback gives nothing for them.
* A `.torrent` fallback stream is a file URL, not a magnet. Nuvio must pass it to
  a client that accepts a `.torrent` file link.
* The 1TamilMV CDN link has an expiry token. Nuvio asks for a source each time
  you play, so the token is fresh.
* Torrent Search reads a public API. If that API is down, the provider returns
  nothing and the 1TamilMV provider still works.

## Test

```
node test/local.js providers/1tamilmv.js 937020 movie
node test/local.js providers/1tamilmv.js 343170 tv 1 1
node test/local.js providers/torrents.js 157336 movie
```

The runner wraps the file in a function, gives it no `module`, no `require` and
no timers, then calls `getStreams`. That is close to the Nuvio sandbox. If the
runner prints `getStreams is not exported on globalThis`, Nuvio would show 0
sources for that file.

## Disclaimer

These providers only read pages and APIs that are already public. They do not
host or upload anything. You are responsible for what you download and for the
laws where you live.

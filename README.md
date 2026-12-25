# Nuvio plugins by Kristhechief

Four providers for [Nuvio](https://nuvio.wiki).

| Provider | Source | Gives |
| --- | --- | --- |
| **1TamilMV** (primary) | Torrentio | Magnet links for movies and episodes, with seeds, size and release badges |
| **Tamil** | 1tamilmv.de | The site's own magnet links, one card for each file the site posts |
| **1TamilMV Direct** | 1tamilmv.de | Direct `.mkv` / `.mp4` links that play in the normal player |
| **AnimeWorld** | watchanimeworld.ro and .one | Hindi, Tamil, Telugu, English and Japanese anime and anime movies, as HLS or MP4 links |

## Files

```
manifest.json            repository manifest (the URL you give Nuvio)
providers/1tamilmv.js    primary provider: torrent magnets from Torrentio
providers/tamil.js       site provider: torrent magnets from 1tamilmv.de topics
providers/direct.js      direct link provider: 1tamilmv.de files
providers/animeworld.js  anime provider: watchanimeworld players
test/local.js            local runner that copies the Nuvio sandbox
```

## Install

1. Put this folder in a public GitHub repository.
2. Open Nuvio → **Settings → Content & Discovery → Plugins**.
3. Choose **Add Repository** and paste the raw manifest URL, for example
   `https://raw.githubusercontent.com/Kristhechief/1tamilmv/main/manifest.json`.
4. Enable the providers you want. Adding the repository alone does not turn a provider on.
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

Example title: `Interstellar.2014.BluRay.x265.HEVC.DTS-HD.MA.5.1.HDR-GRP.mkv - 33.34 GB`

If your Nuvio build uses a custom badge set (**Settings → Stream badges**), add
the same words to that set.

## Runtime rules both files obey

* no `require`, no `Buffer`, no `setTimeout` (the TV build has no timers)
* `fetch` only, then regex parsing (no cheerio)
* `getStreams` never throws; it returns `[]` on any error
* `getStreams` is set on `module.exports`, `globalThis` and `global`
* a 30 s (primary), 35 s (Tamil and direct) or 45 s (anime) budget inside the app's 60 s limit
* `title` holds the year for a movie and `SxxExx` for an episode, so Nuvio can
  score the stream

## Settings

Primary provider:

| Setting | Default | Meaning |
| --- | --- | --- |
| Maximum results | 25 | Cap on returned magnets |
| TMDB API key | empty | Leave empty to use the app key |

AnimeWorld provider:

| Setting | Default | Meaning |
| --- | --- | --- |
| Site domain | `watchanimeworld.ro` | Mirror to use (`.one` runs the old theme) |
| Maximum results | 6 | Cap on returned player links |
| TMDB API key | empty | Leave empty to use the app key |

Tamil provider:

| Setting | Default | Meaning |
| --- | --- | --- |
| Site domain | `1tamilmv.de` | Mirror to use |
| Topic pages to read | 4 | More pages give more files, take longer |
| Maximum results | 40 | Cap on returned magnets |
| TMDB API key | empty | Leave empty to use the app key |

Direct provider:

| Setting | Default | Meaning |
| --- | --- | --- |
| Site domain | `1tamilmv.de` | Mirror to use |
| Direct links to resolve | 4 | More links give more streams, take longer |
| Topic pages to read | 3 | More pages give more files, take longer |
| TMDB API key | empty | Leave empty to use the app key |

## Tamil provider: the site's own torrents

The primary provider reads Torrentio. Torrentio is fast, but the magnet may come
from another tracker. The **Tamil** provider reads 1tamilmv.de itself:

1. It asks TMDB for the title and the year.
2. It searches the site and keeps the topics that match the title and the year.
3. It opens up to four topic pages and reads every `magnet:` link in them.
4. Each magnet becomes one stream card, with its own quality, size and codec.

A topic that lists 2160p, 1080p and 720p files gives three or more cards. The
provider reads the file name in the magnet (`dn`) and the size in bytes (`xl`),
so the badges and the size are the same as the site page shows.

For a TV title the site often uses its own season and episode numbers. An exact
match comes first, but a near match stays in the list, because the site numbers
can differ from TMDB.

Log lines start with `[Tamil]`.

## Badges and stream text

Nuvio badge packs read the words in a stream and draw a picture for each word
they know. The provider does not draw anything. It only puts the right words in
`name`, `title` and `behaviorHints.filename`. This works with the badge sets
from `nuvio-badge-kit` and `Elite-Badges`.

Each stream also keeps the full file name from the site in its `title`, next to
the size and the seed count. The title is one plain line, so Nuvio can read the
words in it: `Maharaja.2024.1080p.WEB-DL.H264.AAC.mkv - 2.58 GB - 👤 109`.

A plugin stream loses some fields on the way into Nuvio: the app keeps `name`,
`title`, `quality`, `size` and `language`, and builds its own line from
`quality • size • language`. It drops `description`, `seeders` and
`behaviorHints`. So the badge words and the seed count sit in the first line of
`name` and in `title` as text:

```
name:        1TamilMV 1080p • WEB-DL • 👤 109 • 2.58 GB • x264 AVC • DD+ 5.1
             Maharaja.2024.1080p.WEB-DL.H264.AAC.mkv
title:       Maharaja.2024.1080p.WEB-DL.H264.AAC.mkv - 2.58 GB - 👤 109
description: Maharaja.2024.1080p.WEB-DL.H264.AAC.mkv
             WEB-DL | x264 AVC | DD+ 5.1
             Tamil | English
             1337x | 👤 109
```

The release file name sits in `name`, because Nuvio always shows that field
and reads it for badges. `description` keeps the full block for the builds
that show it.

The direct provider uses the same shape with `[DDL]` and the file host.

Word pairs used (provider text on the left, badge on the right):

| Group | Words in the stream |
|---|---|
| Source | `Remux`, `BluRay`, `WEB-DL`, `WEBRip`, `HDRip`, `DVDRip`, `HDTV`, `CAM`, `SCR` |
| Resolution | `2160p`, `1080p`, `720p`, `576p`, `480p`, `360p` |
| Video | `x265 HEVC`, `HEVC`, `x264 AVC`, `AVC`, `AV1`, `XviD`, `DivX` |
| HDR | `DV`, `HDR10+`, `HDR10`, `HDR`, `10bit` |
| Audio | `Atmos`, `TrueHD`, `DTS-HD MA`, `DTS-HD`, `DTS`, `DD+`, `DD`, `AAC`, `FLAC`, `OPUS`, `MP3` |
| Channels | `7.1`, `6.1`, `5.1`, `2.0` |
| Extra | `IMAX`, `60fps`, `3D`, `PROPER`, `REPACK`, `INTERNAL`, `LIMITED` |
| Language | `Tamil`, `Telugu`, `Hindi`, `Malayalam`, `Kannada`, `English`, `Multi` |
| Link type | `DDL` (direct link stream) |
| Size and seeds | `7.4 GB`, `👤 23` (text, no badge image) |

If a badge set shows no picture for a word, the set has no badge for it. The
word still shows as text.

The sets themselves come from these links. Paste one in Nuvio under
**Profile → Layout → Streams → Fusion badge URLs**:

```
https://raw.githubusercontent.com/jyotiprakash101/nuvio-badge-kit/main/obsidian.json
https://raw.githubusercontent.com/leonevz/Elite-Badges/main/badges.json
```

## AnimeWorld: season and episode numbers

AnimeWorld numbers its episodes in its own way. One long season holds every
episode (`1x150`), while TMDB and the other catalogs split the same show into
several seasons. The provider keeps the site numbers and maps the request to
them:

1. If the site has the same season and episode, it uses it.
2. If not, it counts episodes across the site seasons, oldest first, and takes
   that position. That is the number a viewer counts: season 2, episode 3 of a
   24 episode first season is `1x27` on a site with one long season.

The site number sits in the stream text, so you see what you play:

```
name:   AnimeWorld 1080p • Hindi • 1x27 • DDL
        A Couple of Cuckoos 1x27
title:  A Couple of Cuckoos 1x27 - Hindi
```

The site has two themes, and the provider reads both:

* `.ro` (new): every episode of every season sits on one series page, already
  numbered the site's way, and its player gives one HLS link with all audio
  tracks. That link is named `Multi Audio`.
* `.one` (old): `/series/<name>/`, season tabs, then the player iframes.

One stream comes from each language the episode page lists (Hindi, Tamil,
Telugu, English, Japanese), plus the site's main player.

A player file can hold more than one video size. The provider lists every size
as its own stream, so the parts screen shows `AnimeWorld 1080p ...` and
`AnimeWorld 720p ...` side by side when the site file has both. If the site
file has no 1080p version, no provider can make one: some old episodes are
720p only.

## AnimeWorld: the Kartoons catalog

The Kartoons addon (`api.kartoons.to`) lists the same anime in a JSON catalog,
with the site's own season and episode numbers. The provider uses it when the
site itself gives no playable link, for example on some movie pages that the
site cannot play. The catalog needs the token from your Kartoons addon link:

1. Open Nuvio → **Settings → Plugins**, tap **AnimeWorld**.
2. Paste the token into **Kartoons API token**. The token is the long text
after `token=` in the Kartoons addon link.
3. Save, then play the episode again.

Without the token the provider still works: it reads the site only. Log lines
start with `kartoons` when the provider uses the catalog, and start with
`kartoons: no token in settings, skip` when the token is empty.

## AnimeWorld shows no sources

The provider keeps `[AnimeWorld]` log lines. To read them, open Nuvio →
**Settings → Plugins**, tap the **AnimeWorld** provider, then **Logs**. The
**Test** button on the same screen runs one search and shows the lines.

What the lines tell you:

| Line | Meaning |
| --- | --- |
| `HTTP 403 ...` | Cloudflare refused this machine. Try the other site domain in the settings |
| `search: ... -> 0 cards` | The site found no title with that name |
| `no episode for 2x1 in 612 site episodes` | The show is on the site, the episode number is not |
| `no player in <url>` | The episode page had no known player |
| `no site match for <title>` | The best result was too far from the title you asked for |

## When the 1tamilmv domain changes

The site changes the part after the dot now and then. It keeps the old ones
pointing at the live site, so the direct provider now:

1. tries your **Site domain** setting first;
2. then tries the mirror list at the top of `providers/direct.js`;
3. follows the redirect and uses the address the site lands on;
4. checks that the answer is the forum, not a parking page.

The primary provider (1TamilMV torrents) does not use the site at all, so a
domain change never stops it.

If the site stops answering on every mirror, do this:

1. Open the new address in a browser and copy it.
2. In Nuvio, open the **1TamilMV Direct** settings and type the new address in
   **Site domain**. This needs no file change and works at once.
3. For a permanent fix, add the new address to the `MIRRORS` list at the top of
   `providers/direct.js`, then commit and push. Nuvio reads the provider file
   from GitHub when it adds the repository, so remove the repository and add it
   again after a push.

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
node test/local.js providers/animeworld.js 129552 tv 2 3
node test/local.js providers/animeworld.js 129552 tv 1 27
```

The runner wraps the file in a function, gives it no `module`, no `require` and
no timers, then calls `getStreams`. That is close to the Nuvio sandbox. If the
runner prints `getStreams is not exported on globalThis`, Nuvio would show 0
sources for that file.

## Disclaimer

These providers only read pages and APIs that are already public. They do not
host or upload anything. You are responsible for what you download and for the
laws where you live.

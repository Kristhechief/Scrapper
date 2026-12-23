# 1TamilMV plugin for Nuvio

A local scraper for [Nuvio](https://nuvio.wiki) that gets streams from **1tamilmv.de**.

It gives two kinds of stream for a movie or an episode:

* **Torrent links** – the magnet link and the info hash of every file on the topic page.
* **Direct links** – the "DIRECT LINK" button on the topic page, followed through its
  short-link gate to the real `.mkv` file on the CDN.
* **Torrent files** – fallback only. When a topic has no magnet and no working direct
  link, the scraper returns the `.torrent` attachment link instead.

## Files

```
manifest.json          repository manifest (the URL you give Nuvio)
providers/1tamilmv.js  the scraper
test/local.js          small Node test runner (development only)
```

## Install

1. Put this folder in a public GitHub repository.
2. Open Nuvio → **Settings → Content & Discovery → Plugins**.
3. Choose **Add Repository** and paste the raw manifest URL, for example:
   `https://raw.githubusercontent.com/<user>/<repo>/main/manifest.json`
4. Enable the **1TamilMV** provider in the list. Adding the repository alone does not
   turn the provider on.
5. Open a title and look for `1TamilMV` and `1TamilMV Direct` in the source list.

Only side-loaded Nuvio builds run plugins. Store builds have plugins turned off.

## How it finds a title

1. Reads the title and year from TMDB with the id that Nuvio passes in.
2. Searches 1tamilmv.de with `"title" year`, then `"title"`, then `title year`.
3. Keeps topics whose title contains the title text and the year (±1).
   For TV it also checks the season number (`S01`, `Season 1`, `S01–S08` packs).
   Teasers, trailers, audio launches and Video Songs topics are dropped.
4. Reads up to 3 topic pages that contain links, then resolves the direct links.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| Site domain | `1tamilmv.de` | Mirror to use |
| Show torrent links | on | Add magnet + info hash results |
| Show direct links | on | Add resolved `.mkv` results |
| Direct links to resolve | 4 | More links give more streams but take longer |
| Topic pages to read | 3 | More pages give more files but take longer |
| TMDB API key | empty | Leave empty to use the app key |

Nuvio stops a plugin after 60 s. The scraper keeps a 45 s budget and stops early, so it
returns partial results instead of nothing.

## Limits to know

* Torrent results need a player or a debrid service that can take a magnet link.
  Nuvio plays the direct `.mkv` streams itself.
* Some topics only hold third-party short links (`manalinks.in`, `gplinks.co`,
  `linksly.co`, `shrinki.cc`, Google Drive). Those show no stream: the link gate needs a
  browser and a Cloudflare check that the plugin sandbox cannot pass. Such topics also
  carry no `.torrent` attachment, so the fallback gives nothing for them.
* A `.torrent` fallback stream is a file URL, not a magnet. Nuvio must send it to a
  torrent client that accepts a `.torrent` file link.
* The CDN link has an expiry token. Nuvio asks for a source each time you play, so the
  token is fresh.
* A direct `.mkv` can be many GB. Playback depends on a fast link and a player that
  can seek in a large file.

## Test

```
npm install cheerio
node test/local.js 937020 movie
node test/local.js 343170 tv 1 1
```

The runner supplies a global `fetch` and `cheerio`, so `providers/1tamilmv.js` runs in
Node almost unchanged. The code stays inside the part of cheerio that the Nuvio
sandbox provides: `load`, selection by tag or class, `.each`, `.text` and `.attr`.

## Disclaimer

This plugin only reads pages that the site already serves in public. It does not host
or upload anything. You are responsible for what you download and for the laws where
you live.

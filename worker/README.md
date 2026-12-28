# om-gazetteer Worker

Cloudflare Worker that fronts `https://storage.oceanmetrics.io/*` from an R2 bucket (same key layout as the S3 bucket
`oceanmetrics.io-public` today): every published prefix (`gazetteer`, `indicators`, `atlas`, `obis-h3`, `basemap`,
`marine-atlas`, `issues`, the root `index.html` and `README.md`), `atlas-restricted/` (key-only, except a file read by its
exact path below a share-link folder, see "Share links") and the key-only unlisted bucket at `/unlisted/gazetteer/`. `backups/` and everything else is a 404. It adds `?key=` access keys with Origin allow-lists, correct Range/HEAD/ETag/CORS behaviour for
DuckDB-WASM and pmtiles-js, per-request metering and monthly byte caps. Design: project plan section 9, decisions D7 and
D8; client behaviour: `notes/om/plans_todo/2026-10-08_duckdb-wasm-key-spike.md`.

**Status (2026-10-22): deployed to the workers.dev preview `https://om-gazetteer.ben-f07.workers.dev` on the Ocean Metrics
Cloudflare account (buckets `oceanmetrics-io-public-enam` and `oceanmetrics-io-unlisted-enam`, US location ENAM since
2026-10-23, KV `KEYS`, Analytics Engine
`om_gazetteer`); the S3 → R2 mirror runs from the Mac mini with rclone; since the DNS cutover of 2026-10-23 (17:55 PT)
`storage.oceanmetrics.io` is the Worker's custom domain and serves production (the preview stays).** Steps that need the
account or DNS are marked **BEN-DOES**.

## Behaviour

Which paths are served (`target()` in `src/paths.ts`):

| Request path | Result |
|---|---|
| `/gazetteer/...`, `/indicators/...`, `/atlas/...`, `/obis-h3/...`, `/basemap/...`, `/marine-atlas/...`, `/issues/...`, `/videos/...` (the site's films) | served from `BUCKET` (`oceanmetrics-io-public-enam`), gated by type (next table) |
| `/index.html`, `/README.md` (and `/`, which reads `index.html`) | served, keyless; every other root object (`nc.parquet`, `indicators.pmtiles`) is a 404 |
| a folder URL ending in `/` (`/marine-atlas/`, `/marine-atlas/cog/`) | serves `index.html` under it when that object exists (the old Caddy's `/marine-atlas/` rewrite), else a generated listing of the folder (see Listings), or 404 when nothing is under it |
| `/atlas-restricted/<ULID>/<file path>` (a file of a restricted atlas collection, not linked from `catalog.json`; `<ULID>` 26 characters of Crockford base32, any case) | a **capability path** (see "Share links"): served from `BUCKET` without a key, gated by its type exactly as a public file (next table), metric class `unlisted`, `X-Robots-Tag: noindex, nofollow` |
| everything else under `/atlas-restricted/`: any folder URL or listing at any depth (the prefix, the folder of a ULID, a collection folder; HTML, JSON, recursive, a stored `index.html`), `/atlas-restricted/<not a ULID>/...` (`_history/...`), the ULID alone | served from `BUCKET` like `/unlisted/`: a valid key or 403 `key_required`, **no anonymous tier**, metric class `unlisted`, the same robots header |
| `/unlisted/gazetteer/...` | served from `UNLISTED` (below) |
| `/backups/...` and anything else | 404 JSON `{error:"not_found", message:"served prefixes: ..."}`, key or not (the multi-GB database dump must never be reachable: this is the old Caddy's allow-list) |

How a served public path is gated, by type, not by prefix (`classify()`):

| Request | Result |
|---|---|
| `*.json` (STAC, `catalog.json`, `layers.json`, `indicators.json`, `latest.json`, `versions.json`), `*.md`, `*.html`, `*.png`, `*.jpg`/`*.jpeg`, `*.txt`, `*.csv`, `*.svg`, `*.atom`/`*.xml` (the indicators Atom feeds, `indicators/feeds/`: `application/atom+xml` as stored, else the extension's type), `*.mp4` and `*.vtt` (the site's films and their captions, played by ranges), `credits`, anything under `gazetteer/index/` | keyless. A `?key=` is used only for attribution; a wrong or stale one is ignored, never a 403. Class `stac` for json, else `other` |
| data: `*.parquet`, `*.pmtiles`, `*.tif`/`*.tiff`, `*.duckdb`, `*.zip`, `*.gz`, `*.fgb`, and any extension not in the keyless list, with a valid `?key=` | served; Origin must match the key's allow-list (no Origin header, as from curl/R/QGIS, passes). Class `parquet`, `pmtiles`, `tif`, else `data` |
| same, no key | **anonymous tier**: served, but through the `ANON_LIMITER` rate-limit binding (1,200 requests a minute per client IP, every keyless data request counts, so a map session of several Place page views is never throttled); over the limit is a 429, not a 403 |
| same, no key, un-ranged GET of a parquet over `FULLFILE_BYTES` | also counts against `ANON_FULLFILE_LIMITER`, a separate budget of 60 a minute per client IP; the 61st in a minute is a 429 (same body and `Retry-After: 60`), so a bulk download is throttled while ranged reads are not. Keyed tiers are unchanged |
| same, unknown/malformed/disabled key, or wrong Origin | 403 JSON (`invalid_key`, `origin_not_allowed`) |
| key at or over its monthly byte cap | 429 JSON `{error:"monthly_cap_exceeded", key, cap_bytes, used_bytes}`, `Retry-After` to the start of next UTC month |
| key at or over `soft_pct` (default 80 %) of its cap | served, with `X-OM-Usage: used=...; cap=...; pct=...; state=soft` |
| un-ranged GET of a parquet over `FULLFILE_BYTES` (16 MiB), any prefix | 200 (not blocked), metric class `fullfile`, `X-OM-Warn: full-file-read ...` |
| `/unlisted/gazetteer/<slug>/...` (any file) with a valid `?key=` | served from the `UNLISTED` bucket (`oceanmetrics-io-unlisted-enam`, same `gazetteer/...` key layout) with the same key, Origin, cap, Range/HEAD/ETag/CORS and `Link` rules as the public archives; metric class `unlisted`, object path `unlisted/gazetteer/...` |
| same, no key | **no anonymous tier**: 403 JSON `key_required` (with CORS) |
| same, wrong key or Origin | 403 `invalid_key` / `origin_not_allowed`, as above |
| `/unlisted/gazetteer/index/unlisted.json` (anything under `unlisted/gazetteer/index/`) | keyless, like the public index; metric class `unlisted` |

HTTP details: single `Range` honoured with 206 + `Content-Range`/`Content-Length`/`Accept-Ranges` (R2 range reads;
multi-range and malformed `Range` are ignored per RFC 9110, giving a 200); suffix and open-ended ranges; 416 with
`Content-Range: bytes */size`; HEAD and `HEAD + Range: bytes=0-` answer with headers only (206 for the latter, which is what
duckdb-wasm's reliable-HEAD check needs); `ETag` passthrough, `If-Match` (412) and `If-None-Match` (304). CORS is on every
response including 403/429/404/416: `Access-Control-Allow-Origin` is the request Origin when a valid key's allow-list matches
(with `Vary: Origin`), otherwise `*`; allows `range, if-match, if-none-match`; exposes
`etag, content-range, accept-ranges, content-length, link, retry-after, x-om-usage, x-om-warn, x-om-cache`. Gazetteer responses
(public and unlisted) carry `Link: <https://storage.oceanmetrics.io/gazetteer/credits>; rel="license"` (upload an object at
`gazetteer/credits`); another prefix carries `Link: <.../<prefix>/index/credits>` only when that object exists (looked up
once per isolate per 10 minutes), and the root files none. `Content-Type` is the stored one unless it is missing or generic
(`application/octet-stream`, `binary/octet-stream`), then the extension guess (`.pmtiles` is `application/vnd.pmtiles`,
`.tif` `image/tiff`, `.parquet` `application/vnd.apache.parquet`). `Cache-Control` is the stored one, else 60 s for json
and html and 300 s otherwise; an immutable key (next section) always gets `public, max-age=31536000, immutable`.
`If-Range` (since 2026-10-23): a Range with an `If-Range` that is not the current strong ETag or the exact
`Last-Modified` date is answered with the whole 200.
`Content-Encoding` (since 2026-11-09): an object stored with an encoding (`marine-atlas/v7/app/boot.json`, put with
`Content-Encoding: gzip`) is served as stored, one layer, with that header, from R2 and from the edge copy alike: every
Response over object bytes is built by `objectResponse()` (`src/edge.ts`), which sets workerd's `encodeBody: "manual"`
when the headers carry `Content-Encoding` (left automatic, the runtime gzips the gzip again and `JSON.parse` fails after
the browser's one decode). A Range of an encoded object is a range of the stored gzip bytes with the stored header, as R2
and S3 serve it. Tests: `test/encoding.test.ts`, through the real entrypoint (`SELF`, raw wire bytes).

Keys are low-grade, rotatable attribution keys, not secrets: they sit in URLs, history and logs.

## Share links (capability paths under `atlas-restricted/`)

Since the `worker-capability` change (2026-12-03, the move of the unlisted Atlas collections off S3). A collection under
review is published at `atlas-restricted/<ULID>/<name>/...` and opened by a link that carries the URL of its
`collection.json` (`https://oceanmetrics.io/atlas/?collection=<url>`). The unguessable ULID folder is the whole secret,
as it was on S3 (any object readable by its exact path, no listing): no login, no key. `isCapabilityPath()` and
`classify()` in `src/paths.ts`, the folder rule in `handle()`; tests `test/capability.test.ts`.

- **Served without a key**: a FILE at `atlas-restricted/<ULID>/<at least one more segment>`, where the second segment
  is a well-formed ULID (26 characters of `0-9 A-H J K M N P-T V-Z`, any case). It is gated by type exactly as a public
  file: json, md, html, png, jpg, txt, csv, svg, xml are open (a wrong key is ignored); parquet, pmtiles, tif and every
  other type go through `ANON_LIMITER` (and an un-ranged parquet over `FULLFILE_BYTES` through `ANON_FULLFILE_LIMITER`);
  a key still works and still gets its tier, Origin check, rate and cap. Range, HEAD, ETag, `If-Range` and CORS are the
  public ones. A missing file is a 404 `{"error":"not_found"}`.
- **Still key-only** (403 `key_required` without a key, before any R2 call, so the answer never depends on what is
  stored): every folder URL under the prefix at any depth, whatever it would answer (the HTML listing, `?format=json`,
  `?format=json&recursive=1`, or a stored `index.html`): `/atlas-restricted/`, `/atlas-restricted/<ULID>/`,
  `/atlas-restricted/<ULID>/<name>/`, `.../items/`. So no keyless request can enumerate the ULID folders or the files
  below one; a reader needs each file's exact path, which the collection's own JSON gives. Also key-only: a second
  segment that is not a ULID (`atlas-restricted/_history/...`, which holds old copies below their ULID), the ULID
  alone without a further segment, and the whole `/unlisted/` bucket (unchanged: it has no capability paths).
  The bucket root's listing never shows `atlas-restricted/`, and the root is not listed recursively.
- **Headers**: every response under `/atlas-restricted/` (200, 206, 304, 403, 404, 405, 416, 429, a preflight)
  carries `X-Robots-Tag: noindex, nofollow`. `Cache-Control` is a mutable public file's (60 s json and html, 300 s
  otherwise); nothing under the prefix is immutable, so nothing enters the edge cache, a `v<digits>/` folder included.
- **What is recorded**: one Analytics Engine row per request, the same columns as before: class `unlisted`, the tier
  (`open` for metadata, `anonymous` for keyless data, else the key's), the Origin, and in `blob7` the object path, **ULID
  included** (as the keyless 403 and every keyed read of that path already wrote it). The dataset is readable only
  with the Cloudflare account. Nothing else keeps the path: the Worker logs nothing on a request (`console.log` only
  for an edge-cache fill, which never happens here, and the cron rollup), Workers Logs are not enabled in
  `wrangler.toml`, and no error body names the path, the ULID or a file.
- **Revoking a link**: move the collection to a new ULID folder (publish under the new one, then delete the old
  one). A ULID that leaked cannot be turned off any other way; the keyed tier is still there for a collection that
  must not rest on a link.

## Listings

Since 2026-11-13 (Ben, Marine Sensitivity R2 migration) directory listings come from the Worker, not from static
`index.html` objects (`scripts/build_browse_pages.py`, the MST notebooks' per-directory pages, which stop being written).
`src/listing.ts`, wired in `handle()`; tests `test/listing.test.ts`.

- **When**: a request path ending in `/` (or the bare `/`, the bucket root) that asks for JSON explicitly
  (`Accept: application/json` or `?format=json`), or whose `index.html` is not stored. A stored `index.html` wins for HTML
  requests only (a browser's Accept, no Accept, `?format=html`) and is served as before, so the root `/` keeps its static
  page and the ~3,944 `marine-atlas/` folders with a stored page (`marine-atlas/cog/global05/`) keep it in a browser, while
  a JSON request there gets the listing, with `index.html` as one of its objects (since 2026-11-13, the msens session).
  HEAD follows the same rule. A first page with nothing under the folder is a 404 as before.
- **What**: one page of `BUCKET.list({ prefix, delimiter: '/', cursor, limit: 1000 })` (the `UNLISTED` bucket for
  `/unlisted/gazetteer/...`): the subfolders (`delimitedPrefixes`) first, sorted, then the objects sorted by key, with size,
  `uploaded` and ETag. A folder marker object (key = the prefix) is not a row. At the root only the served public prefixes
  and root files appear (`backups/`, `atlas-restricted/`, `nc.parquet` never do).
- **HTML** by default: plain, one table, relative links (each segment percent-encoded), a `..` link (not at the root or at
  `/unlisted/gazetteer/`), the title the prefix, a `next page` link `?cursor=<cursor>` when the page is truncated, and a
  footer naming the Worker and the page cursor. No script, no inline data beyond the listing.
- **JSON** with `Accept: application/json` (an Accept that also names `text/html`, as a browser's does, gets the page) or
  `?format=json` (`?format=html` forces the page):
  `{ "prefix": "marine-atlas/v11/tables/", "folders": ["sub/"], "objects": [{ "key": "marine-atlas/v11/tables/x.csv", "size": 123, "uploaded": "2026-11-13T00:00:00.000Z", "etag": "<R2 etag, unquoted>" }], "cursor": null }`.
  `prefix` and every `key` are request paths without the leading `/` (`unlisted/gazetteer/...` for the unlisted bucket),
  so `https://storage.oceanmetrics.io/<key>` reads the object; `folders` are names relative to `prefix`; `cursor` is the
  next page's `?cursor=`, `null` on the last page.
- **Paging**: `?cursor=` is R2's `cursor` (given while `truncated`); a cursor R2 refuses is a 400 `bad_cursor`.
- **Recursive** (since 2026-12-03, `listFlat`): a JSON request with `?recursive=1` (or `true`) lists **every object under
  the prefix at any depth**, flat and paged, for a client that must see a whole tree (the msens stale-partition check,
  `msens::storage_list(recursive = TRUE)`) without walking it folder by folder or asking S3:
  `{ "prefix": "marine-atlas/v11/tables/", "recursive": true, "folders": [], "objects": [{ "key", "size", "uploaded", "etag" }], "cursor": "<cursor>" | null, "truncated": true | false, "next": "/marine-atlas/v11/tables/?format=json&recursive=1&cursor=<cursor>" | null }`.
  The rows are the folder listing's rows (`key` a request path without the leading `/`), `folders` is always empty,
  and the objects come in R2's key order, never re-sorted, so the pages join into one ordered list.
  - **Pages**: one page is one R2 `list` call without a delimiter (one subrequest, a few ms of CPU), so at most 1000
    keys, R2's limit; `?limit=<n>` asks for fewer (a whole number from 1; more than 1000 is capped at 1000; anything
    else is a 400 `bad_limit`). `truncated` says more follow; `next` is the next page's path and query, ready to
    append to the host, and `cursor` the same cursor alone. `next` carries only `format`, `recursive`, `cursor` and a
    `limit` the request named, never `?key=`: a keyed client adds its own. A folder marker object (a key ending in `/`)
    is not a row but takes a slot of its R2 page, so **a page may hold fewer rows than its limit, even none, and still
    be `truncated`**: page by `truncated` / `cursor`, never by the row count.
  - **Access, exactly the folder listing's**: the same tiers, limiter, keys and metering (class `listing`, `unlisted`
    under the two key-only prefixes; every page is one request through `ANON_LIMITER` or the key's budget).
    `/atlas-restricted/...` (a ULID folder and everything below it included) and `/unlisted/gazetteer/...` are 403
    `key_required` without a key, before any R2 call;
    `backups/` and every unserved path are 404. **The bucket root is refused** (400 `recursive_root`, before any R2
    call): the root's folder listing shows only the served prefixes and root files, and a flat listing of the whole
    bucket would walk `backups/` and `atlas-restricted/`. Under a served prefix a recursive listing holds exactly the
    objects a walk of the folder listings reaches (a test walks every prefix and compares).
  - **Not recursive**: HTML. `?recursive=1` is read only for a JSON listing; without `?format=json` or the JSON Accept
    the request is answered as before (the stored `index.html`, or the page of one folder). Nothing under the prefix
    is a 404, as for a folder; HEAD answers the GET's headers; `Cache-Control` is the folder listing's `public,
    max-age=60`, and no listing enters the edge cache.
- **Headers**: `Cache-Control: public, max-age=60`, `Vary: Accept`, `Content-Length`, CORS as on objects; HEAD answers the
  same headers with no body.
- **Tiers**: under `/unlisted/gazetteer/` and `/atlas-restricted/` a listing needs a valid key (403
  `key_required` without, `invalid_key` / `origin_not_allowed` as usual), at every depth, below a share link's ULID
  folder too, where files are keyless but folders never are (see "Share links"); elsewhere it is the anonymous tier through
  `ANON_LIMITER` (429 over the limit) or a key. `backups/` and every unserved path stay 404. `?key=` is never echoed into
  the page, its links or the JSON (so a next-page link from a keyed listing drops the key).
- **Metering**: one data point like a read: class `listing` (`unlisted` under the two key-only prefixes), the folder path
  in `blob7`, the body bytes (0 for HEAD).
- **Not cached at the edge**: `isImmutable` never matches a folder key (a listing changes as files are added).

```sh
curl -s https://storage.oceanmetrics.io/marine-atlas/v11/tables/                                    # HTML
curl -s -H 'Accept: application/json' https://storage.oceanmetrics.io/marine-atlas/v11/tables/      # JSON
curl -s 'https://storage.oceanmetrics.io/marine-atlas/v11/tables/?format=json&cursor=<cursor>'      # next page
curl -s 'https://storage.oceanmetrics.io/marine-atlas/v11/tables/?format=json&recursive=1'          # every object below, flat
curl -s 'https://storage.oceanmetrics.io<next>'                                                     # its next page (add &key= if keyed)
```

## Edge cache

R2 is in ENAM, so a reader in Europe paid a transatlantic round trip on every request (the atlas Cell pane's one 200 KB
range took 0.19 to 0.85 s from Italy). Objects whose key names their content are now kept at the Cloudflare data center
that served them (`src/edge.ts`, the Cache API `caches.default`).

Which keys: `isImmutable(key, store)` in `src/paths.ts`, a pure function with a table of cases in `test/edge.test.ts`.
Only public data files (`.parquet`, `.pmtiles`, `.tif`/`.tiff`, `.fgb`), and only these layouts (read from the bucket
on 2026-10-23):

| immutable | why |
|---|---|
| `obis-h3/v<digits>/**` | a release folder (`v20261012/species_flat/res=3/p=<cell>.parquet`, `files.parquet`) |
| `marine-atlas/**/<hash>.tif\|.pmtiles`, `marine-atlas/**/<hash>_3857.tif` | content-addressed (`cog/`, `native/`, `cog_3857/`, `v7/cog_3857/`; the marine-atlas README) |
| `atlas/<collection>/**/v<digits>/**` | a versioned folder below the collection (`aquamaps_native/registry/v2/registry.parquet`) |
| `basemap/<set>/**/v<digits>/**` | a versioned folder (`gebco/v20261023/{contours,far,core,core-sanctuaries,names}.pmtiles`, `osm/v20261023/land.pmtiles`, which the apps' basemap reads) |

Never: any JSON or other metadata type (`latest.json`, `collection.json`, `release.json`, `catalog.json`, `layers.json`,
`indicators.json`, `changes/latest.json`, the `feeds/` Atom files), `_history/`, `gazetteer/` (`<slug>/places.parquet` is
replaced per version; there is no `<slug>/<semver>/` folder), `basemap/gebco/*.pmtiles` and `basemap/osm/land.pmtiles`
(`build_gebco.sh` rebuilds them in place under the same names), `indicators/`, `issues/`, the root files,
`atlas-restricted/` and the whole unlisted bucket. These keep their headers above.

**The contract for publishers**: a key that matches is never rewritten with other bytes. An amendment adds files or
starts a new version folder (`obis-h3/v<next>/`). The release `v20261012` was amended in place twice on 2026-10-23
(obisindicators 0.11 and 0.12) before this cache existed; after it, a browser keeps such a file for a year. A mistake at
the edge is fixable (Cloudflare dashboard, Caching > Purge, by URL: the cache key is the public URL without the query,
`https://storage.oceanmetrics.io/<key>`, and for an object over the cap each block's URL,
`https://storage.oceanmetrics.io/<key>?om-block=1048576-<i>` for i from 0 to size/1 MiB; or Purge Everything); a
browser's copy is not.

How (for an immutable key, after the key, Origin, limit and cap checks, which are unchanged; so a copy is only ever
served to a request that passed them, and every hit writes its Analytics Engine row like any other response):

- The response carries `Cache-Control: public, max-age=31536000, immutable` and `X-OM-Cache: hit | miss | pass`
  (exposed to CORS). `cf-cache-status` is not set: Cloudflare does not cache a Worker's own responses.
- Lookup of the whole object under its public URL. A hit answers GET and HEAD from the copy: `If-None-Match`/`If-Match`
  and the date preconditions, `If-Range`, single ranges (open-ended, suffix, 416) sliced from the copy, the same
  headers as from R2, CORS applied after (so the echoed Origin of a key is never stored).
- A miss answers from R2 as before. When the object is at most `EDGE_CACHE_MAX_BYTES` (8 MiB) the whole object is
  stored after the response (`ctx.waitUntil`): an un-ranged GET tees its body into the cache, a ranged GET or a HEAD
  fetches the whole object from R2 in the background (skipped if its ETag changed; one fill per key per isolate).
- Over the cap (the basemap PMTiles, large COGs and parquet): the object is kept as aligned blocks of
  `EDGE_BLOCK_BYTES` (1 MiB; block i is bytes `[i MiB, (i+1) MiB)`, the last one short), each under its own key, the
  public URL plus `?om-block=1048576-<i>` (an object's own key never has a query, since `?` in a name is escaped, so a
  block key cannot be an object's, and the request's `?key=` never reaches either). A GET with one bounded range
  `bytes=a-b` touching at most `EDGE_BLOCK_MAX_BLOCKS` (8) blocks looks the blocks up alongside the whole copy; when
  all are there it is a `206` from them with no R2 call (`X-OM-Cache: hit`: the total size in `Content-Range` is stored
  with each block; ETag, Last-Modified, type and a stored Content-Encoding come from the block; If-None-Match/If-Match
  and the date preconditions are evaluated against them as on a whole copy; an If-Range that does not match reads
  the whole object from R2 as before). When any block is missing R2 answers (`miss`) and the missing blocks are stored
  after the response: one aligned R2 read per run of missing blocks, only if the object's ETag is still the one R2
  just answered with, one fill per block per isolate; a block of another ETag counts as missing; a failed store only
  skips the copy. Why 1 MiB: the basemap's ranges are 16 KiB (the PMTiles header) and 90 to 280 kB (tiles), so a range
  touches 1.1 to 1.3 blocks on average, a miss reads at most 2 MiB from R2 in the background, and one block holds about
  five neighbouring tile ranges (PMTiles orders tiles along a Hilbert curve).
- Still passed through to R2 every time (`X-OM-Cache: pass`, with the immutable header, so only the browser keeps
  them): over the cap, a suffix (`bytes=-n`) or open-ended (`bytes=a-`) range (which blocks they need depends on the
  size), a range of more than 8 blocks, a multi-range or un-ranged GET, and HEAD.
- The Cache API stores a block without Content-Encoding (the header is kept as `x-om-content-encoding` and restored
  when served), so an encoded object's blocks are its stored bytes, served as a range of them with the stored header.
- Off on the workers.dev preview (its Cache API stores nothing, so a fill would only add R2 reads): the preview sends
  the immutable header and `X-OM-Cache: pass`, and its timings are the R2 baseline.

The cache is per data center and Cloudflare evicts what is not read, so the first reader of a file at a data center
pays the R2 round trip and the next ones do not. For blocks that first reader also pays one background Class B read per
run of missing blocks (R2 has no egress fee): each of a map load's ~26 basemap ranges fills one or two 1 MiB blocks, so
the first load at a data center reads up to about 26 to 52 MiB from R2 in the background (less where ranges share a
block), and the Cache API holds those blocks until Cloudflare evicts them.

After a deploy, `node scripts/edge-probe.mjs https://storage.oceanmetrics.io` issues the basemap's 26-range pattern
twice (GET only) and prints the `X-OM-Cache` counts and time to headers of each pass: before blocks both passes are
`pass`; with them the first is mostly `miss` and the second `hit`.

## Metering

One Analytics Engine data point per request (every response, errors included):

| field | content |
|---|---|
| `index1` | key id, or `anon` |
| `blob1`..`blob7` | key id (`''` if keyless), app, class (`stac`/`parquet`/`pmtiles`/`tif`/`data`/`other`/`fullfile`/`unlisted`/`listing`), Origin, tier (`anonymous`, `open` for keyless content, else the key's tier), method, object path (prefixed `unlisted/` for the unlisted bucket) |
| `blob8` | prefix, so usage reads per catalog: the first segment of the object path (`gazetteer`, `indicators`, `atlas`, `obis-h3`, `basemap`, `marine-atlas`, `issues`, `atlas-restricted`, `unlisted`), `root` for the root files, or the request path's first segment when the path is not served (`backups` shows probing) |
| `double1`, `double2` | response bytes (the declared body length: a ranged GET is its range, HEAD/304/errors are 0), HTTP status |

Bytes are charged when the response starts, not when the body finishes, so an aborted download over-counts slightly.

Caps use `usage:<key>:<YYYY-MM>` in KV, written by the scheduled handler (`*/15 * * * *`). **The rollup in
`src/meter.ts` (`rollupUsage`) is a stub**: it builds the Analytics Engine SQL (`SUM(_sample_interval * double1)` grouped by
`blob1` since the start of the UTC month) and is unit-tested against a fake fetch, but it has never run against the real API
and needs `CF_ACCOUNT_ID` plus the `CF_API_TOKEN` secret to do anything. The 80 % email and a D1 history table are not built.
Consequence: a cap is enforced with up to ~15 minutes of lag, and it is a billing guard, not a hard real-time limit.

## Develop and test

```sh
cd worker
npm install
npm test            # vitest + @cloudflare/vitest-plugin (workerd via miniflare), 385 tests
npm run typecheck
```

Tests use the real local R2 and KV from `wrangler.toml` with fake Analytics Engine and rate-limit bindings.
`test/prefixes.test.ts` is the table per prefix and type (keyless metadata, public data keyed and anonymous, restricted
keyed, `backups/` 404, the root files, the folder index rewrite); `test/listing.test.ts` the folder listings and the
recursive ones (paging, the cursor, 2,500 objects over three pages, the refused root, the key-only prefixes);
`test/capability.test.ts` the share links (the ULID rule, keyless files by type, every folder form still 403, the
stored `index.html`, `_history/`, the unlisted bucket, the robots header, the metric row), with made-up ULIDs. In a sandbox
where the default temp dir is read-only, run with `TMPDIR=<writable dir> npm test`. The tests need no Cloudflare login.
(`@cloudflare/vitest-pool-workers` is deprecated and renamed `@cloudflare/vitest-plugin`; this uses the new one.)

## Deploy runbook

1. **BEN-DOES** Create/choose the Cloudflare account; add `oceanmetrics.io` as a zone (import DNS records, then switch
   nameservers at the registrar). Diff the Caddyfile before cutover (plan section 9, Migration).
2. **BEN-DOES** `npx wrangler login` (inside `worker/`).
3. **BEN-DOES** R2 bucket: `npx wrangler r2 bucket create oceanmetrics-io-public-enam --location enam` (R2 names cannot
   contain dots, hence `-io-`; the US buckets `-enam` are the default since 2026-10-23, Ben; the first EEUR buckets
   `oceanmetrics-io-public` and `oceanmetrics-io-unlisted` are no longer bound and are kept until Ben deletes them). Then `rclone sync` the S3 bucket's `gazetteer/` prefix into it, keeping the `gazetteer/` key prefix. Set the
   object `Content-Type` as you copy (`.parquet`, `.pmtiles`, `.json`); the Worker falls back to an extension guess. Upload
   `gazetteer/credits` (the licence/credits page the Link header points to). Do not add public access or CORS rules to the
   bucket: the Worker is the only reader.
   Second bucket `oceanmetrics-io-unlisted-enam` (binding `UNLISTED`; the EEUR original was created 2026-10-22): the unlisted Marine Regions copies
   (`gazetteer/<slug>/places.parquet`, `places.pmtiles`, `provenance.json`, `README.md`, and `gazetteer/index/unlisted.json`),
   uploaded per release with rclone as in `catalog/staging/RUNBOOK_PUBLISH.md` "Unlisted copies" (parquet with
   `--header-upload 'Content-Type: application/vnd.apache.parquet'`). Same rule: no public access, the Worker is the only reader.
4. **BEN-DOES** KV: `npx wrangler kv namespace create KEYS`, paste the printed id over `REPLACE_WITH_KV_NAMESPACE_ID` in
   `wrangler.toml`.
5. **BEN-DOES** Analytics Engine: enable it for the account (dashboard, Workers > Analytics Engine); the dataset
   `om_gazetteer` is created on first write.
6. **BEN-DOES** Rate-limit bindings: nothing to create, they are declared in `wrangler.toml` (`ANON_LIMITER` 1200 requests per
   60 s per IP; `ANON_FULLFILE_LIMITER` 60 full-file reads per 60 s per IP; `KEY_LIMITER` 1200 per 60 s per key).
   `namespace_id` values are arbitrary numbers unique in the account. The anonymous numbers are sized from a measured
   Place page load (about 108 requests: gazetteer, layer tiles, GEBCO basemap ranges, values; one DuckDB query on an
   archive is 5 to 30+ requests, see the spike), so tune them from `blob5 = 'anonymous'` rows.
7. **BEN-DOES** Rollup (optional until you want caps): `npx wrangler secret put CF_API_TOKEN` (token with Account >
   Account Analytics > Read) and uncomment/set `CF_ACCOUNT_ID` in `[vars]`.
8. **BEN-DOES** `npx wrangler deploy` (stages on the `*.workers.dev` URL; check `curl -I <url>/gazetteer/catalog.json`).
   Stage on `storage-next.oceanmetrics.io` first as the plan says, by temporarily setting the route pattern to it.
9. **BEN-DOES** Production route once DNS is in Cloudflare: uncomment `routes` in `wrangler.toml`
   (`storage.oceanmetrics.io/*`), deploy, then retire the Caddy VM after a week.
10. Smoke test (replace the key): `curl -sI -H 'Range: bytes=0-' 'https://storage.oceanmetrics.io/gazetteer/<collection>/places.parquet?key=<id>'`
    should be `206` with `Content-Range`. Unlisted: `curl -sI -H 'Range: bytes=0-1023' '<url>/unlisted/gazetteer/mr_eez/places.parquet?key=<id>'`
    is `206`, and `403` (`key_required`) without the key. Other prefixes:
    `curl -sI -H 'Range: bytes=0-16383' <url>/basemap/gebco/far.pmtiles` is `206` `application/vnd.pmtiles`;
    `<url>/atlas/aquamaps_eov/collection.json` and `<url>/obis-h3/latest.json` `200`; `<url>/marine-atlas/` `200` html;
    `<url>/atlas-restricted/x` `403` `key_required`; `<url>/backups/` and `<url>/backups/anything` `404`.
    Share links (take `<ULID>/<name>` from a link in hand, never write one down here):

    | request | expect |
    |---|---|
    | `curl -sI <url>/atlas-restricted/<ULID>/<name>/collection.json` | `200` `application/json`, `x-robots-tag: noindex, nofollow` |
    | `curl -sI -H 'Range: bytes=0-99' <url>/atlas-restricted/<ULID>/<name>/<a .parquet, .pmtiles or .tif of it>` | `206` with `Content-Range` |
    | `curl -sI <url>/atlas-restricted/<ULID>/<name>/`, the same with `?format=json` and `?format=json&recursive=1` | `403` (`key_required`) |
    | `curl -sI <url>/atlas-restricted/<ULID>/` and `<url>/atlas-restricted/` | `403` |
    | `curl -sI <url>/atlas-restricted/_history/` and any file below it | `403` |
    | `curl -sI '<url>/atlas-restricted/<ULID>/<name>/?format=json&key=<id>'` | `200`, the listing |
    | `curl -sI <url>/atlas-restricted/0123456789ABCDEFGHJKMNPQRS/x.json` (a made-up ULID, no secret needed) | `404`: the capability rule is live (`403` from a Worker deployed before it) |

    Client reminder from the spike: duckdb-wasm >= 1.30 must open with
    `db.open({filesystem:{forceFullHTTPReads:false}})` or it downloads whole files (these show up as `fullfile`).

## Minting keys

A key is a KV entry `key:<id>`. The id is 8 to 64 chars of `A-Za-z0-9_-`; `openssl rand -hex 12` is fine. Value fields:
`app`, `origins` (list; `*` is a wildcard inside a pattern, an empty/missing list allows any Origin), `monthly_cap_bytes`
(0/missing = uncapped), `soft_pct` (default 0.8), `tier`, `disabled`. **BEN-DOES** (needs the account):

```sh
mint() {  # mint <app> <tier> <monthly_cap_bytes> <origin>...
  local app=$1 tier=$2 cap=$3; shift 3
  local id; id=$(openssl rand -hex 12)
  local origins; origins=$(printf '%s\n' "$@" | jq -R . | jq -sc .)
  npx wrangler kv key put --binding KEYS "key:$id" \
    "$(jq -nc --arg app "$app" --arg tier "$tier" --argjson cap "$cap" --argjson o "$origins" \
        '{app:$app, tier:$tier, monthly_cap_bytes:$cap, origins:$o}')" && echo "$app  key=$id"
}

# proposed free-tier cap 200 GB/month each (revisit after a month of logs); confirm each site's real origins first
mint erddap-places  free 214748364800 https://oceanmetrics.io http://localhost:*
mint obis-hex       free 214748364800 https://oceanmetrics.io http://localhost:*
mint calcofi-explore free 214748364800 https://calcofi.io http://localhost:*
mint msens-atlas    free 214748364800 https://marinesensitivity.org https://app.marinesensitivity.org https://preview.marinesensitivity.org http://localhost:*
```

Origins are scheme + host (+ port), never a path: `https://oceanmetrics.io` covers `/erddap-places/` and `/obis-hex/`.
Put each id in that app's config as `?key=<id>` on its parquet/pmtiles URLs. Rotate: mint a new id, ship it, then
`npx wrangler kv key put --binding KEYS key:<old> '{"app":"...","disabled":true}'`. Inspect/raise a cap:
`npx wrangler kv key get --binding KEYS key:<id>`, then put the edited JSON back (the Worker caches key reads 60 s).
Usage for a key: `npx wrangler kv key get --binding KEYS usage:<id>:<YYYY-MM>`.

# Areas for species distribution models (`sdm:areas`)

Design note, 2026-12-03, branch `feat/sdm-areas`. Nothing described here is published yet.

The STAC extension `stac-sdm` 1.1.0 lets a model name the areas that limited it (`sdm:areas`: where background
points were drawn, where the output is masked) by a `gazetteer` URL and `ids`
([Area Object](https://github.com/oceanmetrics/stac-sdm#area-object)). This note says which sets of areas this
gazetteer holds for that, how to write the ids, and what is proposed for the places that WoRMS documented
distributions refer to.

| set | `scheme` | collection | ids | state |
|---|---|---|---|---|
| FAO major fishing areas | `fao_areas` | `fao_major_areas` | `FAO:<code>`, 19 | published (1.0.0) |
| Marine biogeographic realms, Costello et al. 2017 | `marine_realms` | `costello_marine_realms` | `COSTELLO2017:<realm>`, 30 | built to staging on this branch, not published |
| Places of WoRMS documented distributions | `worms_distribution` | `mr_eez`, `mr_eez_iho`, `mr_goas`, ... | `MRGID:<n>` | 515 of 3,224 MRGIDs are here (see below) |
| IUCN range maps | `iucn_range` | none | none | out: no redistribution right |

## How to write `sdm:areas` against this gazetteer

Use the `place_id` exactly as the index holds it (upper-case authority, a colon, the source's own id).

FAO major fishing areas (resolves today):

```json
{"roles": ["mask"], "scheme": "fao_areas", "gazetteer": "https://oceanmetrics.io/places",
 "ids": ["FAO:21", "FAO:27"],
 "citation": "FAO. 2024. FAO Major Fishing Areas for Statistical Purposes. https://www.fao.org/fishery/geonetwork?uuid=ac02a460-da52-11dc-9d70-0017f293bd28"}
```

Marine realms (the ids resolve only once `costello_marine_realms` is published):

```json
{"roles": ["background", "mask"], "scheme": "marine_realms", "gazetteer": "https://oceanmetrics.io/places",
 "ids": ["COSTELLO2017:3", "COSTELLO2017:11"],
 "citation": "Costello et al. (2017). Nature Communications 8, 1057. https://doi.org/10.1038/s41467-017-01121-2"}
```

WoRMS documented distributions, when every place is one this gazetteer holds (EEZs, EEZ and IHO intersects, the ten
oceans of `mr_goas`). The number after `MRGID:` is the Marine Regions MRGID that WoRMS gives, unchanged:

```json
{"roles": ["mask"], "scheme": "worms_distribution", "gazetteer": "https://oceanmetrics.io/places",
 "ids": ["MRGID:8456", "MRGID:25281"]}
```

WoRMS documented distributions in general (recommended today, because most of the places are not here yet: an IHO
sea area such as the Gulf of Mexico, 4288, or a nation such as Madagascar, 7963). Name Marine Regions as the
gazetteer and give the MRGIDs as integers; one Area Object should not mix two gazetteers:

```json
{"roles": ["mask"], "scheme": "worms_distribution", "gazetteer": "https://www.marineregions.org",
 "ids": [8456, 4288, 7963]}
```

Each of those resolves at `http://marineregions.org/mrgid/<id>` (content-negotiated; JSON-LD with the name, place
type, bounding box and links to the geometry), checked 2026-12-03.

## Where a client resolves an id today

There is no HTTP endpoint that answers one `place_id`. `https://oceanmetrics.io/places` is the site; the data is
under `https://storage.oceanmetrics.io/gazetteer/`, and the site serves no file that points from one to the other
(`/places/layers.json` and `/places/catalog.json` are 404). What exists:

- **A person**: `https://oceanmetrics.io/places/p/<place_id>`, e.g. `https://oceanmetrics.io/places/p/FAO:27`. It
  is a page of the single-page app: GitHub Pages answers it with the app under HTTP status 404 (only the 18
  sanctuaries have a prerendered 200 page), so it works in a browser and not for a program.
- **A program, the record**: the row of `https://storage.oceanmetrics.io/gazetteer/index/places_index.parquet`
  with that `place_id` (unique across the index: 49,518 rows, 49,518 ids on 2026-12-03). It gives `collection`,
  `name`, `place_type`, `bbox`, `source_id` and `url` (the place's page at its source).
- **A program, the geometry**: for a collection of ours (`kind: "vector"` in
  `https://storage.oceanmetrics.io/gazetteer/index/layers.json`), the row with that `place_id` in the layer's
  `parquet` URL, `https://storage.oceanmetrics.io/gazetteer/<collection>/places.parquet`. For a Marine Regions
  reference collection (`kind: "raster"`) we serve no geometry: the layer's `raster.feature_url`, with the index
  row's `source_id` in place of `{source_id}`, fetches that one boundary from VLIZ.
- **JavaScript**: `getPlace(id)` of `@oceanmetrics/places` does the two reads above.

```sql
-- DuckDB (httpfs): the record, then the geometry
SELECT place_id, name, collection, url
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/index/places_index.parquet')
WHERE place_id IN ('FAO:27', 'MRGID:8456');
SELECT place_id, name, geometry
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/fao_major_areas/places.parquet')
WHERE place_id = 'FAO:27';
```

## WoRMS documented distributions: what was measured

A WoRMS distribution record ties a taxon (AphiaID) to a Marine Regions place (MRGID). The WoRMS monthly download
holds taxonomy only; the bulk source is the ChecklistBank export of WoRMS (dataset 2011, CC BY 4.0),
`distribution.txt`: `taxonID`, `locationID` (`http://marineregions.org/mrgid/<n>`), `locality`, `occurrenceStatus`,
`establishmentMeans`, `Invasiveness`, `eventDate`, `source`, `occurrenceRemarks`, `countryCode`.

- Whole export (version 2026-07-02): 1,229,517 records, 481,904 taxa, 7,626 distinct MRGIDs. 699 of those MRGIDs
  are in this gazetteer (210,654 records, 17%).
- The 16,883 taxa scored by the Marine Sensitivity project (v11; synonyms folded onto the accepted name): 13,134
  have at least one record; 135,670 records name 3,224 distinct MRGIDs of 156 Marine Regions place types.
- Of those 3,224 MRGIDs, **515 are in this gazetteer** (46% of the records): 215 in `mr_eez`, 288 in `mr_eez_iho`,
  9 in `mr_goas`, 1 each in `mr_high_seas`, `mr_territorial_seas`, `mr_world_heritage_marine`. **2,709 are
  missing** (54% of the records); 110 of the missing ones carry 50,035 of the 73,514 missing records, and 1,981
  have fewer than 10 records each.
- `fao_major_areas` shares no id with them: WoRMS names the 19 FAO major areas by MRGID (8738 to 8756, 1,652
  records), this gazetteer by FAO code. The names pair one to one (8753 "Atlantic, Northeast" = `FAO:27`), so a
  19-row crosswalk would cover them.

| Marine Regions place type | MRGIDs | records | MRGIDs here | records here | MRGIDs missing | records missing |
|---|---:|---:|---:|---:|---:|---:|
| EEZ | 204 | 50,863 | 204 | 50,863 | 0 | 0 |
| IHO Sea Area | 95 | 16,151 | 8 | 1,892 | 87 | 14,259 |
| Marine Ecoregion of the World (MEOW) | 222 | 11,834 | 0 | 0 | 222 | 11,834 |
| Marine Region (EEZ and IHO intersect) | 303 | 10,175 | 288 | 8,686 | 15 | 1,489 |
| General Sea Area | 104 | 10,095 | 1 | 8 | 103 | 10,087 |
| Nation | 83 | 7,852 | 0 | 0 | 83 | 7,852 |
| Archipelago | 106 | 5,072 | 0 | 0 | 106 | 5,072 |
| Island | 260 | 3,296 | 0 | 0 | 260 | 3,296 |
| Gulf | 28 | 1,965 | 0 | 0 | 28 | 1,965 |
| FAO Major Marine Fishing Areas | 19 | 1,652 | 0 | 0 | 19 | 1,652 |
| Bay | 173 | 1,363 | 0 | 0 | 173 | 1,363 |
| General Region | 117 | 1,329 | 0 | 0 | 117 | 1,329 |
| 144 other types | 1,510 | 14,023 | 14 | 707 | 1,496 | 13,316 |
| all 156 | 3,224 | 135,670 | 515 | 62,156 | 2,709 | 73,514 |

239 of the 3,224 MRGIDs are deprecated ones that Marine Regions redirects to an accepted record.

Where the tables are (owner's machine, not in any repo): the export in
`~/_big/msens/raw/marinespecies.org/checklistbank.org_dataset-2011_v2026-07-02/distribution.txt`; the check of
2026-12-01 in `~/_big/msens/derived/worms_dist_check_2026-12-01/` (`scored_bulk_coverage.csv`: the scored taxa;
`mrgid_freq_scored.csv`: MRGID, locality, records, taxa; `mr_records.csv`: the Marine Regions record of each MRGID,
with `placeType`). The counts against this gazetteer use the published index and `crosswalk.parquet` of 2026-11-30.

## Proposal: how the gazetteer should hold these places

1. **One reference index of MRGID records, not one collection per place type.** A collection `mr_gazetteer`:
   one geometry-free row per MRGID that a WoRMS distribution names and no product collection already holds
   (`place_id` is unique across the index, so `MRGID:8456` stays in `mr_eez`). 156 place types for 3,224 ids is no
   basis for collections: most types are a handful of bays, towns or islands with no product layer, no tile
   service and no release of their own. The source layer, which is the unit of a collection here, is the Marine
   Regions gazetteer itself (one REST service, one licence statement), so one collection is what the rule asks for.
2. **`place_id` stays `MRGID:<n>`** (pattern `^MRGID:\d+(:[a-z0-9-]+)?$`, as the ten `mr_*` configs, the crosswalk
   column `mrgid` and `fao_high_seas.high_seas_id` already use it). Rows carry the preferred name, the Marine
   Regions `placeType` as a native column (`mr_place_type`; the collection's own `place_type` would be one new
   value, `gazetteer_record`), the record's bounding box or point, `mrgid_uri`, the accepted MRGID for a
   deprecated one, and `url` (`https://www.marineregions.org/gazetteer.php?p=details&id=<n>`).
3. **Geometry is never copied.** As for the `mr_*` reference collections: public metadata and index rows, one
   boundary at a time from the publisher
   (`https://marineregions.org/rest/getGazetteerGeometries.jsonld/<mrgid>/`, which answered for Madagascar, 7963;
   the WFS layer `MarineRegions:gazetteer_polygon` held none of the five ids tried).
4. **Product collections only where a product layer exists and its own licence is settled.** IHO Sea Areas v3
   (`MarineRegions:iho`), MEOW, LME, Longhurst and the country polygons are third-party products that Marine
   Regions redistributes; `catalog/staging/RUNBOOK_mr.md` lists them as not ingested, licence unconfirmed. They
   would follow the `sources/marineregions/*.yml` pattern (a `reference:` block on VLIZ's cached tiles) once that
   is answered, and would then take their MRGIDs out of `mr_gazetteer`.
5. **FAO**: add the 19 MRGIDs to `index/crosswalk.parquet` for `FAO:<code>`, so a WoRMS record on 8753 finds
   `FAO:27`. The crosswalk is filled from a native `mrgid` column today, and the FAO layer has none: a small
   `crosswalk:` map in `sources/fao/major_areas.yml` and its test.
6. **The taxon to place table is a values table, not a place layer.** It belongs outside the collections, keyed
   by `place_id`, the way the OBIS tables are (`obis-h3/<release>/place_exact/coll=<collection>/...`): for example
   `worms-distribution/<export date>/taxon_place.parquet` under the storage host with `aphia_id`,
   `accepted_aphia_id`, `place_id` (`MRGID:<n>`), `mrgid`, `occurrence_status`, `establishment_means`, `source`,
   plus the export's citation and CC BY 4.0. A model then cites the places in `sdm:areas` and the table is how it
   found them. No geometry is in it, so the Marine Regions restriction does not apply; whether to republish WoRMS
   rows in bulk is a separate question for WoRMS (below).

Not built on this branch, and why: `mr_gazetteer` is not an existing pattern (a `reference:` block needs
`reference.tiles`, there is no fetcher for the gazetteer REST service, and `place_type` is one value per
collection), and it widens what was agreed with VLIZ on 2026-10-16 (their data products) to their gazetteer
records. The product collections wait on the licences in point 4.

## Decisions for the owner

- **Realm ids before the first publish** (ids never change afterwards): `COSTELLO2017:<n>` follows
  `<authority>:<source_id>`; the `stac-sdm` README example shows `marine_realms:3` and `fao:21` with
  `example.org`, which are not this gazetteer's forms. Keep `COSTELLO2017`, or choose another prefix now.
- **Realm names**: the shapefile holds numbers only. The names are the classification labels of the paper's
  Figure 1 as printed ("Tropical W Atlantic", "Argentina"); its "seas' group" labels ("Caribbean & Gulf of
  Mexico", "Rio de La Plata") are the alternative.
- **Publish `costello_marine_realms`** (Tier 1, CC BY 4.0 on the dataset record; evidence in the YAML). Nothing
  was uploaded. The weekly sync never publishes a collection that is not published yet.
- **Ask VLIZ** whether a public, geometry-free index of gazetteer records (id, name, place type, bounding box, link
  back) for about 7,600 MRGIDs is within "a public index", and which licence covers IHO Sea Areas v3, MEOW, LME
  and the country polygons as reference collections.
- **Ask WoRMS** (also VLIZ) whether a derived taxon to place table may be republished under CC BY 4.0 with the
  ChecklistBank citation; the export's own page sends people who want a full copy to the WoRMS user request form.
- **A machine-readable way from `https://oceanmetrics.io/places` to an id**: today a client has to know the
  storage base. Either `sdm:areas` documents should name the storage URL, or the site should serve a pointer to it.

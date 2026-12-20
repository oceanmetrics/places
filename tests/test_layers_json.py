"""scripts/build_layers_json.py: the exact manifest row for a synthetic collection, the merge and the offline paths."""
import importlib.util
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "build_layers_json.py"
spec = importlib.util.spec_from_file_location("build_layers_json", SCRIPT)
bl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bl)

COLL = {
  "type": "Collection", "id": "acme_leases", "stac_version": "1.1.0", "title": "Acme leases",
  "description": "x", "license": "CC-PDDC",
  "links": [
    {"rel": "pmtiles", "href": "./places.pmtiles", "type": "application/vnd.pmtiles", "pmtiles:layers": ["acme_leases"]},
    {"rel": "license", "href": "https://example.org/pd", "type": "text/html"},
  ],
  "assets": {"places-tiles": {"href": "./places.pmtiles", "type": "application/vnd.pmtiles"}},
  "geoparquet:geometry_type": "MultiPolygon", "geoparquet:feature_count": 7, "table:row_count": 7,
  "updated": "2026-10-01T12:00:00Z", "pmtiles:layers": ["acme_leases"],
  "extent": {"spatial": {"bbox": [[-125.0, 32.0, -117.0, 42.0]]}},
  "providers": [{"name": "Acme Agency", "roles": ["producer", "licensor"], "url": "https://acme.example/"},
                {"name": "Ocean Metrics LLC", "roles": ["processor", "host"], "url": "https://oceanmetrics.io"}],
  "gazetteer:authority": "ACME", "gazetteer:place_type": "lease",
  "gazetteer:attribution": "Acme Agency, via   MarineCadastre. Public domain. Processed by Ocean Metrics.",
  "gazetteer:provenance": {"version": "1.0.3"},
}


def test_row_exact():
  row = bl.layer_row(COLL)
  assert row == {
    "slug": "acme_leases", "title": "Acme leases", "collection": "acme_leases", "kind": "vector", "raster": None, "display": None,
    "pmtiles": "https://storage.oceanmetrics.io/gazetteer/acme_leases/places.pmtiles",
    "source_layer": "acme_leases", "geom_type": "MultiPolygon", "n": 7,
    "updated": "2026-10-01T12:00:00Z", "version": "1.0.3",
    "paint": {"fill": {"fill-color": "#e08a1e", "fill-opacity": 0.45},
              "line": {"line-color": "#a85f00", "line-width": 1}},
    "authority": "ACME", "place_type": "lease", "bbox": [-125.0, 32.0, -117.0, 42.0],
    "attribution": "Acme Agency, via MarineCadastre. Public domain. Processed by Ocean Metrics.",
    "attribution_html": '<a href="https://acme.example/">Acme Agency</a>, via MarineCadastre. Public domain. Processed by Ocean Metrics.',
    "license": "CC-PDDC", "license_url": "https://example.org/pd",
    "citation": "Acme Agency, via MarineCadastre. Public domain. Processed by Ocean Metrics. Acme leases, v1.0.3. "
                "Ocean Metrics gazetteer, 2026. https://storage.oceanmetrics.io/gazetteer/acme_leases/",
    "source_link": None,
    # an older collection (no layer status, no parquet asset, no ledger) keeps the new keys, all null
    "status": None, "status_history": None, "status_label": None, "search_rank": 0, "series": None, "created": None,
    "source_date": None, "parquet": None, "parquet_sha256": None, "h3": None,
    "access": "public",                       # no `gazetteer:access` in an older collection
  }


REF = {
  "type": "Collection", "id": "mr_eez", "stac_version": "1.1.0", "title": "Marine Regions EEZ (v12)", "license": "CC-BY-4.0",
  "links": [], "assets": {}, "geoparquet:geometry_type": "MultiPolygon", "geoparquet:feature_count": 285,
  "extent": {"spatial": {"bbox": [[-180.0, -85.5, 180.0, 87.0]]}},
  "gazetteer:authority": "MRGID", "gazetteer:place_type": "eez",
  "gazetteer:attribution": "Flanders Marine Institute (2023). Maritime Boundaries Geodatabase, version 12.",
  "gazetteer:raster": {"tiles": "https://geo.example/wmts?LAYER=eez&TILEMATRIX=EPSG:900913:{z}&TILEROW={y}&TILECOL={x}",
                       "maxzoom": 12, "link": "https://www.marineregions.org/eez.php"},
}


def test_reference_collection_is_a_raster_row_with_no_files_of_ours():
  # marine regions asked us not to republish their products (2026-10-16): the map draws their own tiles
  row = bl.layer_row(REF)
  assert row["kind"] == "raster"
  assert row["raster"] == {"tiles": [REF["gazetteer:raster"]["tiles"]], "tile_size": 256, "minzoom": 0, "maxzoom": 12,
                           "link": "https://www.marineregions.org/eez.php", "feature_url": None,
                           "info_url": None, "info_id": None}
  assert row["pmtiles"] is None and row["source_layer"] is None and row["parquet"] is None and row["h3"] is None
  assert row["paint"] == {"raster": {"raster-opacity": 0.8}}
  assert row["n"] == 285 and row["license"] == "CC-BY-4.0"
  assert bl.is_map_layer(REF) and not bl.has_pmtiles(REF)
  assert not bl.is_map_layer({**REF, "gazetteer:raster": {"tiles": []}})


def test_source_link_from_the_collection_or_its_publisher_page():
  # every row links back to its source gazetteer (marine regions, navigator) for credit (2026-10-19)
  assert bl.source_link({**REF, "gazetteer:source_link": {"href": "https://www.marineregions.org/", "title": "Marine Regions"}}) \
    == {"href": "https://www.marineregions.org/", "title": "Marine Regions"}
  old = {**COLL, "links": COLL["links"] + [{"rel": "via", "href": "https://acme.example/data", "type": "text/html",
                                              "title": "Upstream publisher page"}]}
  assert bl.source_link(old) == {"href": "https://acme.example/data", "title": "Acme Agency"}
  assert bl.layer_row(old)["source_link"] == {"href": "https://acme.example/data", "title": "Acme Agency"}


def test_h3_is_advertised_only_for_the_parquet_it_was_built_from(tmp_path):
  rows = [{"slug": "a", "parquet_sha256": SHA_NEW}, {"slug": "b", "parquet_sha256": SHA_NEW},
          {"slug": "c", "parquet_sha256": None}, {"slug": "d", "parquet_sha256": SHA_NEW}]
  mans = {"a": {"places_sha256": SHA_NEW}, "b": {"places_sha256": SHA_OLD}, "c": {"places_sha256": None}}
  got = bl.attach_h3(rows, mans, "https://x.test/g/")
  assert [r["h3"] for r in got] == ["https://x.test/g/a/h3/membership.json", None, None, None]
  # the local build wins over the published one; a slug with neither is absent
  (tmp_path / "a" / "h3").mkdir(parents=True)
  (tmp_path / "a" / "h3" / "membership.json").write_text(json.dumps({"places_sha256": "local"}))
  pub = {"https://x.test/g/a/h3/membership.json": {"places_sha256": "pub"},
         "https://x.test/g/b/h3/membership.json": {"places_sha256": "pub"}}
  def fetch(u):
    if u not in pub:
      raise OSError("404")
    return pub[u]
  assert bl.h3_manifests(["a", "b", "c"], tmp_path, "https://x.test/g/", fetch) == \
    {"a": {"places_sha256": "local"}, "b": {"places_sha256": "pub"}}


SHA_OLD, SHA_NEW = "a" * 64, "b" * 64
NOTICE = "https://boem.test/notice"
RESCINDED = {
  **COLL, "id": "boem_wind_planning_rescinded", "title": "BOEM offshore wind planning areas",
  "assets": {**COLL["assets"], "places": {"href": "./places.parquet", "type": "application/vnd.apache.parquet",
                                          "file:checksum": "1220" + SHA_NEW, "roles": ["data"]}},
  "gazetteer:status": {"value": "rescinded", "date": "2025-07-30", "source": NOTICE, "note": "BOEM notice"},
  "gazetteer:status_history": [{"date": "2025-07-30", "value": "rescinded", "source": NOTICE, "note": "BOEM notice"}],
  "gazetteer:provenance": {"version": "1.1.0", "sources": [
    {"component": "outline", "data_last_edit": "2025-02-20T16:17:31Z"},
    {"component": "block", "data_last_edit": "2025-02-20T16:28:20Z"}, {"component": "x", "data_last_edit": None}]},
}
LEDGER = {"current_version": "1.0.0", "versions": [
  {"version": "1.0.0", "created": "2026-10-08T14:58:54.296318Z", "assets": {"places.parquet": {"sha256": SHA_OLD}}}]}


def test_row_layer_status_versions_and_parquet_pin():
  row = bl.layer_row(RESCINDED, ledger=LEDGER)
  sub = {k: row[k] for k in ("title", "status", "status_history", "status_label", "created", "updated", "source_date",
                             "version", "parquet", "parquet_sha256")}
  assert sub == {
    "title": "BOEM offshore wind planning areas",
    "status": {"value": "rescinded", "date": "2025-07-30", "source": NOTICE, "note": "BOEM notice"},
    "status_history": [{"date": "2025-07-30", "value": "rescinded", "source": NOTICE, "note": "BOEM notice"}],
    "status_label": "rescinded 2025-07-30", "created": "2026-10-08", "updated": "2026-10-01T12:00:00Z",
    "source_date": "2025-02-20", "version": "1.1.0",
    "parquet": "https://storage.oceanmetrics.io/gazetteer/boem_wind_planning_rescinded/places.parquet",
    # 1.1.0 is staged, not in the ledger yet: the collection's own checksum
    "parquet_sha256": SHA_NEW}


def test_parquet_sha256_is_the_ledger_entry_for_the_rows_version():
  coll = {**RESCINDED, "gazetteer:provenance": {**RESCINDED["gazetteer:provenance"], "version": "1.0.0"}}
  assert bl.layer_row(coll, ledger=LEDGER)["parquet_sha256"] == SHA_OLD
  assert bl.parquet_sha256({"assets": {}}, "1.0.0", None) is None


def test_status_label_underscores_become_spaces():
  assert bl.status_label({"value": "draft_proposed", "date": "2025-11-20"}) == "draft proposed 2025-11-20"
  assert bl.status_label({"value": "settlement_pending", "date": ""}) == "settlement pending"
  assert bl.status_label(None) is None and bl.status_label({}) is None


def test_local_rows_take_created_from_the_published_ledger(tmp_path):
  d = tmp_path / "boem_wind_planning_rescinded"
  d.mkdir()
  (d / "collection.json").write_text(json.dumps(RESCINDED))
  url = "https://storage.oceanmetrics.io/gazetteer/boem_wind_planning_rescinded/versions.json"
  assert bl.local_rows(tmp_path, fetch=lambda u: {url: LEDGER}[u])[0]["created"] == "2026-10-08"
  assert bl.local_rows(tmp_path)[0]["created"] is None                     # offline, never published: unknown

  def boom(u):
    raise OSError("offline")
  assert bl.local_rows(tmp_path, fetch=boom)[0]["created"] is None
  (d / "versions.json").write_text(json.dumps({"versions": [{"version": "0.9.0", "created": "2026-09-01T00:00:00Z"}]}))
  assert bl.local_rows(tmp_path, fetch=boom)[0]["created"] == "2026-09-01"  # a staged ledger wins


def test_search_rank_puts_the_agency_layer_before_aggregators_and_legacy_copies():
  rank = lambda slug: bl.layer_row({**COLL, "id": slug})["search_rank"]
  assert (rank("noaa_sanctuaries"), rank("mpa_inventory"), rank("noaa_hapc"), rank("places")) == (0, 1, 1, 2)
  assert rank("protectedseas_mpa") == 1 and rank("mr_eez") == 0
  # regression: the rank named the retired protectedseas_navigator, so its six groups ranked with the agency layers
  assert {rank(f"protectedseas_{g}") for g in ("mpa", "fisheries", "jurisdiction", "vessel", "human_use", "other")} == {1}


def test_legacy_places_layer_gets_a_real_title_regression():
  # erddap-places' `places` was published with the portolan default title "Places"; the site credited sanctuaries to it
  row = bl.layer_row({**COLL, "id": "places", "title": "Places"})
  assert row["title"].startswith("erddap-places statistics places")
  assert row["title"] in row["citation"]
  assert bl.layer_row({**COLL, "id": "places", "title": "Sanctuaries for erddap-places"})["title"] == "Sanctuaries for erddap-places"
  assert bl.layer_row(COLL)["title"] == "Acme leases"


def test_style_overrides_default_paint():
  style = {"layers": [{"id": "a", "type": "fill", "paint": {"fill-color": "#123456", "fill-opacity": 0.8}}]}
  paint = bl.layer_row(COLL, style)["paint"]
  assert paint["fill"] == {"fill-color": "#123456", "fill-opacity": 0.8}
  assert paint["line"] == {"line-color": "#a85f00", "line-width": 1}   # untouched by the style


@pytest.mark.parametrize("gt,keys", [("MultiPolygon", {"fill", "line"}), ("Polygon", {"fill", "line"}),
                                     ("MultiLineString", {"line"}), ("Point", {"circle"}), ("MultiPoint", {"circle"})])
def test_paint_kinds_by_geom_type(gt, keys):
  assert set(bl.layer_row({**COLL, "geoparquet:geometry_type": gt})["paint"]) == keys


def test_attribution_falls_back_to_providers_and_version_to_published():
  c = {k: v for k, v in COLL.items() if k not in ("gazetteer:attribution", "gazetteer:provenance")}
  row = bl.layer_row(c, version="2.0.0")
  assert row["attribution"] == "Acme Agency. Processed by Ocean Metrics."
  assert row["version"] == "2.0.0"
  assert row["attribution_html"].startswith('<a href="https://acme.example/">Acme Agency</a>.')


def test_attribution_html_escapes():
  c = {**COLL, "gazetteer:attribution": "<script>x</script> & Acme Agency"}
  assert "<script>" not in bl.layer_row(c)["attribution_html"]


def test_license_url_from_spdx_when_no_link():
  c = {**COLL, "license": "CC-BY-4.0", "links": [l for l in COLL["links"] if l["rel"] != "license"]}
  assert bl.layer_row(c)["license_url"] == "https://creativecommons.org/licenses/by/4.0/"


def test_has_pmtiles_excludes_data_only_collections():
  assert bl.has_pmtiles(COLL)
  assert not bl.has_pmtiles({"id": "erddap_x", "links": [], "assets": {"d": {"type": "application/json"}}})


def test_local_rows_read_collection_and_sibling_style(tmp_path):
  d = tmp_path / "acme_leases"
  (d / "styles").mkdir(parents=True)
  (d / "collection.json").write_text(json.dumps(COLL))
  (d / "styles" / "default.json").write_text(json.dumps({"layers": [{"type": "line", "paint": {"line-width": 3}}]}))
  (tmp_path / "noise").mkdir()                       # a staged dir without a collection.json is ignored
  rows = bl.local_rows(tmp_path)
  assert [r["slug"] for r in rows] == ["acme_leases"]
  assert rows[0]["paint"]["line"] == {"line-color": "#a85f00", "line-width": 3}


def test_merge_local_replaces_published_and_sorts():
  pub = [{"slug": "b", "v": "pub"}, {"slug": "a", "v": "pub"}]
  loc = [{"slug": "b", "v": "loc"}, {"slug": "c", "v": "loc"}]
  assert bl.merge_rows(pub, loc) == [{"slug": "a", "v": "pub"}, {"slug": "b", "v": "loc"}, {"slug": "c", "v": "loc"}]


def test_remote_rows_from_fake_catalog():
  files = {
    "https://x.test/g/catalog.json": {"links": [{"rel": "child", "href": "./acme_leases/collection.json"},
                                                 {"rel": "child", "href": "./erddap/foo/collection.json"},
                                                 {"rel": "root", "href": "./catalog.json"}]},
    "https://x.test/g/versions.json": {"collections": {"acme_leases": {"current_version": "1.4.0"}}},
    "https://x.test/g/acme_leases/collection.json": {k: v for k, v in COLL.items() if k != "gazetteer:provenance"}
                                                       | {"assets": {**COLL["assets"], "styles/default": {"href": "./styles/default.json"}}},
    "https://x.test/g/acme_leases/styles/default.json": {"layers": [{"type": "fill", "paint": {"fill-color": "#000000"}}]},
    "https://x.test/g/erddap/foo/collection.json": {"id": "foo", "assets": {}, "links": []},
    "https://x.test/g/acme_leases/versions.json": {"versions": [{"version": "1.0.0", "created": "2026-10-08T14:58:54Z"}]},
  }
  rows = bl.remote_rows("https://x.test/g/", fetch=lambda u: files[u])
  assert [r["slug"] for r in rows] == ["acme_leases"]
  assert rows[0]["version"] == "1.4.0"
  assert rows[0]["paint"]["fill"]["fill-color"] == "#000000"
  assert rows[0]["pmtiles"] == "https://x.test/g/acme_leases/places.pmtiles"
  assert rows[0]["created"] == "2026-10-08"


def test_remote_unreachable_is_empty_not_fatal():
  def boom(url):
    raise OSError("offline")
  assert bl.remote_rows("https://x.test/g/", fetch=boom) == []


def test_main_offline_writes_manifest(tmp_path):
  d = tmp_path / "st" / "acme_leases"
  d.mkdir(parents=True)
  (d / "collection.json").write_text(json.dumps(COLL))
  out = tmp_path / "layers.json"
  assert bl.main(["--staging", str(tmp_path / "st"), "--out", str(out), "--no-remote"]) == 0
  m = json.loads(out.read_text())
  assert m["schema"] == 1 and [r["slug"] for r in m["layers"]] == ["acme_leases"]
  # pmtiles stay canonical (storage host); base_direct, the redirect-free host apps MAY rewrite onto, is the storage
  # host since the cutover of 2026-10-23 (path-style S3 before, 2746599)
  assert m["base"] == "https://storage.oceanmetrics.io/gazetteer/"
  assert m["base_direct"] == "https://storage.oceanmetrics.io/gazetteer/"
  assert "s3.us-east-1" not in out.read_text()
  assert m["layers"][0]["pmtiles"].startswith(m["base"])


def test_mixed_geometry_collection_row_regression():
  # gebco_undersea: geoparquet:geometry_type is a list (MultiLineString, MultiPoint, MultiPolygon); used to crash the build
  coll = {**COLL, "id": "gebco_undersea", "geoparquet:geometry_type": ["MultiLineString", "MultiPoint", "MultiPolygon"]}
  row = bl.layer_row(coll)
  assert row["geom_type"] == "Mixed"
  assert set(row["paint"]) == {"fill", "line", "circle"}
  assert bl.geom_kind(["MultiPolygon"]) == "polygon" and bl.geom_kind(["Point", "MultiPoint"]) == "point"
  assert bl.layer_row({**COLL, "geoparquet:geometry_type": ["MultiPolygon"]})["geom_type"] == "MultiPolygon"


def test_crossing_extent_is_unwrapped_for_fit_bounds():
  """a collection extent crossing +/-180 (west > east) goes to layers.json unwrapped (east + 360), like the index bbox."""
  coll = {**COLL, "extent": {"spatial": {"bbox": [[177.8, -15.4, -64.5, 48.5]]}}}
  assert bl.layer_row(coll)["bbox"] == [177.8, -15.4, 295.5, 48.5]
  assert bl.layer_row(COLL)["bbox"] == [-125.0, 32.0, -117.0, 42.0]
  assert bl.layer_row({**COLL, "extent": {}})["bbox"] is None


def test_reads_of_the_published_catalog_go_to_the_store_not_a_host(fake_store, tmp_path, monkeypatch):
  """regression: a host served versions.json a day old, so a build right after a publish read the old versions; the
  published catalog is read by key from the store itself (om-publish get), the S3 bucket's own host no longer."""
  fake_store.put("gazetteer/versions.json", {"collections": {"places": {"current_version": "2.0.0"}}})
  assert bl.get_json(bl.BASE + "versions.json") == {"collections": {"places": {"current_version": "2.0.0"}}}
  assert fake_store.reads() == ["gazetteer/versions.json"]
  f = tmp_path / "layers.json"
  f.write_text('{"layers": []}')
  assert bl.get_json(f.as_uri()) == {"layers": []} and fake_store.reads() == ["gazetteer/versions.json"]   # file:// as given
  assert not hasattr(bl, "READ_ORIGIN") and not hasattr(bl, "origin")


def published_layer(fs) -> None:
  fs.put("gazetteer/catalog.json", {"links": [{"rel": "child", "href": "./toy/collection.json"}]})
  fs.put("gazetteer/versions.json", {"collections": {"toy": {"current_version": "1.0.2"}}})
  fs.put("gazetteer/toy/collection.json", {**COLL, "id": "toy"})


def test_remote_rows_are_built_from_what_the_store_holds_and_what_is_not_published_is_left_out(fake_store):
  published_layer(fake_store)
  rows = bl.remote_rows(bl.BASE)
  assert [r["slug"] for r in rows] == ["toy"]
  # the ledger (toy/versions.json) is not published: the row is made without it; so is the h3 membership
  assert "gazetteer/toy/versions.json" in fake_store.reads()
  assert bl.h3_manifests(["toy"], None, bl.BASE, bl.get_json) == {}
  fake_store.put("gazetteer/toy/h3/membership.json", {"places_sha256": "a" * 64})
  assert bl.h3_manifests(["toy"], None, bl.BASE, bl.get_json) == {"toy": {"places_sha256": "a" * 64}}


def test_a_store_that_cannot_be_read_never_makes_an_empty_or_partial_manifest(fake_store, tmp_path, monkeypatch):
  # regression guard: `published catalog unreachable ... remote layers skipped` wrote a layers.json without the
  # published layers; from the store a failed read stops the build before anything is written
  published_layer(fake_store)
  out = tmp_path / "layers.json"
  monkeypatch.setenv("FAKE_FAIL", "1")
  with pytest.raises(bl.store.StoreError, match="gazetteer/catalog.json"):
    bl.main(["--no-local", "--out", str(out), "--h3", str(tmp_path / "h3")])
  assert not out.exists()
  monkeypatch.delenv("FAKE_FAIL")
  monkeypatch.setenv("FAKE_FAIL_KEY", "gazetteer/toy/collection.json")
  with pytest.raises(bl.store.StoreError, match="gazetteer/toy/collection.json"):
    bl.main(["--no-local", "--out", str(out), "--h3", str(tmp_path / "h3")])
  monkeypatch.setenv("FAKE_FAIL_KEY", "gazetteer/toy/h3/membership.json")
  with pytest.raises(bl.store.StoreError, match="gazetteer/toy/h3/membership.json"):
    bl.main(["--no-local", "--out", str(out), "--h3", str(tmp_path / "h3")])
  assert not out.exists()
  monkeypatch.delenv("FAKE_FAIL_KEY")
  assert bl.main(["--no-local", "--out", str(out), "--h3", str(tmp_path / "h3")]) == 0
  assert [r["slug"] for r in json.loads(out.read_text())["layers"]] == ["toy"]


def test_raster_row_carries_the_identify_template():
  """click-to-identify on a reference layer (Marine Regions, 2026-10-20): GetFeatureInfo template + response field."""
  url = "https://geo.vliz.be/geoserver/MarineRegions/wms?REQUEST=GetFeatureInfo&BBOX={bbox}&PROPERTYNAME=mrgid,geoname"
  r = bl.raster_source({"gazetteer:raster": {"tiles": ["https://t/{z}/{x}/{y}.png"], "info_url": url, "info_id": "mrgid"}})
  assert (r["info_url"], r["info_id"]) == (url, "mrgid")


# a `download: false` collection (the Marine Regions mr_*, 2026-12-20): an ordinary vector row, flagged ----
MR_DL = {
  **COLL, "id": "mr_archipelagic_waters", "title": "Marine Regions Archipelagic Waters", "license": "CC-BY-4.0",
  "geoparquet:feature_count": 23, "pmtiles:layers": ["mr_archipelagic_waters"], "gazetteer:authority": "MRGID",
  "gazetteer:place_type": "archipelagic_waters", "gazetteer:download": False,
  "gazetteer:source_link": {"href": "https://www.marineregions.org/", "title": "Marine Regions (VLIZ)"},
  "assets": {
    "places": {"href": "./places.parquet", "type": "application/vnd.apache.parquet", "roles": ["data"],
               "file:checksum": "1220" + "c" * 64, "gazetteer:download": False},
    "places-tiles": {"href": "./places.pmtiles", "type": "application/vnd.pmtiles", "gazetteer:download": False},
  },
}


def test_download_false_collection_is_an_ordinary_vector_row_flagged_download_false():
  row = bl.layer_row(MR_DL)
  assert row["kind"] == "vector" and row["raster"] is None and row["display"] is None
  assert row["pmtiles"] == "https://storage.oceanmetrics.io/gazetteer/mr_archipelagic_waters/places.pmtiles"
  assert row["source_layer"] == "mr_archipelagic_waters"
  assert row["parquet"] == "https://storage.oceanmetrics.io/gazetteer/mr_archipelagic_waters/places.parquet"
  assert row["parquet_sha256"] == "c" * 64
  assert row["download"] is False
  assert row["source_link"] == {"href": "https://www.marineregions.org/", "title": "Marine Regions (VLIZ)"}
  assert row["paint"] != {"raster": {"raster-opacity": 0.8}}
  # the h3 membership attaches to it like to any polygon vector row
  got = bl.attach_h3([row], {"mr_archipelagic_waters": {"places_sha256": "c" * 64}})[0]
  assert got["h3"].endswith("/mr_archipelagic_waters/h3/membership.json")


def test_only_a_download_false_row_has_the_download_key_every_other_row_keeps_its_shape():
  assert "download" not in bl.layer_row(COLL) and "download" not in bl.layer_row(REF)
  assert "download" not in bl.layer_row({**MR_DL, "gazetteer:download": True})
  assert "download" not in bl.layer_row({k: v for k, v in MR_DL.items() if k != "gazetteer:download"})


# place series and sets (sources/series.yml, gazetteer/series.py) ----
GROUPS = {
  "series": [{"id": "leases", "title": "Leases", "layers": ["acme_leases", "acme_gone"]},
             {"id": "zones", "title": "Zones", "layers": ["acme_gone"], "note": "none published"}],
  "sets": [{"id": "cover", "title": "Cover", "groups": ["acme_leases", "mr_eez"], "note": "together  they cover"},
           {"id": "half", "title": "Half", "groups": ["acme_leases", "acme_gone"]}],
}


def test_each_row_names_its_series_or_null():
  rows = bl.attach_series([bl.layer_row(COLL), bl.layer_row(REF)], GROUPS)
  assert [(r["slug"], r["series"]) for r in rows] == [("acme_leases", "leases"), ("mr_eez", None)]


def test_the_manifest_lists_series_cut_to_its_rows_and_only_whole_sets():
  rows = bl.attach_series([bl.layer_row(COLL), bl.layer_row(REF)], GROUPS)
  m = bl.manifest(rows, generated="2026-12-20T12:00:00Z", groups=GROUPS)
  assert list(m) == ["schema", "generated", "base", "base_direct", "series", "sets", "layers"]
  # a series keeps the layers the manifest holds; one holding none is left out
  assert m["series"] == [{"id": "leases", "title": "Leases", "layers": ["acme_leases"], "note": None}]
  # a set is written only when every group is in the manifest (`half` misses acme_gone); the note's spaces collapse
  assert m["sets"] == [{"id": "cover", "title": "Cover", "groups": ["acme_leases", "mr_eez"], "note": "together they cover"}]
  assert m["schema"] == 1


def test_a_manifest_without_series_has_empty_lists():
  m = bl.manifest([bl.layer_row(COLL)], generated="2026-12-20T12:00:00Z")
  assert (m["series"], m["sets"]) == ([], [])


def test_main_reads_the_series_file(tmp_path):
  d = tmp_path / "st" / "acme_leases"
  d.mkdir(parents=True)
  (d / "collection.json").write_text(json.dumps(COLL))
  f = tmp_path / "series.yml"
  f.write_text("series:\n  - {id: leases, title: Leases, layers: [acme_leases]}\nsets: []\n")
  out = tmp_path / "layers.json"
  assert bl.main(["--staging", str(tmp_path / "st"), "--out", str(out), "--no-remote", "--series", str(f)]) == 0
  m = json.loads(out.read_text())
  assert m["series"] == [{"id": "leases", "title": "Leases", "layers": ["acme_leases"], "note": None}]
  assert m["sets"] == [] and m["layers"][0]["series"] == "leases"

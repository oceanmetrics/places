"""scripts/build_h3_membership.py --missing: which polygon layers still need a membership."""
import importlib.util
import io
import json
import sys
import urllib.error
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "build_h3_membership.py"
spec = importlib.util.spec_from_file_location("build_h3_membership", SCRIPT)
bh = importlib.util.module_from_spec(spec)
sys.modules["build_h3_membership"] = bh
spec.loader.exec_module(bh)

A, B = "a" * 64, "b" * 64


def row(slug, kind="vector", geom="MultiPolygon", sha=A):
  has = kind == "vector"
  return {"slug": slug, "kind": kind, "geom_type": geom, "parquet": f"https://x.test/{slug}/places.parquet" if has else None,
          "parquet_sha256": sha if has else None}


LJ = {"layers": [
  row("current"),                            # membership built from this parquet: not selected
  row("stale"),                              # membership built from an older parquet (places 1.2.1 vs 2.0.0)
  row("never_built"),                        # no membership.json on the bucket
  row("plain_polygon", geom="Polygon"),      # Polygon counts as well as MultiPolygon
  row("lines", geom="MultiLineString"),      # no polygons, no membership
  row("points", geom="Point"),
  row("mr_eez", kind="raster"),              # a reference layer has no parquet of ours
  row("pieces", kind="derived"),            # a derived layer (display): drawn by another layer's tiles, no parquet of its own
]}
MANIFESTS = {"current": {"places_sha256": A}, "stale": {"places_sha256": B}, "never_built": None}


def test_missing_slugs_selects_absent_and_stale_polygon_vector_layers_only():
  assert bh.missing_slugs(LJ, MANIFESTS) == ["never_built", "plain_polygon", "stale"]


def test_missing_slugs_is_empty_when_every_polygon_layer_is_current():
  lj = {"layers": [row("a"), row("b", sha=B)]}
  assert bh.missing_slugs(lj, {"a": {"places_sha256": A}, "b": {"places_sha256": B}}) == []


def test_a_polygon_row_without_a_parquet_is_not_selected():
  # nothing to build a membership from
  r = {**row("odd"), "parquet": None, "parquet_sha256": None}
  assert bh.missing_slugs({"layers": [r]}, {}) == []


def test_published_membership_treats_403_404_as_absent_on_another_host():
  seen = []

  def fetch(url):
    seen.append(url)
    if "gone" in url:
      raise urllib.error.HTTPError(url, 404, "nf", {}, io.BytesIO(b""))
    if "denied" in url:
      raise urllib.error.HTTPError(url, 403, "fb", {}, io.BytesIO(b""))
    if "broken" in url:
      raise urllib.error.HTTPError(url, 500, "err", {}, io.BytesIO(b""))
    return json.dumps({"places_sha256": A}).encode()

  base = "https://storage.test/g/"
  assert bh.published_membership({"slug": "ok"}, base, fetch) == {"places_sha256": A}
  assert seen == ["https://storage.test/g/ok/h3/membership.json"]
  assert bh.published_membership({"slug": "gone"}, base, fetch) is None
  assert bh.published_membership({"slug": "denied"}, base, fetch) is None
  import pytest
  with pytest.raises(urllib.error.HTTPError):
    bh.published_membership({"slug": "broken"}, base, fetch)


def test_published_membership_is_read_from_the_store_and_a_store_error_is_never_absent(fake_store, monkeypatch):
  import pytest
  fake_store.put("gazetteer/current/h3/membership.json", {"places_sha256": A})
  assert bh.published_membership({"slug": "current"}, bh.BASE) == {"places_sha256": A}
  assert bh.published_membership({"slug": "never_built"}, bh.BASE) is None            # not published: to build
  assert fake_store.reads() == ["gazetteer/current/h3/membership.json", "gazetteer/never_built/h3/membership.json"]
  # regression guard: an unreadable store read as "absent" would rebuild and re-upload every membership
  monkeypatch.setenv("FAKE_FAIL", "1")
  with pytest.raises(bh.store.StoreError):
    bh.published_membership({"slug": "current"}, bh.BASE)


def test_the_source_parquet_is_read_from_the_store_and_checked_against_the_manifest(fake_store, tmp_path):
  import hashlib
  import pytest
  data = b"PAR1 the published parquet"
  sha = hashlib.sha256(data).hexdigest()
  fake_store.put("gazetteer/toy/places.parquet", data)
  r = {"slug": "toy", "parquet": bh.BASE + "toy/places.parquet", "parquet_sha256": sha}
  f = bh.source_parquet(r, tmp_path / "cache")
  assert f.read_bytes() == data and f.name == f"toy-{sha[:16]}.parquet"
  assert bh.source_parquet(r, tmp_path / "cache") == f and fake_store.reads() == ["gazetteer/toy/places.parquet"]   # cached
  with pytest.raises(SystemExit, match="sha256"):
    bh.source_parquet({**r, "parquet_sha256": "0" * 64}, tmp_path / "cache")

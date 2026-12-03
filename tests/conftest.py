import datetime as dt
import json
import os
import sys
from pathlib import Path

import pytest
import shapely
from shapely.geometry import Polygon

from gazetteer.fetch import SourceResult

ROOT = Path(__file__).resolve().parent.parent
STAGING = ROOT / "catalog" / "staging"


def square(x0, y0, size=1.0):
  return Polygon([(x0, y0), (x0 + size, y0), (x0 + size, y0 + size), (x0, y0 + size), (x0, y0)])


def lease_cfg(tmp_path, event_rows=None, status_date="data_last_edit"):
  """a minimal wind-lease config with its status event log written under tmp_path/boem/."""
  (tmp_path / "boem").mkdir(exist_ok=True)
  rows = event_rows if event_rows is not None else [
    "OCS-P 0561,2023-06-01,active,https://example.test/lease-0561,lease issued",
    "OCS-P 0561,2026-09-03,relinquished,https://example.test/ca,",
    "OCS-P 0561,2026-08-04,settlement_pending,https://example.test/ca,\"settlement, agreement\"",
    "OCS-P 0565,2026,cancelled,https://example.test/ca,",
    "OCS-P 0562,2023-06-01,active,https://example.test/ca,",
  ]
  (tmp_path / "boem" / "events.csv").write_text("lease_number,date,status,source,note\n" + "\n".join(rows) + "\n")
  return {
    "slug": "t_leases", "title": "t", "description": "t", "authority": "BOEM", "place_type": "lease", "version": "1.0.0",
    "license": "CC-PDDC", "license_url": "https://example.test/pd", "attribution": "BOEM test credit",
    "providers": [{"name": "BOEM", "roles": ["producer"], "url": "https://boem.gov"}],
    "place_id": {"rule": "lease", "pattern": r"^BOEM:OCS-[A-Z] \d{4,5}(:[a-z0-9-]+)?$"},
    "name": "{LEASE_NUMBER} {LEASE_TYPE} - {COMPANY}", "source_id": "{LEASE_NUMBER}",
    "status": {"value": "active", "source": "https://example.test/layer", "date": status_date,
               "events": {"file": "boem/events.csv", "key": "LEASE_NUMBER"}},
    "sources": [{"kind": "arcgis", "url": "https://example.test/FeatureServer/8"}],
    "_sources_dir": str(tmp_path),
  }


def lease_result(rows, edit="2025-03-04T12:31:41Z"):
  """a SourceResult from (OBJECTID, LEASE_NUMBER, LEASE_TYPE, COMPANY, geometry) tuples."""
  feats = [{"properties": {"OBJECTID": oid, "LEASE_NUMBER": num, "LEASE_TYPE": typ, "COMPANY": co, "NAME": "native"},
            "geometry": g} for oid, num, typ, co, g in rows]
  fields = [{"name": "OBJECTID", "type": "int"}, {"name": "LEASE_NUMBER", "type": "string"},
            {"name": "LEASE_TYPE", "type": "string"}, {"name": "COMPANY", "type": "string"},
            {"name": "NAME", "type": "string"}]
  return SourceResult(features=feats, fields=fields, source_url="https://example.test/FeatureServer/8",
                      data_last_edit=edit, retrieved="2026-10-08T12:00:00Z", record_count=len(feats), checksum="abc")


@pytest.fixture
def cfg(tmp_path):
  return lease_cfg(tmp_path)


# a fake om-publish (oceanmetrics/platform scripts/om-publish.sh) for the store reads of gazetteer/store.py ----
# the store is the folder FAKE_STORE (a key is a path under it). `get <key> <dest>`: 0 and the file when the store
# holds the key, 4 when it does not; `ls [--recursive] <prefix>`: "<key><TAB><size><TAB><modified>" lines, a folder
# "<key>/<TAB><TAB>". FAKE_FAIL makes every read fail as a store that cannot be reached does (exit 1); FAKE_FAIL_KEY
# only the read of that key. every call is logged; any other call (a publish) is logged too and succeeds.
FAKE_OM_PUBLISH = r'''import json, os, shutil, sys
a = sys.argv[1:]
open(os.environ["OM_PUBLISH_LOG"], "a").write(json.dumps(a) + "\n")
held = os.environ["FAKE_STORE"]
if a[:1] == ["get"]:
  if len(a) != 3:
    sys.exit("om-publish (fake): get <key> <dest>, got " + repr(a))
  if os.environ.get("FAKE_FAIL") or os.environ.get("FAKE_FAIL_KEY") == a[1]:
    print("om-publish get: could not read r2:bucket/" + a[1], file=sys.stderr)
    sys.exit(1)
  src = os.path.join(held, a[1])
  if not os.path.isfile(src):
    print("om-publish get: no object " + a[1] + " in r2:bucket", file=sys.stderr)
    sys.exit(4)
  shutil.copyfile(src, a[2])
elif a[:1] == ["ls"]:
  rec = "--recursive" in a
  prefix = [x for x in a[1:] if x != "--recursive"][0].strip("/")
  if os.environ.get("FAKE_FAIL"):
    print("om-publish ls: could not list r2:bucket/" + prefix + "/", file=sys.stderr)
    sys.exit(1)
  top = os.path.join(held, prefix)
  rows = []
  if rec:
    for d, _, fs in os.walk(top):
      for f in fs:
        p = os.path.join(d, f)
        rows.append((os.path.relpath(p, held).replace(os.sep, "/"), str(os.path.getsize(p)), "2026-12-01T00:00:00Z"))
  elif os.path.isdir(top):
    for n in os.listdir(top):
      p = os.path.join(top, n)
      key = prefix + "/" + n
      rows.append((key + "/", "", "") if os.path.isdir(p) else (key, str(os.path.getsize(p)), "2026-12-01T00:00:00Z"))
  for r in sorted(rows):
    print("\t".join(r))
'''


class FakeStore:
  """the folder that stands for the store (`dir`), the fake script (`exe`) and the calls it logged (`log()`)"""
  def __init__(self, d: Path, exe: Path, log: Path):
    self.dir, self.exe, self._log = d, exe, log

  def put(self, key: str, data) -> None:
    """hold `data` (bytes, text, or an object written as JSON) at `key`"""
    f = self.dir / key
    f.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, bytes):
      f.write_bytes(data)
    else:
      f.write_text(data if isinstance(data, str) else json.dumps(data))

  def log(self) -> list[list[str]]:
    return [json.loads(l) for l in self._log.read_text().splitlines()]

  def reads(self) -> list[str]:
    """the keys read with `get`, in order"""
    return [c[1] for c in self.log() if c[:1] == ["get"]]


@pytest.fixture
def fake_store(tmp_path, monkeypatch):
  """a fake om-publish on PATH, named by OM_PUBLISH as the workflow names the real one"""
  bin_ = tmp_path / "fake-bin"
  bin_.mkdir()
  exe = bin_ / "om-publish"
  exe.write_text(f"#!{sys.executable}\n{FAKE_OM_PUBLISH}")
  exe.chmod(0o755)
  held = tmp_path / "held"
  held.mkdir()
  log = tmp_path / "om-publish-calls.jsonl"
  log.write_text("")
  monkeypatch.setenv("PATH", f"{bin_}{os.pathsep}{os.environ['PATH']}")
  monkeypatch.setenv("OM_PUBLISH", str(exe))
  monkeypatch.setenv("OM_PUBLISH_LOG", str(log))
  monkeypatch.setenv("FAKE_STORE", str(held))
  monkeypatch.delenv("FAKE_FAIL", raising=False)
  monkeypatch.delenv("FAKE_FAIL_KEY", raising=False)
  return FakeStore(held, exe, log)

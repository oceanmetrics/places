"""place series and place sets (sources/series.yml): what a place picker offers above the places, as data in layers.json.

- a **series** is one kind of place an app lets people pick among (national marine sanctuaries, exclusive economic zones,
  BOEM planning areas ...): `{id, title, layers, note}`, `layers` the collection slugs whose places it lists. a layer is in
  at most one series; its layers.json row names it (`series`: the id, null for none).
- a **set** is a named list of collections offered as one choice (`set:<id>` in a link): `{id, title, groups, note}`, the
  shape of the indicators viewer's `config/place_sets.yml` (`place_sets`), e.g. `political` = the EEZs and the high seas
  by FAO area, which together cover the ocean.

scripts/build_layers_json.py writes both lists at the top of layers.json (`series`, `sets`) and `series` on each row. a
series lists only the layers the manifest holds and is left out when it holds none of them; a set is written only when
the manifest holds every one of its groups (a set with a group missing would claim a cover it does not have).
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

ID = re.compile(r"^[a-z][a-z0-9_]*$")
SERIES_KEYS = {"id", "title", "layers", "note"}
SET_KEYS = {"id", "title", "groups", "note"}


def load_series(path: str | Path) -> dict:
  """sources/series.yml as {series: [...], sets: [...]} (both empty when the file is absent); raises on a bad file."""
  p = Path(path)
  doc = (yaml.safe_load(p.read_text(encoding="utf-8")) if p.exists() else None) or {}
  errs = ["the file must be a mapping (series, sets)"] if not isinstance(doc, dict) else series_problems(doc)
  if errs:
    raise ValueError(f"{p.name}: " + "; ".join(errs))
  return {"series": doc.get("series") or [], "sets": doc.get("sets") or []}


def series_problems(doc: dict, slugs: set[str] | None = None) -> list[str]:
  """every problem of a series file: unknown keys, ids (snake_case, unique across series and sets), titles, a layer in
  two series; with `slugs` (the configured collections), a layer or group that is not one of them."""
  errs = [f"unknown top-level key {k!r} (series, sets)" for k in doc if k not in ("series", "sets")]
  seen_ids: set[str] = set()
  owner: dict[str, str] = {}
  for kind, items, keys, member in (("series", doc.get("series") or [], SERIES_KEYS, "layers"),
                                    ("sets", doc.get("sets") or [], SET_KEYS, "groups")):
    if not isinstance(items, list):
      errs.append(f"{kind} must be a list")
      continue
    for i, it in enumerate(items):
      where = f"{kind}[{i}]"
      if not isinstance(it, dict):
        errs.append(f"{where} must be a mapping")
        continue
      extra = set(it) - keys
      if extra:
        errs.append(f"{where}: unknown key(s) {sorted(extra)} ({', '.join(sorted(keys))})")
      sid = it.get("id")
      if not (isinstance(sid, str) and ID.fullmatch(sid)):
        errs.append(f"{where}: id must be snake_case")
      elif sid in seen_ids:
        errs.append(f"{where}: id {sid!r} is used twice (series and sets share one id space)")
      else:
        seen_ids.add(sid)
      if not (isinstance(it.get("title"), str) and it["title"].strip()):
        errs.append(f"{where}: title missing")
      if it.get("note") is not None and not (isinstance(it["note"], str) and it["note"].strip()):
        errs.append(f"{where}: note must be text")
      ls = it.get(member)
      if not (isinstance(ls, list) and ls and all(isinstance(s, str) and ID.fullmatch(s) for s in ls)):
        errs.append(f"{where}: {member} must be a non-empty list of collection slugs")
        continue
      if len(set(ls)) != len(ls):
        errs.append(f"{where}: {member} lists a collection twice")
      if slugs is not None:
        errs += [f"{where}: {s} is not a configured collection" for s in ls if s not in slugs]
      if kind == "series":
        for s in ls:
          if s in owner and owner[s] != sid:
            errs.append(f"{where}: {s} is already in series {owner[s]!r} (a layer is in at most one series)")
          owner.setdefault(s, sid)
  return errs


def series_of(doc: dict) -> dict[str, str]:
  """{layer slug: series id}"""
  return {s: it["id"] for it in doc.get("series") or [] for s in it["layers"]}


def manifest_series(doc: dict, slugs: list[str]) -> list[dict]:
  """the series as layers.json writes them: only the layers the manifest holds, a series holding none left out."""
  have = set(slugs)
  out = []
  for it in doc.get("series") or []:
    ls = [s for s in it["layers"] if s in have]
    if ls:
      out.append({"id": it["id"], "title": it["title"].strip(), "layers": ls, "note": _note(it)})
  return out


def manifest_sets(doc: dict, slugs: list[str]) -> list[dict]:
  """the sets as layers.json writes them: only a set whose every group the manifest holds."""
  have = set(slugs)
  return [{"id": it["id"], "title": it["title"].strip(), "groups": list(it["groups"]), "note": _note(it)}
          for it in doc.get("sets") or [] if all(g in have for g in it["groups"])]


def _note(it: dict) -> str | None:
  n = it.get("note")
  return " ".join(n.split()) if isinstance(n, str) and n.strip() else None

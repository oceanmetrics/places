"""per-layer YAML config (sources/<authority>/<layer>.yml): load and validate."""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from .hierarchy import parent_problems
from .status import layer_status

PLACE_TYPES = {"lease", "planning_area", "aoa", "station", "transect"}
# MarineCadastre first-15 layers (sources/*/mc_*.yml): protected areas, jurisdictions, habitat, navigation, ...
PLACE_TYPES |= {"protected_area", "jurisdiction", "maritime_limit", "habitat", "restricted_area", "navigation_measure",
                "infrastructure"}
KINDS = {"arcgis", "shapefile_zip", "calcofi_positions"}
GEOMETRY_TYPES = {"MultiPolygon", "Point", "LineString", "MultiLineString"}  # collection-level `geometry_type`, default MultiPolygon
PLACE_TYPES |= {"eez", "territorial_sea", "contiguous_zone", "high_seas", "ecs", "ocean_sea", "world_heritage"}  # mr_* (Marine Regions)
KINDS |= {"wfs"}                                                      # OGC WFS 2.0 GeoJSON (gazetteer/fetch_wfs.py)
PLACE_TYPES |= {"mpa", "undersea_feature"}   # mpa_inventory, gebco_undersea
PLACE_TYPES |= {"managed_area"}              # protectedseas_navigator: MPAs and other area-based management measures
PLACE_TYPES |= {"internal_waters", "archipelagic_waters", "sea_area", "marine_region"}  # mr_* additions (2026-10-20)
KINDS |= {"navigator_export"}                # ProtectedSeas Navigator Direct Data Export (gazetteer/navigator.py)
PLACE_TYPES |= {"disposal_site", "military_area"}   # MarineCadastre scan 2026-10-20: EPA ocean disposal sites; Navy OPAREAs, SUA
PLACE_TYPES |= {"statistical_area", "high_seas_area"}   # fao_major_areas; fao_high_seas (the high seas cut by FAO area), 2026-10-20
KINDS |= {"derive"}                          # computed from other collections' built parquet (gazetteer/derive.py)
KINDS |= {"onms_gis_page"}                   # NOAA ONMS GIS data page: one zipped shapefile per sanctuary (gazetteer/onms.py)
FILTER_KINDS = {"arcgis", "navigator_export"}   # source kinds that take `exclude` / `include` ({native field: [values]})
ACCESS = ("public", "unlisted")             # config `access`: public (default) is listed and searched; unlisted is reachable by link only
REBUILD = ("auto", "on_request")            # config `rebuild`: auto (default) is rebuilt by the scheduled sync when its source
                                            # changes; on_request only by a sync run that names it (noaa_sanctuaries: the
                                            # monthly area check decides, gazetteer/area_check.py)
STYLE_KEYS = {"fill_color", "fill_opacity", "line_color", "line_width"}   # config `style:` (polygon layers)

REQUIRED = ["slug", "title", "description", "authority", "place_type", "version", "license", "attribution",
            "providers", "status", "sources"]


def load_layer_config(path: str | Path) -> dict:
  """read and validate one layer config; the filename is not significant, `slug` is."""
  path = Path(path)
  cfg = yaml.safe_load(path.read_text(encoding="utf-8"))
  if cfg.get("extends"):
    cfg = extend_config(cfg, path)
  validate_config(cfg, path.name)
  cfg["_path"] = str(path)
  cfg["_sources_dir"] = str(path.parent.parent)
  return cfg


def extend_config(cfg: dict, path: Path) -> dict:
  """`extends: _base.yml` (a file next to `path`): the base's keys, then this config's on top (top-level keys replace,
  `sources` included). bases start with `_`, so `load_all` never builds one on its own. e.g. the ProtectedSeas Navigator
  groups share `sources/protectedseas/_navigator_base.yml` (licence, attribution, ids) and differ in slug, title, style
  and their source's `include`."""
  base_path = path.parent / cfg["extends"]
  if not base_path.name.startswith("_"):
    raise ValueError(f"{path.name}: extends {base_path.name}, but a base config's file name must start with '_'")
  base = yaml.safe_load(base_path.read_text(encoding="utf-8"))
  if base.get("extends"):
    raise ValueError(f"{base_path.name}: a base config cannot extend another")
  return {**base, **{k: v for k, v in cfg.items() if k != "extends"}, "_extends": str(base_path)}


def validate_config(cfg: dict, label: str = "config") -> None:
  """raise ValueError with every problem found (license and attribution are mandatory)."""
  errs = [f"missing {k}" for k in REQUIRED if not cfg.get(k)]
  if cfg.get("slug") and not re.fullmatch(r"[a-z][a-z0-9_]*", cfg["slug"]):
    errs.append("slug must be snake_case")
  if cfg.get("place_type") and cfg["place_type"] not in PLACE_TYPES:
    errs.append(f"place_type must be one of {sorted(PLACE_TYPES)}")
  if cfg.get("geometry_type", "MultiPolygon") not in GEOMETRY_TYPES:
    errs.append(f"geometry_type must be one of {sorted(GEOMETRY_TYPES)}")
  st = cfg.get("status") or {}
  errs += [f"status.{k} missing" for k in ("value", "source", "date") if not st.get(k)]
  if st.get("overlay"):
    errs.append("status.overlay is retired: use status.events (a dated event log, see status.py)")
  ev = st.get("events")
  if ev is not None and not (isinstance(ev, dict) and ev.get("file") and ev.get("key")):
    errs.append("status.events needs file and key")
  if st.get("upstream") is not None and not isinstance(st["upstream"], str):
    errs.append("status.upstream must be a native field name")
  try:
    layer_status(cfg)
  except ValueError as e:
    errs.append(str(e))
  errs += reference_problems(cfg)
  errs += parent_problems(cfg)
  if "download" in cfg and not isinstance(cfg["download"], bool):
    errs.append(f"download must be true or false (default true), got {cfg['download']!r}")
  if cfg.get("download") is False and (cfg.get("reference") or cfg.get("display")):
    errs.append("download: false is for a collection we publish as parquet + PMTiles; a `reference` or `display` "
                "collection publishes no data files at all")
  if cfg.get("download") is False and not (cfg.get("source_page") or cfg.get("source_home")):
    errs.append("download: false needs source_page or source_home (the page that offers the files, shown instead of a link)")
  if cfg.get("access", "public") not in ACCESS:
    errs.append(f"access must be one of {list(ACCESS)} (default public), got {cfg['access']!r}")
  if cfg.get("rebuild", "auto") not in REBUILD:
    errs.append(f"rebuild must be one of {list(REBUILD)} (default auto), got {cfg['rebuild']!r}")
  ch = cfg.get("changes")
  if ch is not None and not (isinstance(ch, dict) and ch and all(
      isinstance(v, str) and re.fullmatch(r"\d+\.\d+\.\d+", v) and isinstance(n, str) and n.strip() for v, n in ch.items())):
    errs.append("changes must map a version ('2.0.0', quoted) to its note for the README")
  if cfg.get("spatial_sort") and cfg.get("id_sort"):
    errs.append("spatial_sort and id_sort are exclusive (one row order)")
  sf = cfg.get("search_fields")
  if sf is not None and not (isinstance(sf, list) and sf and all(isinstance(f, str) and f for f in sf)):
    errs.append("search_fields must be a non-empty list of native column names")
  targs = cfg.get("tile_args")
  if targs is not None and not (isinstance(targs, list) and all(isinstance(a, str) and a.startswith("--") for a in targs)):
    errs.append("tile_args must be a list of tippecanoe long options (e.g. --simplification=4)")
  style = cfg.get("style")
  if style is not None and not (isinstance(style, dict) and style and set(style) <= STYLE_KEYS):
    errs.append(f"style takes only {sorted(STYLE_KEYS)}")
  for i, src in enumerate(cfg.get("sources") or []):
    if src.get("kind") not in KINDS:
      errs.append(f"sources[{i}].kind must be one of {sorted(KINDS)}")
    if not src.get("url"):
      errs.append(f"sources[{i}].url missing")
    if src.get("kind") == "derive":
      errs += [f"sources[{i}]: {p}" for p in derive_problems(src)]
    if src.get("kind") == "onms_gis_page":
      errs += [f"sources[{i}]: {p}" for p in onms_problems(src)]
    if src.get("kind") == "calcofi_positions":
      errs += [f"sources[{i}]: {p}" for p in calcofi_problems(src)]
    for key in ("exclude", "include"):
      rule = src.get(key)
      if rule is None:
        continue
      if src.get("kind") not in FILTER_KINDS:
        errs.append(f"sources[{i}].{key} is only supported for {' and '.join(sorted(FILTER_KINDS))} sources")
      if key == "include" and src.get("kind") == "arcgis":
        errs.append(f"sources[{i}].include is not supported for arcgis sources (use exclude)")
      if not (isinstance(rule, dict) and rule and all(isinstance(v, list) and v for v in rule.values())):
        errs.append(f"sources[{i}].{key} must map a native field to a non-empty list of values")
    for key in ("place_id", "name", "source_id"):
      if not (src.get(key) or cfg.get(key)):
        errs.append(f"sources[{i}]: no {key} (set it on the source or the collection)")
    pid = src.get("place_id") or cfg.get("place_id") or {}
    if not pid.get("pattern"):
      errs.append(f"sources[{i}]: place_id.pattern missing")
    elif not (pid.get("rule") or pid.get("template")):
      errs.append(f"sources[{i}]: place_id needs a rule or a template")
    else:
      try:
        re.compile(pid["pattern"])
      except re.error as e:
        errs.append(f"sources[{i}]: bad place_id.pattern: {e}")
  if errs:
    raise ValueError(f"{label}: " + "; ".join(errs))


def derive_problems(src: dict) -> list[str]:
  """checks of a `kind: derive` source (gazetteer/derive.py): op, two inputs with an id column each, thresholds."""
  errs = []
  if src.get("op") != "intersect":
    errs.append("op must be 'intersect'")
  ins = src.get("inputs")
  if not (isinstance(ins, list) and len(ins) == 2 and all(isinstance(x, dict) and x.get("slug") and x.get("id_column") for x in ins)):
    errs.append("inputs must be two {slug, id_column[, carry]} entries")
  else:
    if ins[0]["id_column"] == ins[1]["id_column"]:
      errs.append("the inputs' id_column must differ")
    errs += [f"inputs[{k}].carry must be a list of column names" for k, x in enumerate(ins)
             if x.get("carry") is not None and not (isinstance(x["carry"], list) and all(isinstance(c, str) for c in x["carry"]))]
  for key in ("min_area_km2", "min_part_km2"):
    if key in src and not (isinstance(src[key], (int, float)) and not isinstance(src[key], bool) and src[key] >= 0):
      errs.append(f"{key} must be a number >= 0")
  return errs


def calcofi_problems(src: dict) -> list[str]:
  """checks of a `kind: calcofi_positions` source (gazetteer/calcofi.py): `core_url` (the 75-station KML) is set; a
  source with a `page` (the Station Positions page, read for the files' links) names the two files it finds there,
  `file` (the station table) and `core_file`, each the file name its fallback URL (`url`, `core_url`) ends in."""
  errs = [] if src.get("core_url") else ["core_url missing (the 75-station KML)"]
  if not src.get("page"):
    return errs
  for name, url in (("file", "url"), ("core_file", "core_url")):
    f = src.get(name)
    if not (isinstance(f, str) and f.strip() and "/" not in f):
      errs.append(f"{name} must be the file name the page links (a source with a page)")
    elif src.get(url):
      stem, dot, ext = f.rpartition(".")
      last = str(src[url]).split("?", 1)[0].rsplit("/", 1)[-1]
      if not re.fullmatch(re.escape(stem) + r"(?:_\d+)?" + re.escape(dot + ext), last, flags=re.I):
        errs.append(f"{url} ({src[url]}) is not a link to {f}")
  return errs


def onms_problems(src: dict) -> list[str]:
  """checks of a `kind: onms_gis_page` source (gazetteer/onms.py): `sites` maps every zip file name the page links to
  {code, name}, one code per site; `expected_count`, when set, is the number of sites (the two are edited together when
  a sanctuary is added); `ignore` lists zip file names on the page that are not site boundaries; `simplify` is
  {over_vertices, tolerance_deg} (a geometry built from a file of more vertices is simplified by that many degrees);
  `lock` names the JSON file beside the config that says which earlier geometry each zip was built into."""
  errs = []
  sites = src.get("sites")
  ok = (isinstance(sites, dict) and sites and all(
    isinstance(f, str) and f.lower().endswith(".zip") and "/" not in f and isinstance(v, dict)
    and all(isinstance(v.get(k), str) and v[k].strip() for k in ("code", "name")) for f, v in sites.items()))
  if not ok:
    return ["sites must map each zip file name to {code, name}"]
  codes = [v["code"] for v in sites.values()]
  dup = sorted({c for c in codes if codes.count(c) > 1})
  if dup:
    errs.append(f"sites: code(s) listed twice: {dup}")
  if src.get("expected_count") is not None and src["expected_count"] != len(sites):
    errs.append(f"expected_count is {src['expected_count']} but sites lists {len(sites)}")
  ignore = src.get("ignore")
  if ignore is not None and not (isinstance(ignore, list) and all(isinstance(f, str) and f for f in ignore)):
    errs.append("ignore must be a list of zip file names")
  elif ignore and set(ignore) & set(sites):
    errs.append(f"ignore names file(s) that sites lists: {sorted(set(ignore) & set(sites))}")
  simp = src.get("simplify")
  num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0
  if simp is not None and not (isinstance(simp, dict) and set(simp) == {"over_vertices", "tolerance_deg"}
                               and isinstance(simp["over_vertices"], int) and num(simp["over_vertices"])
                               and num(simp["tolerance_deg"])):
    errs.append("simplify must be {over_vertices: a whole number > 0, tolerance_deg: degrees > 0}")
  lock = src.get("lock")
  if lock is not None and not (isinstance(lock, str) and lock.endswith(".json") and "/" not in lock):
    errs.append("lock must be the name of a .json file beside the config")
  return errs


def display_problems(cfg: dict) -> list[str]:
  """checks of `display: {via, id_from}`: a collection with no geometry of its own to publish (a derived piece of a
  reference collection) is drawn by another collection's PMTiles (`via`), each piece in the one whose place_id equals
  the piece's `id_from` column. e.g. fao_high_seas until 2026-12-22: {via: fao_major_areas, id_from: fao_id}."""
  d = cfg.get("display")
  if d is None:
    return []
  if not (isinstance(d, dict) and set(d) == {"via", "id_from"} and all(isinstance(v, str) and v for v in d.values())):
    return ["display must be {via: <collection slug>, id_from: <column holding that collection's place_id>}"]
  if d["via"] == cfg.get("slug"):
    return ["display.via cannot be the collection itself"]
  return []


def reference_problems(cfg: dict) -> list[str]:
  """checks of the optional link-back keys: `place_url` (a template of the place's page at its source, rendered per
  index row), `display` (see display_problems) and `reference` (a collection whose data we do not republish: drawn from
  the publisher's own XYZ tiles, `tiles`, one boundary at a time from `feature_url`, which takes the row's `{source_id}`)."""
  errs = display_problems(cfg)
  pu = cfg.get("place_url")
  if pu is not None and not (isinstance(pu, str) and "{" in pu and (pu.startswith("http") or pu.startswith("{"))):
    errs.append("place_url must be a template with at least one {FIELD}: an http(s) URL, or a field holding one")
  ref = cfg.get("reference")
  if ref is None:
    return errs
  if cfg.get("display"):
    errs.append("a collection has `reference` (the publisher's tiles) or `display` (drawn by another collection), not both")
  if not isinstance(ref, dict) or not ref.get("tiles"):
    return errs + ["reference.tiles missing (an XYZ tile URL template)"]
  if not all(k in ref["tiles"] for k in ("{z}", "{x}", "{y}")):
    errs.append("reference.tiles needs {z}, {x} and {y}")
  if ref.get("feature_url") and "{source_id}" not in ref["feature_url"]:
    errs.append("reference.feature_url needs {source_id}")
  if ref.get("info_url"):                      # identify on click: the publisher's WMS GetFeatureInfo, no geometry
    if "{bbox}" not in ref["info_url"]:
      errs.append("reference.info_url needs {bbox} (west,south,east,north around the clicked point)")
    if not ref.get("info_id"):
      errs.append("reference.info_url needs reference.info_id (the response field holding the place's source_id or name)")
  for k in ("minzoom", "maxzoom", "tile_size"):
    if k in ref and not isinstance(ref[k], int):
      errs.append(f"reference.{k} must be an integer")
  return errs


def source_setting(cfg: dict, src: dict, key: str):
  """a per-source setting falling back to the collection-level one."""
  return src.get(key) if src.get(key) is not None else cfg.get(key)


def load_all(sources_dir: str | Path) -> dict[str, dict]:
  """every layer config under sources_dir/*/*.yml, keyed by slug (duplicate slugs are an error); `_*.yml` files are
  bases for `extends`, not layers."""
  out: dict[str, dict] = {}
  for p in sorted(q for q in Path(sources_dir).glob("*/*.yml") if not q.name.startswith("_")):
    cfg = load_layer_config(p)
    if cfg["slug"] in out:
      raise ValueError(f"duplicate slug {cfg['slug']} in {p}")
    out[cfg["slug"]] = cfg
  return out

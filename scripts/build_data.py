#!/usr/bin/env python3
"""Build web-ready GeoJSON/JSON for the rail map from the open China Railway GTFS feed.

Inputs (data/raw/):
  output_gtfs.zip   https://github.com/wensimehrp/chinese-railway-gtfs (CC BY 4.0)
  lines.json        railway line catalog from the same release

Outputs (public/data/):
  stations.geojson  stations with name/pinyin/en and service counts
  shapes.geojson    simplified train path geometry, deduplicated by shape_id
  trips.json        compact timetable: trips, stop sequences, calendars
  lines.json        line catalog (station lists per named railway line)
  meta.json         feed info & build stats
"""
import csv, io, json, math, os, re, sys, time, zipfile
from collections import defaultdict, Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "public", "data")
os.makedirs(OUT, exist_ok=True)

ZIP = os.path.join(RAW, "output_gtfs.zip")
SIMPLIFY_TOL = 0.004  # degrees, ~400 m; keeps curves while cutting vertex count
CLS_ORDER = {"G": 0, "D": 1, "C": 2, "P": 3}


def classify(train_no: str) -> str:
    c = (train_no or "")[:1].upper()
    if c == "G":
        return "G"
    if c == "D":
        return "D"
    if c == "C":
        return "C"
    return "P"


def to_minutes(t: str):
    """GTFS time 'HH:MM:SS' -> minutes since service day start (may exceed 1440)."""
    if not t:
        return None
    try:
        h, m, s = t.split(":")
        return int(h) * 60 + int(m)
    except Exception:
        return None


def read_csv(z, name):
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))


def rdp(points, eps):
    """Iterative Ramer-Douglas-Peucker on [(lon, lat), ...]."""
    n = len(points)
    if n < 3:
        return points
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = points[a]
        bx, by = points[b]
        dx, dy = bx - ax, by - ay
        den = dx * dx + dy * dy
        max_d, idx = -1.0, -1
        for i in range(a + 1, b):
            px, py = points[i]
            if den == 0:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * dx + (py - ay) * dy) / den
                t = 0.0 if t < 0 else (1.0 if t > 1 else t)
                qx, qy = ax + t * dx, ay + t * dy
                d = (px - qx) ** 2 + (py - qy) ** 2
            if d > max_d:
                max_d, idx = d, i
        if idx != -1 and max_d > eps * eps:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for p, k in zip(points, keep) if k]


def main():
    t0 = time.time()
    z = zipfile.ZipFile(ZIP)

    # ---------- feed info ----------
    feed = next(read_csv(z, "feed_info.txt"))
    print("feed:", feed)

    # ---------- stops + translations ----------
    stops = {}
    for r in read_csv(z, "stops.txt"):
        try:
            lat, lon = float(r["stop_lat"]), float(r["stop_lon"])
        except Exception:
            continue
        stops[r["stop_id"]] = {
            "id": r["stop_id"],
            "name": r["stop_name"].strip(),
            "lat": lat,
            "lon": lon,
            "en": None,
            "py": None,
            "loc": r.get("location_type") or "0",
        }
    for r in read_csv(z, "translations.txt"):
        if r["table_name"] == "stops" and r["field_name"] == "stop_name":
            s = stops.get(r["record_id"])
            if not s:
                continue
            if r["language"] == "en":
                s["en"] = r["translation"]
            elif r["language"] == "zh-Latn-pinyin":
                s["py"] = r["translation"]

    # ---------- routes / trips ----------
    route_name = {}
    for r in read_csv(z, "routes.txt"):
        route_name[r["route_id"]] = (r.get("route_short_name") or r["route_id"]).strip()

    trips = {}
    shape_trips = defaultdict(list)
    for r in read_csv(z, "trips.txt"):
        rid = r["route_id"]
        no = (r.get("trip_short_name") or route_name.get(rid) or rid).strip()
        trips[r["trip_id"]] = {
            "id": r["trip_id"],
            "no": no,
            "cls": classify(no),
            "headsign": (r.get("trip_headsign") or "").strip(),
            "service": r["service_id"],
            "shape": r.get("shape_id") or None,
            "stops": [],
        }

    # ---------- calendars ----------
    calendars = defaultdict(list)
    for r in read_csv(z, "calendar_dates.txt"):
        if r["exception_type"] == "1":
            calendars[r["service_id"]].append(r["date"])
    cal_list = sorted(calendars.keys())
    cal_idx = {sid: i for i, sid in enumerate(cal_list)}
    for sid in cal_list:
        calendars[sid].sort()

    # ---------- stop_times ----------
    for r in read_csv(z, "stop_times.txt"):
        tr = trips.get(r["trip_id"])
        if not tr:
            continue
        try:
            seq = int(r["stop_sequence"])
        except Exception:
            seq = 0
        tr["stops"].append(
            (
                seq,
                r["stop_id"],
                to_minutes(r["arrival_time"]),
                to_minutes(r["departure_time"]),
            )
        )

    station_dep = Counter()        # station id -> departures (trips serving)
    station_cls = defaultdict(Counter)
    station_lines = defaultdict(set)
    # station usage + validate stops referenced
    for tr in trips.values():
        tr["stops"].sort(key=lambda x: x[0])
        clean = []
        for seq, sid, arr, dep in tr["stops"]:
            if sid not in stops:
                continue
            clean.append((sid, arr if arr is not None else dep, dep if dep is not None else arr))
        tr["stops"] = clean
        if not clean:
            continue
        for sid, _, _ in clean:
            station_dep[sid] += 1
            station_cls[sid][tr["cls"]] += 1
        for sid, _, _ in clean:
            station_lines[sid].add(tr["no"])
        if tr["shape"]:
            shape_trips[tr["shape"]].append(tr)

    # ---------- station -> railway line names (from lines.json catalog) ----------
    cat_raw = json.load(open(os.path.join(RAW, "lines.json"), encoding="utf-8"))
    line_catalog = []
    name_to_lines = defaultdict(set)
    for line_name, rows in cat_raw.items():
        sts = []
        provs = Counter()
        for row in rows:
            if len(row) < 7:
                continue
            st_name = row[1].strip()
            code = row[2].strip()
            city = row[5].strip()
            prov = row[6].strip()
            km = row[7].strip() if len(row) > 7 else ""
            seg = row[8].strip() if len(row) > 8 else ""
            conn = [c.strip() for c in row[9:] if c and c.strip() and c.strip() != "\u00a0"]
            sts.append(
                {
                    "name": st_name,
                    "code": code,
                    "city": city,
                    "prov": prov,
                    "km": km,
                    "seg": seg,
                    "conn": conn,
                }
            )
            if prov:
                provs[prov] += 1
            if st_name:
                name_to_lines[st_name].add(line_name)
        if sts:
            line_catalog.append(
                {
                    "name": line_name,
                    "stations": sts,
                    "provs": [p for p, _ in provs.most_common(4)],
                }
            )
    line_catalog.sort(key=lambda x: x["name"])

    # only keep stations that are actually served by some trip
    used = [sid for sid in stops if station_dep[sid] > 0]
    used.sort(key=lambda s: -station_dep[s])
    sidx = {sid: i for i, sid in enumerate(used)}

    station_feats = []
    for sid in used:
        s = stops[sid]
        cls_counts = station_cls[sid]
        dep = station_dep[sid]
        level = 0
        if dep >= 200 or (cls_counts["G"] + cls_counts["D"] + cls_counts["C"]) >= 120:
            level = 0
        elif dep >= 110:
            level = 1
        elif dep >= 40:
            level = 2
        elif dep >= 8:
            level = 3
        else:
            level = 4
        station_feats.append(
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [round(s["lon"], 5), round(s["lat"], 5)]},
                "properties": {
                    "id": sid,
                    "name": s["name"],
                    "en": s["en"] or "",
                    "py": s["py"] or "",
                    "dep": dep,
                    "g": cls_counts["G"],
                    "d": cls_counts["D"],
                    "c": cls_counts["C"],
                    "p": cls_counts["P"],
                    "lvl": level,
                    "lines": sorted(name_to_lines.get(s["name"], []))[:6],
                },
            }
        )
    stations_fc = {"type": "FeatureCollection", "features": station_feats}
    json.dump(stations_fc, open(os.path.join(OUT, "stations.geojson"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    # ---------- shapes ----------
    # stream shapes.txt grouped by shape_id (file is ordered by shape_id)
    shapes_pts = {}
    print("reading shapes ...")
    with z.open("shapes.txt") as f:
        rd = csv.reader(io.TextIOWrapper(f, "utf-8-sig"))
        next(rd)
        cur_id, cur = None, []
        total_pts = 0
        for row in rd:
            sid = row[0]
            if sid != cur_id:
                if cur_id is not None:
                    shapes_pts[cur_id] = cur
                cur_id, cur = sid, []
            try:
                cur.append((float(row[2]), float(row[1])))  # lon, lat
            except Exception:
                continue
        if cur_id is not None:
            shapes_pts[cur_id] = cur
    print("shapes parsed:", len(shapes_pts), "in", round(time.time() - t0, 1), "s")

    shape_feats = []
    kept_pts = 0
    for sid, pts in shapes_pts.items():
        trs = shape_trips.get(sid)
        if not trs or len(pts) < 2:
            continue
        # A shape can be shared by several train classes (e.g. a conventional train
        # running over a high-speed corridor). Emit one feature per class so the map
        # can hide fast classes without losing the conventional path, and vice versa.
        by_cls = defaultdict(list)
        for x in trs:
            by_cls[x["cls"]].append(x)
        simp = rdp(pts, SIMPLIFY_TOL)
        if len(simp) < 2:
            simp = [pts[0], pts[-1]]
        # drop consecutive duplicates after rounding
        coords = []
        for lon, lat in simp:
            p = [round(lon, 4), round(lat, 4)]
            if not coords or coords[-1] != p:
                coords.append(p)
        if len(coords) < 2:
            continue
        for cls in sorted(by_cls, key=lambda c: CLS_ORDER[c]):
            group = sorted(by_cls[cls], key=lambda x: -len(x["stops"]))
            nos = []
            for x in group:
                if x["no"] not in nos:
                    nos.append(x["no"])
                if len(nos) >= 4:
                    break
            kept_pts += len(coords)
            shape_feats.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": coords},
                    "properties": {
                        "sid": sid,
                        "cls": cls,
                        "no": group[0]["no"],
                        "nos": ",".join(nos),
                        "n": len(group),
                    },
                }
            )
        if len(shape_feats) % 1500 < 5:
            print("  simplified", len(shape_feats), "features, pts", kept_pts, "t=", round(time.time() - t0, 1))
    shapes_fc = {"type": "FeatureCollection", "features": shape_feats}
    json.dump(shapes_fc, open(os.path.join(OUT, "shapes.geojson"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("shapes out:", len(shape_feats), "features,", kept_pts, "pts, size",
          round(os.path.getsize(os.path.join(OUT, "shapes.geojson")) / 1048576, 2), "MB, t=", round(time.time() - t0, 1))

    # ---------- trips timetable ----------
    out_trips = []
    for tr in trips.values():
        if not tr["stops"]:
            continue
        stops_out = []
        for sid, arr, dep in tr["stops"]:
            if sid not in sidx:
                continue
            stops_out.append([sidx[sid], int(arr), int(dep)])
        if len(stops_out) < 2:
            continue
        out_trips.append(
            {
                "id": tr["id"],
                "no": tr["no"],
                "c": tr["cls"],
                "h": tr["headsign"],
                "s": tr["shape"] or "",
                "k": cal_idx.get(tr["service"], -1),
                "st": stops_out,
            }
        )
    out_trips.sort(key=lambda x: (CLS_ORDER[x["c"]], x["no"]))
    all_dates = sorted({d for v in calendars.values() for d in v})
    timetable = {
        "v": feed.get("feed_version", ""),
        "start": feed.get("feed_start_date", ""),
        "end": feed.get("feed_end_date", ""),
        "stations": [
            {
                "id": stops[s]["id"],
                "name": stops[s]["name"],
                "lon": round(stops[s]["lon"], 5),
                "lat": round(stops[s]["lat"], 5),
            }
            for s in used
        ],
        "cal": [calendars[sid] for sid in cal_list],
        "trips": out_trips,
    }
    json.dump(timetable, open(os.path.join(OUT, "trips.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("trips out:", len(out_trips), "size", round(os.path.getsize(os.path.join(OUT, "trips.json")) / 1048576, 2), "MB")

    # ---------- line catalog ----------
    json.dump(line_catalog, open(os.path.join(OUT, "lines.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("line catalog:", len(line_catalog), "size", round(os.path.getsize(os.path.join(OUT, "lines.json")) / 1048576, 2), "MB")

    # ---------- meta ----------
    cls_counter = Counter(tr["c"] for tr in out_trips)
    meta = {
        "feed_version": feed.get("feed_version"),
        "start": feed.get("feed_start_date"),
        "end": feed.get("feed_end_date"),
        "built_at": time.strftime("%Y-%m-%d"),
        "stations": len(station_feats),
        "shapes": len(shape_feats),
        "shapes_pts": kept_pts,
        "trips": len(out_trips),
        "classes": cls_counter,
        "line_catalog": len(line_catalog),
        "simplify_tol": SIMPLIFY_TOL,
        "attribution": [
            "时刻与车站数据：wensimehrp/chinese-railway-gtfs（CC BY 4.0）",
            "车站坐标：OpenStreetMap 贡献者（ODbL）",
            "底图：OpenFreeMap / OpenMapTiles / OpenStreetMap",
        ],
    }
    json.dump(meta, open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("META", json.dumps(meta, ensure_ascii=False))
    print("done in", round(time.time() - t0, 1), "s")


if __name__ == "__main__":
    main()

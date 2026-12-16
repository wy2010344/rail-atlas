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
import csv, heapq, io, json, math, os, re, sys, time, zipfile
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

    # ---------- curated station coordinate fixes ----------
    # Upstream coordinates.csv misses a handful of new stations; gen_gtfs fills
    # them by interpolating neighbours, which produces wrong coordinates
    # (e.g. 成都龙泉驿 shares 淮口南's coordinates). Override them here.
    coord_fix_path = os.path.join(ROOT, "scripts", "station_coords.json")
    if os.path.exists(coord_fix_path):
        fixes = json.load(open(coord_fix_path, encoding="utf-8")).get("stations", {})
        n_fix = 0
        for s in stops.values():
            f = fixes.get(s["name"])
            if f:
                s["lon"] = float(f["lon"])
                s["lat"] = float(f["lat"])
                n_fix += 1
        print("station coordinate overrides applied:", n_fix)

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

    # only keep stations that are actually served by some trip;
    # merge duplicate stop_ids that share a station name (upstream carries two
    # telecodes for a few stations, e.g. 成都东 ICW / WEI, at identical coordinates)
    name_ids = defaultdict(list)
    for sid in stops:
        if station_dep[sid] > 0:
            name_ids[stops[sid]["name"]].append(sid)
    rep_of_name = {}
    agg_dep = {}
    agg_cls = {}
    for nm, ids in name_ids.items():
        rep = max(ids, key=lambda x: station_dep[x])
        rep_of_name[nm] = rep
        agg_dep[rep] = sum(station_dep[x] for x in ids)
        cc = Counter()
        for x in ids:
            cc.update(station_cls[x])
        agg_cls[rep] = cc
    used = sorted(rep_of_name.values(), key=lambda s: -agg_dep[s])
    idx_of_rep = {rep: i for i, rep in enumerate(used)}
    sidx = {}
    for nm, ids in name_ids.items():
        for x in ids:
            sidx[x] = idx_of_rep[rep_of_name[nm]]
    print("stations:", len(used), "merged duplicate telecodes:", sum(len(v) for v in name_ids.values()) - len(used))

    station_feats = []
    for sid in used:
        s = stops[sid]
        cls_counts = agg_cls[sid]
        dep = agg_dep[sid]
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

    # ---------- simplify existing shapes ----------
    shape_simp = {}
    for sid, pts in shapes_pts.items():
        trs = shape_trips.get(sid)
        if not trs or len(pts) < 2:
            continue
        simp = rdp(pts, SIMPLIFY_TOL)
        if len(simp) < 2:
            simp = [pts[0], pts[-1]]
        # drop consecutive duplicates after rounding
        coords = []
        for lon, lat in simp:
            p = [round(lon, 4), round(lat, 4)]
            if not coords or coords[-1] != p:
                coords.append(p)
        if len(coords) >= 2:
            shape_simp[sid] = coords

    def dist_km(a, b):
        return math.hypot((a[0] - b[0]) * 96.0, (a[1] - b[1]) * 111.0)

    def plen(coords):
        return sum(dist_km(coords[i], coords[i + 1]) for i in range(len(coords) - 1))

    sc = [(stops[s]["lon"], stops[s]["lat"]) for s in used]  # canonical station coords

    # ---------- station-pair edges extracted from existing shapes ----------
    # Upstream leaves shape_id empty for ~12% of trips (mostly 2026 renumbered
    # trains and new lines). Reconstruct those paths from the geometry we do have:
    # build a graph of station-to-station rail segments, snap stations onto it, and
    # route missing stop pairs along real track. Legs that cannot be routed fall
    # back to a straight segment between the two stations.
    edges = {}  # (a, b) a < b -> coords from a to b
    osm_path = os.path.join(RAW, "osm_railways.json")
    if os.path.exists(osm_path) and os.path.getsize(osm_path) > 1000:
        # OpenStreetMap mainline rail network (scripts/fetch_osm.mjs, refreshed
        # manually with `npm run data:osm`). Merge way endpoints into graph nodes
        # (~60 m tolerance) so connected ways share nodes; double-track parallel
        # ways collapse into a single edge per node pair.
        osm_fc = json.load(open(osm_path, encoding="utf-8"))
        NCELL = 0.001
        NTOL = 0.06  # ~60 m in scaled km units
        nodes = {}
        node_pts = []

        def node_of(p):
            cx, cy = int(p[0] // NCELL), int(p[1] // NCELL)
            best, bd = None, NTOL
            for ix in (cx - 1, cx, cx + 1):
                for iy in (cy - 1, cy, cy + 1):
                    for ni in nodes.get((ix, iy), ()):
                        q = node_pts[ni]
                        d = max(abs(q[0] - p[0]) * 96.0, abs(q[1] - p[1]) * 111.0)
                        if d < bd:
                            bd, best = d, ni
            if best is not None:
                return best
            ni = len(node_pts)
            node_pts.append((p[0], p[1]))
            nodes.setdefault((cx, cy), []).append(ni)
            return ni

        for f in osm_fc["features"]:
            coords = f["geometry"]["coordinates"]
            if len(coords) < 2:
                continue
            seg = [coords[0]]
            prev = node_of(coords[0])
            for k in range(1, len(coords)):
                cur = node_of(coords[k])
                seg.append(coords[k])
                if cur != prev:
                    key = (min(prev, cur), max(prev, cur))
                    s = seg if prev < cur else seg[::-1]
                    if key not in edges:
                        edges[key] = [(round(p[0], 5), round(p[1], 5)) for p in s]
                    seg = [coords[k]]
                    prev = cur
        print(f"rail network: OSM ({osm_fc.get('fetchedAt', 'unknown date')}), "
              f"{len(node_pts)} nodes, {len(edges)} edges, t=", round(time.time() - t0, 1))
    else:
        # fallback: station-pair geometry extracted from the GTFS shapes we have
        for sid, coords in shape_simp.items():
            for tr in shape_trips[sid]:
                st = [sidx[x[0]] for x in tr["stops"] if x[0] in sidx]
                if len(st) < 2:
                    continue
                idxs = []
                prev = 0
                n = len(coords)
                for si in st:
                    s = stops[used[si]]
                    best = 1e18
                    bi = prev
                    for k in range(prev, n):
                        c = coords[k]
                        dx = (c[0] - s["lon"]) * 96.0
                        dy = (c[1] - s["lat"]) * 111.0
                        d = dx * dx + dy * dy
                        if d < best:
                            best = d
                            bi = k
                    idxs.append(bi)
                    prev = bi
                for i in range(len(st) - 1):
                    a, b = st[i], st[i + 1]
                    if a == b:
                        continue
                    ia, ib = idxs[i], idxs[i + 1]
                    if ib <= ia:
                        continue
                    sub = coords[ia:ib + 1]
                    # some upstream shapes are so coarse that two consecutive stops map to
                    # adjacent vertices hundreds of km apart; do not use those as track
                    if len(sub) == 2 and dist_km(sub[0], sub[1]) > 30.0:
                        continue
                    if a < b:
                        key, c2 = (a, b), sub
                    else:
                        key, c2 = (b, a), sub[::-1]
                    if key not in edges:
                        edges[key] = c2
        print("rail network: GTFS station-pair edges,", len(edges), "edges, t=", round(time.time() - t0, 1))

    # ---------- geometric graph with station snapping ----------
    CELL = 0.2
    grid = defaultdict(list)
    for key, coords in edges.items():
        for k, (lon, lat) in enumerate(coords):
            grid[(int(lon // CELL), int(lat // CELL))].append((lon, lat, key, k))

    def snap_point(lon, lat):
        cx, cy = int(lon // CELL), int(lat // CELL)
        best = None
        bd = 1e18
        for r in range(1, 8):
            for ix in range(cx - r, cx + r + 1):
                for iy in range(cy - r, cy + r + 1):
                    if max(abs(ix - cx), abs(iy - cy)) != r:
                        continue
                    for plon, plat, key, k in grid.get((ix, iy), ()):
                        dx = (plon - lon) * 96.0
                        dy = (plat - lat) * 111.0
                        d = dx * dx + dy * dy
                        if d < bd:
                            bd = d
                            best = (key, k)
            if best is not None and bd < (r * CELL * 96 * 0.8) ** 2:
                break
        if best is None:
            return None
        key, k = best
        coords = edges[key]
        bp = None
        bd2 = 1e18
        bseg, bt = 0, 0.0
        for s in (k - 1, k):
            if s < 0 or s + 1 >= len(coords):
                continue
            p, q = coords[s], coords[s + 1]
            ax, ay = (p[0] - lon) * 96.0, (p[1] - lat) * 111.0
            bx, by = (q[0] - lon) * 96.0, (q[1] - lat) * 111.0
            dx, dy = bx - ax, by - ay
            den = dx * dx + dy * dy
            tt = 0.0 if den == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / den))
            px, py = lon + (ax + tt * dx) / 96.0, lat + (ay + tt * dy) / 111.0
            dd = ((px - lon) * 96.0) ** 2 + ((py - lat) * 111.0) ** 2
            if dd < bd2:
                bd2 = dd
                bp = (round(px, 5), round(py, 5))
                bseg, bt = s, tt
        return math.sqrt(bd2), key, bseg, bt, bp

    SNAP_MAX = 12.0
    station_snap = {}
    edge_snaps = defaultdict(list)
    for i, (lon, lat) in enumerate(sc):
        r = snap_point(lon, lat)
        if not r:
            continue
        d, key, seg, tt, P = r
        if d > SNAP_MAX:
            continue
        a, b = key
        coords = edges[key]
        cum = [0.0]
        for k in range(len(coords) - 1):
            cum.append(cum[-1] + dist_km(coords[k], coords[k + 1]))
        pos = cum[seg] + tt * (cum[seg + 1] - cum[seg])
        if pos <= 1e-6 and i != a:
            station_snap[i] = (d, key, seg, tt, P, a)
        elif pos >= cum[-1] - 1e-6 and i != b:
            station_snap[i] = (d, key, seg, tt, P, b)
        else:
            station_snap[i] = (d, key, seg, tt, P, None)
            if i != a and i != b:
                edge_snaps[key].append((seg, tt, i, P))
    print("stations snapped to network:", len(station_snap), "of", len(used))

    adj = defaultdict(list)

    def add_edge(u, v, coords):
        L = plen(coords)
        adj[u].append((v, L, coords))
        adj[v].append((u, L, coords[::-1]))

    def cumlen(coords):
        cum = [0.0]
        for k in range(len(coords) - 1):
            cum.append(cum[-1] + dist_km(coords[k], coords[k + 1]))
        return cum

    def point_at(coords, cum, pos):
        if pos <= 0:
            return coords[0]
        if pos >= cum[-1]:
            return coords[-1]
        lo, hi = 0, len(cum) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if cum[mid] <= pos:
                lo = mid
            else:
                hi = mid
        seg = cum[lo + 1] - cum[lo]
        tt = 0.0 if seg == 0 else (pos - cum[lo]) / seg
        p, q = coords[lo], coords[lo + 1]
        return (round(p[0] + (q[0] - p[0]) * tt, 5), round(p[1] + (q[1] - p[1]) * tt, 5))

    def sub_poly(coords, cum, p0, p1):
        out = [point_at(coords, cum, p0)]
        for k in range(1, len(coords) - 1):
            if p0 < cum[k] < p1:
                out.append(tuple(coords[k]))
        out.append(point_at(coords, cum, p1))
        res = [out[0]]
        for p in out[1:]:
            if p != res[-1]:
                res.append(p)
        return res

    for key, coords in edges.items():
        a, b = key
        cum = cumlen(coords)
        items = []
        for seg, tt, si, P in edge_snaps.get(key, []):
            pos = cum[seg] + tt * (cum[seg + 1] - cum[seg])
            items.append((pos, ("S", si)))
        items.sort()
        chain = [(0.0, a)] + items + [(cum[-1], b)]
        for j in range(len(chain) - 1):
            p0, n0 = chain[j]
            p1, n1 = chain[j + 1]
            if p1 - p0 < 1e-9:
                continue
            sub = sub_poly(coords, cum, p0, p1)
            if len(sub) >= 2:
                add_edge(n0, n1, sub)

    for si, (d, key, seg, tt, P, ep) in station_snap.items():
        a, b = key
        if si == a or si == b:
            continue
        if ep is not None:
            if ep != si:
                add_edge(si, ep, [tuple(sc[si]), P])
        else:
            add_edge(si, ("S", si), [tuple(sc[si]), P])

    route_cache = {}

    def route(a, b, limit):
        ck = (a, b)
        if ck in route_cache:
            return route_cache[ck]
        if a not in adj or b not in adj:
            route_cache[ck] = None
            return None
        cnt = 0
        pq = [(0.0, cnt, a)]
        bestd = {a: 0.0}
        prev = {}
        found = False
        while pq:
            d, _, u = heapq.heappop(pq)
            if d > limit or d > bestd.get(u, 1e18):
                continue
            if u == b:
                found = True
                break
            for v, L, coords in adj[u]:
                nd = d + L
                if nd <= limit and nd < bestd.get(v, 1e18) - 1e-9:
                    bestd[v] = nd
                    prev[v] = (u, coords)
                    cnt += 1
                    heapq.heappush(pq, (nd, cnt, v))
        if not found:
            route_cache[ck] = None
            return None
        parts = []
        u = b
        while u != a:
            pu, coords = prev[u]
            parts.append(coords)
            u = pu
        parts.reverse()
        coords = []
        for seg in parts:
            for p in seg:
                if not coords or coords[-1] != p:
                    coords.append(list(p))
        route_cache[ck] = (coords, bestd[b])
        return route_cache[ck]

    # ---------- synthesize shapes for trips lacking one ----------
    est_shapes = {}
    n_net = n_straight = n_est_trips = 0
    for tr in trips.values():
        if tr["shape"] or len(tr["stops"]) < 2:
            continue
        st = [sidx[x[0]] for x in tr["stops"] if x[0] in sidx]
        if len(st) < 2:
            continue
        coords = []
        for a, b in zip(st, st[1:]):
            if a == b:
                continue
            ca, cb = sc[a], sc[b]
            straight = dist_km(ca, cb)
            lim = max(straight * 1.6, straight + 30.0)
            seg = None
            r = route(a, b, lim)
            if r and r[1] <= lim:
                seg = r[0]
                n_net += 1
            else:
                # no usable track geometry for this leg: fall back to a straight
                # segment between the two stations (drawn under the train's class)
                seg = [[ca[0], ca[1]], [cb[0], cb[1]]]
                n_straight += 1
            for p in seg:
                q = [round(float(p[0]), 4), round(float(p[1]), 4)]
                if not coords or coords[-1] != q:
                    coords.append(q)
        if len(coords) < 2:
            continue
        simp = rdp([tuple(p) for p in coords], 0.0015)
        coords = []
        for p in simp:
            q = [round(p[0], 4), round(p[1], 4)]
            if not coords or coords[-1] != q:
                coords.append(q)
        if len(coords) < 2:
            coords = [[round(sc[st[0]][0], 4), round(sc[st[0]][1], 4)], [round(sc[st[-1]][0], 4), round(sc[st[-1]][1], 4)]]
        gkey = tuple(map(tuple, coords))
        if gkey in est_shapes:
            e = est_shapes[gkey]
            e[4] += 1
            if len(e[3]) < 4 and tr["no"] not in e[3]:
                e[3].append(tr["no"])
            tr["shape"] = e[0]
        else:
            sid = f"est-{len(est_shapes) + 1}"
            est_shapes[gkey] = [sid, coords, tr["cls"], [tr["no"]], 1]
            tr["shape"] = sid
        n_est_trips += 1

    print(f"estimated shapes: {len(est_shapes)} for {n_est_trips} trips (network {n_net} legs, straight {n_straight} legs)")

    # ---------- emit shape features ----------
    shape_feats = []
    kept_pts = 0
    for sid, coords in shape_simp.items():
        trs = shape_trips[sid]
        # A shape can be shared by several train classes (e.g. a conventional train
        # running over a high-speed corridor). Emit one feature per class so the map
        # can hide fast classes without losing the conventional path, and vice versa.
        by_cls = defaultdict(list)
        for x in trs:
            by_cls[x["cls"]].append(x)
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
                        "est": 0,
                    },
                }
            )
    for gkey, (sid, coords, cls, nos, n) in est_shapes.items():
        kept_pts += len(coords)
        shape_feats.append(
            {
                "type": "Feature",
                "geometry": {"type": "LineString", "coordinates": coords},
                "properties": {
                    "sid": sid,
                    "cls": cls,
                    "no": nos[0],
                    "nos": ",".join(nos),
                    "n": n,
                    "est": 1,
                },
            }
        )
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
        "shapes_est": len(est_shapes),
        "shapes_est_trips": n_est_trips,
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

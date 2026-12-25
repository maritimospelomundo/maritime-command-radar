"""Publish only CMEMS ocean fields around an extrapolation from already public fixes."""
import base64, json, math, os
from datetime import datetime, timezone
from pathlib import Path
import numpy as np
import copernicusmarine as cm

def track():
    data = json.loads(Path("site/data/latest.json").read_text())
    points = {}
    for key in ("spotPosition","marineTrafficPosition","vesselApiPosition"):
        group = data.get(key) or {}
        for p in (group.get("history") or []) + [group.get("lastKnown")]:
            if not p or p.get("suspected_glitch") or not p.get("dateTime"): continue
            t = datetime.fromisoformat(p["dateTime"]).timestamp()
            if t <= now: points[t] = (float(p["latitude"]),float(p["longitude"]))
    t = max(points)
    if now-t > 43200: raise ValueError("Fix older than 12 hours")
    lat,lon = points[t]
    prev = max(k for k in points if 3600 <= t-k <= 43200)
    y,x = points[prev]
    dy,dx = (lat-y)*3600/(t-prev), ((lon-x+180)%360-180)*3600/(t-prev)
    if math.hypot(dy,dx*math.cos(math.radians(lat)))*60 > 30: raise ValueError("Check positions")
    def pos(h):
        elapsed = (now-t)/3600+h
        return lat+dy*elapsed, (lon+dx*elapsed+180)%360-180
    return pos

now = int(datetime.now(timezone.utc).timestamp())
position = track()
dataset = "cmems_mod_glo_phy_anfc_0.083deg_PT1H-m"
ds = cm.open_dataset(dataset_id=dataset, variables=["uo","vo"],
                     username=os.environ["COPERNICUSMARINE_SERVICE_USERNAME"],
                     password=os.environ["COPERNICUSMARINE_SERVICE_PASSWORD"])
if "depth" in ds.dims: ds = ds.isel(depth=0)
tiles = []
for h in range(0,156,6):
    lat,lon = position(h+3)
    if abs(lat)>80: break
    # 50 NM plus travel to the end of this six-hour block and a grid margin.
    a = 1.05+abs(position(h)[0]-lat)
    b = 1.05/math.cos(math.radians(abs(lat)+a))+abs((position(h)[1]-lon+180)%360-180)
    start = np.datetime64(now+h*3600-3600,'s')
    end = np.datetime64(now+(h+7)*3600,'s')
    for center in (lon,lon-360,lon+360):
        if center+b < -180 or center-b > 180: continue
        part = ds.sel(latitude=slice(lat-a,lat+a),longitude=slice(center-b,center+b),time=slice(start,end))
        if any(part.sizes[k]<2 for k in ("latitude","longitude","time")): continue
        v = part[["uo","vo"]].to_array().transpose("time","latitude","longitude","variable").values
        buf = np.where(np.isfinite(v)&(abs(v)<12),np.rint(v*1000),-32768).astype("<i2")
        tiles.append(dict(x=float(part.longitude[0]),y=float(part.latitude[0]),w=v.shape[2],h=v.shape[1],
                     t=part.time.values.astype("datetime64[ms]").astype(int).tolist(),uv=base64.b64encode(buf.tobytes()).decode()))
if not tiles: raise ValueError("No fields")
Path("out").mkdir(exist_ok=True)
Path("out/currents.json").write_text(json.dumps(dict(source=dataset,created=now*1000,tiles=tiles),separators=(",",":")))

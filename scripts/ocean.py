"""Crop Copernicus Marine fields to the active JRC passage. No waypoint files in Git."""
import base64, json, os, time, urllib.request, sys
from pathlib import Path

URL = 'https://abdias-corredor.gps-seafarer.chatgpt.site/api/passage?mode=coverage'
def get(url):
    with urllib.request.urlopen(url,timeout=55) as r:
        return json.load(r)

def check():
    plan = get(URL)
    now=int(time.time())
    if abs(now-plan['asOf']/1000)>900:
        raise ValueError('Expired voyage response')
    if plan['status']!='active' or not plan.get('boxes'):
        print('No active passage. Keeping previous fields.')
        return
    if os.getenv("GITHUB_EVENT_NAME")=="schedule":
        try:
            meta=get("https://raw.githubusercontent.com/maritimospelomundo/maritime-command-radar/ocean-fields/state.json")
            # Most recent 13:40 UTC refresh boundary.
            boundary=(now-49200)//86400*86400+49200
            if meta['revision']==plan['revision'] and meta['created']/1000>=boundary:
                print('Active revision already collected')
                return
        except (KeyError,ValueError,OSError):
            pass
    Path('coverage.json').write_text(json.dumps(plan))
    print('Active revision',plan['revision'],'collection windows',len(plan['boxes']))
    if os.getenv('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'],'a') as stream:
            print('collect=yes',file=stream)

if __name__=='__main__' and '--check' in sys.argv:
    check()
    sys.exit(0)

import numpy as np
import copernicusmarine as cm
plan=json.loads(Path('coverage.json').read_text())
now=int(plan['asOf']/1000)
if len(plan['boxes'])>27 or abs(time.time()-now)>1800:
    raise ValueError('Invalid or expired collection windows')
dataset = "cmems_mod_glo_phy_anfc_0.083deg_PT1H-m"
ds = cm.open_dataset(dataset_id=dataset, variables=["uo","vo"],
                     username=os.environ["COPERNICUSMARINE_SERVICE_USERNAME"],
                     password=os.environ["COPERNICUSMARINE_SERVICE_PASSWORD"])
if "depth" in ds.dims: ds = ds.isel(depth=0)
tiles = []
for h,south,north,west,east in plan['boxes']:
    if not (0<=h<=156 and h%6==0 and -90<=south<north<=90 and north-south<=12 and 0<east-west<=42):
        raise ValueError('Invalid grid request')
    start = np.datetime64(now+h*3600-3600,'s')
    end = np.datetime64(now+(h+7)*3600,'s')
    for shift in (0,-360,360):
        if east+shift < -180 or west+shift > 180: continue
        part=ds.sel(latitude=slice(south,north),longitude=slice(west+shift,east+shift),time=slice(start,end))
        if any(part.sizes[k]<2 for k in ("latitude","longitude","time")): continue
        v = part[["uo","vo"]].to_dataarray().transpose("time","latitude","longitude","variable").values
        buf = np.where(np.isfinite(v)&(abs(v)<12),np.rint(v*1000),-32768).astype("<i2")
        tiles.append(dict(x=float(part.longitude[0]),y=float(part.latitude[0]),w=v.shape[2],h=v.shape[1],
                     t=part.time.values.astype("datetime64[ms]").astype(int).tolist(),uv=base64.b64encode(buf.tobytes()).decode()))
if not tiles: raise ValueError("No fields")
latest=get(URL)
if latest.get('revision')!=plan['revision'] or latest.get('status')!='active':
    raise ValueError('Passage changed during download. Retain previous fields.')
out=Path('out')
out.mkdir(exist_ok=True)
state=dict(source=dataset,created=int(time.time())*1000,revision=plan['revision'])
(out/'state.json').write_text(json.dumps(state))
(out/'currents.json').write_text(json.dumps(dict(**state,tiles=tiles),separators=(",",":")))
print('Ready to publish revision',state['revision'],'tiles',len(tiles))

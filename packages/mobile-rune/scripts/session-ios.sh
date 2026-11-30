#!/bin/zsh
# A long session on the simulator, measured a minute at a time: the check before each TestFlight that
# the app doesn't get slower the longer it's used. It replays a real chat with messages arriving
# (Documents/replay.json, js/replay.ts), eight running tasks animating the top mascot, and every
# minute scrolls up, jumps back to the latest, types and sends, starts and stops dictation, and reads.
#
#   scripts/session-ios.sh <sim udid> [minutes=10] [label=session]
#
# Prints one line a minute (frames, GPU ms and CPU ms per frame, offscreen layer passes, instances,
# nodes, memory, late frames) and FAILS when a later minute costs clearly more than the first ones
# (GPU or CPU per frame up by half), offscreen passes stay up, or memory keeps climbing: the
# "smooth at launch, choppy after a while" class of bug. Needs a development build (`build-ios.sh`)
# signed in, with the DebugDriver, and the replay file in the app's Documents. Points are for an
# iPhone 17 Pro (402 x 874 pt): override JUMP_X/JUMP_Y, FIELD_Y, MIC_X for other sizes.
set -u
U=${1:?sim udid}; M=${2:-10}; L=${3:-session}
JUMP_X=${JUMP_X:-180}; JUMP_Y=${JUMP_Y:-687}; FIELD_Y=${FIELD_Y:-745}; MIC_X=${MIC_X:-362}
DOC="$(xcrun simctl get_app_container "$U" com.stella.rune.dev data)/Documents"
[ -f "$DOC/replay.json" ] || { echo "no $DOC/replay.json (js/replay.ts makes the chat from it)"; exit 2; }
drv() { for c in "$@"; do echo "$c" >> "$DOC/driver.txt"; sleep 0.6; done; }
xcrun simctl privacy "$U" grant microphone com.stella.rune.dev >/dev/null 2>&1
find "$DOC/conversation-cache" -delete 2>/dev/null
find "$DOC" -name "perf-$L-*.json" -delete
SIMCTL_CHILD_STELLA_PUSH=0 SIMCTL_CHILD_STELLA_REPLAY=1 SIMCTL_CHILD_STELLA_REPLAY_START=${REPLAY_START:-2400} \
  SIMCTL_CHILD_STELLA_REPLAY_SPEED=20 SIMCTL_CHILD_STELLA_REPLAY_AGENTS=8 \
  xcrun simctl launch --terminate-running-process "$U" com.stella.rune.dev >/dev/null
sleep 8
for m in $(seq 1 "$M"); do
  t0=$(date +%s)
  drv "perf?start=$L-$m"
  # Scroll up a few screens, then jump back to the latest.
  drv 'drag?x=200&y=300&dx=0&dy=350&ms=300'; sleep 2; drv 'drag?x=200&y=300&dx=0&dy=350&ms=300'; sleep 3
  drv "tap?x=$JUMP_X&y=$JUMP_Y"; sleep 4
  # Type and send.
  drv "tap?x=200&y=$FIELD_Y"; sleep 1.5; drv "type?text=checking%20minute%20$m"; sleep 1; drv "tap?x=$MIC_X&y=$FIELD_Y"; sleep 4
  # Read a little, then dictate for a few seconds.
  drv 'drag?x=200&y=500&dx=0&dy=120&ms=250'; sleep 2
  drv "tap?x=$MIC_X&y=$FIELD_Y"; sleep 4; drv "tap?x=$MIC_X&y=$FIELD_Y"; sleep 3
  while [ $(( $(date +%s) - t0 )) -lt 58 ]; do sleep 1; done
  drv "perf?stop=$L-$m"; sleep 1.5
done
python3 -I - "$DOC" "$L" "$M" <<'PY'
import json, sys
doc, label, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
rows = []
for m in range(1, n + 1):
    j = json.load(open(f"{doc}/perf-{label}-{m}.json"))
    e = j["engine"]; ix = {c: i for i, c in enumerate(e["columns"])}; fr = e["frames"]; k = max(1, len(fr))
    run = [(v, p) for v, p in zip(j["gapsMs"], j["periodMs"][1:]) if v < 100]
    r = dict(minute=m, frames=j["frames"], gpu=j["gpuMs"] / max(1, j["frames"]), cpu=sum(j["cpuMs"]) / max(1, len(j["cpuMs"])),
             lp=sum(f[ix["layer_passes"]] for f in fr) / k, inst=sum(f[ix["instances"]] for f in fr) / k,
             nodes=fr[-1][ix["nodes"]] if fr else 0, rss=j["rssMB"], late=100 * sum(1 for v, p in run if v > 1.5 * p) / max(1, len(run)))
    rows.append(r)
    print(f"{label}-{m}  frames {r['frames']}  gpu {r['gpu']:.2f} ms/f  cpu {r['cpu']:.2f} ms/f  layer passes {r['lp']:.2f}  instances {r['inst']:.0f}  nodes {r['nodes']}  rss {r['rss']:.0f} MB  late {r['late']:.1f}%")
first = rows[:2]
base = lambda key: max(r[key] for r in first)
bad = []
for r in rows[2:]:
    if r["gpu"] > 1.5 * base("gpu") + 0.2: bad.append(f"minute {r['minute']}: GPU {r['gpu']:.2f} ms/f vs {base('gpu'):.2f} at the start")
    if r["cpu"] > 1.5 * base("cpu") + 0.5: bad.append(f"minute {r['minute']}: CPU {r['cpu']:.2f} ms/f vs {base('cpu'):.2f} at the start")
    if r["lp"] > max(1.0, 2 * base("lp")): bad.append(f"minute {r['minute']}: {r['lp']:.1f} offscreen layer passes a frame")
if len(rows) >= 6 and rows[-1]["rss"] > 1.3 * rows[len(rows) // 2]["rss"]: bad.append(f"memory still climbing: {rows[len(rows) // 2]['rss']:.0f} -> {rows[-1]['rss']:.0f} MB")
print("FAIL\n  " + "\n  ".join(bad) if bad else "PASS: no minute costs more than the first ones")
sys.exit(1 if bad else 0)
PY

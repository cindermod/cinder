#!/bin/sh
# Times `cinder-scan scan` N times on a binary: wall time, peak RSS, and peak private (anonymous)
# memory sampled every 20 ms. Usage: scanner/tests/bench.sh <cinder-scan> <phoenix binary> [N] [scan options]
#   e.g. bench.sh target/release/cinder-scan discord-phoenix 5 --threads 1
# Without --threads the scan uses the CPUs it may run on, at most 16 ($CINDER_SCAN_THREADS overrides).
bin=$1; ph=$2; n=${3:-5}
shift $(( $# < 3 ? $# : 3 ))
i=1
while [ $i -le $n ]; do
  s=$(date +%s%N)
  "$bin" scan "$ph" --out /dev/null "$@" 2>/tmp/bench-scan.err & pid=$!
  anon=0; hwm=0
  while kill -0 $pid 2>/dev/null; do
    a=$(awk '/^RssAnon/{print $2}' /proc/$pid/status 2>/dev/null); [ -n "$a" ] && [ "$a" -gt "$anon" ] && anon=$a
    h=$(awk '/^VmHWM/{print $2}' /proc/$pid/status 2>/dev/null); [ -n "$h" ] && hwm=$h
    sleep 0.02
  done
  wait $pid
  echo "run $i: $(( ($(date +%s%N) - s) / 1000000 )) ms wall, peak RSS $((hwm / 1024)) MiB, peak private $((anon / 1024)) MiB, load $(cut -d' ' -f1 /proc/loadavg)"
  i=$((i + 1))
done
rm -f /tmp/bench-scan.err

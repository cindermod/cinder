#!/bin/sh
# Checks cinder-scan against the reference maps in tests/golden: for each binary given, the map it
# writes must equal golden/linux-<sha12>.json (osx-x64-<sha12>.json for an Intel Mac build) byte for
# byte, at every thread count tried, and the errors it lists (--errors) must be the same at each.
#   sh scanner/tests/golden.sh <cinder-scan> <phoenix binary>...
# Thread counts: $GOLDEN_THREADS (space-separated), else 1, every CPU ($(nproc)) and 19 (odd, and
# the first count whose split of a 305-item par_map once ran past the end).
# A binary with no reference map is reported, and fails the check.
set -u
[ $# -ge 2 ] || { echo "golden.sh <cinder-scan> <phoenix binary>...: nothing to check" >&2; exit 2; }
scan=$1; shift
dir=$(dirname "$0")/golden
counts=${GOLDEN_THREADS:-"1 $(nproc) 19"}
fail=0
tmp=$(mktemp -d)
for bin in "$@"; do
  sha=$(sha256sum "$bin" | cut -c1-12)
  name=linux-$sha
  if [ -f "$dir/osx-x64-$sha.json" ]; then name=osx-x64-$sha; fi
  ref="$dir/$name.json"
  if [ ! -f "$ref" ]; then echo "NO REFERENCE  $bin ($name)"; fail=1; continue; fi
  first=
  for k in $counts; do
    out="$tmp/map-$k.json" errs="$tmp/errors-$k.json"
    if ! "$scan" scan "$bin" --out "$out" --errors "$errs" --threads "$k" 2>"$tmp/stderr"; then
      echo "SCAN FAILED   $bin (--threads $k):"; tail -5 "$tmp/stderr"; fail=1; continue
    fi
    if cmp -s "$out" "$ref"; then echo "same          $bin ($name, --threads $k)"
    else echo "DIFFERENT     $bin ($name, --threads $k):"; diff "$ref" "$out" | head -20; fail=1; fi
    if [ -z "$first" ]; then first=$k
    elif ! cmp -s "$errs" "$tmp/errors-$first.json"; then
      echo "ERRORS DIFFER $bin (--threads $k vs $first):"; diff "$tmp/errors-$first.json" "$errs" | head -20; fail=1
    fi
  done
done
rm -rf "$tmp"
exit $fail

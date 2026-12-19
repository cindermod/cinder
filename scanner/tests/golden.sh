#!/bin/sh
# Checks cinder-scan against the reference maps in tests/golden: for each binary given, the map it
# writes must equal golden/linux-<sha12>.json byte for byte.
#   sh scanner/tests/golden.sh <cinder-scan> <phoenix binary>...
# A binary with no reference map is reported, and fails the check.
set -u
scan=$1; shift
dir=$(dirname "$0")/golden
fail=0
tmp=$(mktemp)
for bin in "$@"; do
  sha=$(sha256sum "$bin" | cut -c1-12)
  ref="$dir/linux-$sha.json"
  if [ ! -f "$ref" ]; then echo "NO REFERENCE  $bin (linux-$sha)"; fail=1; continue; fi
  if ! "$scan" scan "$bin" --out "$tmp" 2>/dev/null; then echo "SCAN FAILED   $bin"; fail=1; continue; fi
  if cmp -s "$tmp" "$ref"; then echo "same          $bin (linux-$sha)"
  else echo "DIFFERENT     $bin (linux-$sha):"; diff "$ref" "$tmp" | head -20; fail=1; fi
done
rm -f "$tmp"
exit $fail

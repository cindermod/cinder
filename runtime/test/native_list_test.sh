#!/bin/sh
# Every native test file has a script, and a line in test/run_all.py (which builds and runs them on Windows).
#   sh test/native_list_test.sh
set -e
cd "$(dirname "$0")/.."
exec python3 -I test/run_all.py --check

#!/bin/sh
# platform/linux/ui_task.cpp's test (test/ui_task_test.cpp): Cinder's task in a stand-in for the queue
# of Phoenix's UI thread, the end of an update, and builds on which it must stay out of them. Run from runtime/: sh test/ui_task_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-ui-task-test.$$
. test/sanitize.inc
${CXX:-g++} -std=c++20 -O1 -g -Wall -Wextra -Wno-attributes $SAN_FLAGS -I. -Iplatform/linux/include test/ui_task_test.cpp platform/linux/ui_task.cpp platform/linux/win32.cpp -ldl -pthread -o "$out"
rc=0
"$out" || rc=1
for c in nosymbol nofield oddfield notime nolocation novtable noarc null noend nocounter; do "$out" $c || rc=1; done
rm -f "$out"
exit $rc

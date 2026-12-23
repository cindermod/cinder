#!/bin/sh
# cinder-plugin as somebody has it from npm (tools/pack_cli.mjs): packed, installed outside this checkout with its
# dependencies, and tested there with test/cinder_plugin_test.mjs. Needs npm's registry or its cache.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
node tools/pack_cli.mjs "$tmp/package"
mkdir "$tmp/pack" "$tmp/elsewhere"
(cd "$tmp/pack" && npm pack --silent "$tmp/package" >/dev/null)
(cd "$tmp/elsewhere" && echo '{}' >package.json && npm install --silent --no-audit --no-fund "$tmp"/pack/*.tgz)
"$tmp/elsewhere/node_modules/.bin/cinder-plugin" --help >/dev/null || { echo "FAIL npm made no command" >&2; exit 1; }
grep -rl "$PWD" "$tmp/elsewhere/node_modules/cinder-plugin" && { echo "FAIL a path of this checkout is in the package" >&2; exit 1; }
CINDER_PLUGIN_CLI="$tmp/elsewhere/node_modules/cinder-plugin/tools/cinder-plugin.mjs" node test/cinder_plugin_test.mjs

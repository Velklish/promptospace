#!/bin/sh
set -eu
umask 077

# A supplied runtime keeps local installations entirely offline.
node_bin=${PSPACE_NODE:-node}
if [ -z "${PSPACE_NODE:-}" ] && [ "$#" -eq 0 ] && command -v fnm >/dev/null 2>&1; then
  runtime="$HOME/.agents/node/fnm"
  fnm install --fnm-dir "$runtime" --progress never 26
  node_bin=$(fnm exec --fnm-dir "$runtime" --using 26 node -p process.execPath)
fi
if ! "$node_bin" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)' 2>/dev/null; then
  echo 'Install Node.js 26+ or set PSPACE_NODE to its executable.' >&2
  exit 1
fi

if [ -f "$0" ]; then
  here=$(dirname "$0")
  if [ -f "$here/install.mjs" ]; then
    exec "$node_bin" "$here/install.mjs" "$@"
  fi
  if [ -f "$here/../dist/store/archive.mjs" ]; then
    exec "$node_bin" "$here/../dist/store/archive.mjs" "$@"
  fi
fi
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
curl -fsSL https://github.com/Velklish/promptospace/releases/latest/download/install.mjs -o "$scratch/install.mjs"
"$node_bin" "$scratch/install.mjs" "$@"

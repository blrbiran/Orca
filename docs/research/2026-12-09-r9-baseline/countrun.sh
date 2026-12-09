#!/bin/zsh
# Usage: countrun.sh <orca tree> <file list> <out dir>
# Runs each listed test file alone in <tree> with spawnprobe.mjs preloaded; one JSONL per file in <out dir>.
TREE=$1; LIST=$2; OUT=$3
HERE=${0:A:h}
mkdir -p $OUT
cd $TREE || exit 2
while read f; do
  o=$OUT/$(echo $f | tr / _).jsonl
  : > $o
  T=$(mktemp -d /tmp/ocXXXX)
  SPAWNPROBE_OUT=$o NODE_OPTIONS="--import $HERE/spawnprobe.mjs" TMPDIR=$T ORCA_CCLOOP_BIN=/Users/biran/code/skills/orca/ccloop/dist/cli.js \
    npx vitest run $f > $o.vitest.log 2>&1
  echo "$f exit=$? $(grep -E '^ +Tests ' $o.vitest.log)" >> $OUT/run.log
done < $LIST
echo DONE >> $OUT/run.log

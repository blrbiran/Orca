#!/bin/zsh
# Usage: abrun.sh <before tree> <after tree> <file list> <out dir>
# For each file, runs it alone in the before tree then the after tree (interleaved, so load drifts hit both alike),
# with spawnprobe.mjs preloaded and /usr/bin/time measuring the CPU of the whole process tree (user + sys, children
# included). One JSONL of probe events per file and tree; times in <out>/times.tsv: file, tree, exit, user, sys, real.
BEFORE=$1; AFTER=$2; LIST=$3; OUT=$4
HERE=${0:A:h}
mkdir -p $OUT/before $OUT/after
: > $OUT/times.tsv
while read f; do
  for side in before after; do
    if [ $side = before ]; then TREE=$BEFORE; else TREE=$AFTER; fi
    o=$OUT/$side/$(echo $f | tr / _).jsonl
    : > $o
    T=$(mktemp -d /tmp/oaXXXX)
    ( cd $TREE && SPAWNPROBE_OUT=$o NODE_OPTIONS="--import $HERE/spawnprobe.mjs" TMPDIR=$T \
        ORCA_CCLOOP_BIN=/Users/biran/code/skills/orca/ccloop/dist/cli.js \
        /usr/bin/time -p npx vitest run $f > $o.vitest.log 2> $o.time.log )
    rc=$?
    echo "$f exit=$rc $(grep -E '^ +Tests ' $o.vitest.log)" >> $OUT/$side/run.log
    u=$(awk '/^user/{print $2}' $o.time.log); s=$(awk '/^sys/{print $2}' $o.time.log); r=$(awk '/^real/{print $2}' $o.time.log)
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' $f $side $rc $u $s $r >> $OUT/times.tsv
  done
done < $LIST
echo "DONE load $(uptime | sed 's/.*averages: //')" >> $OUT/times.tsv

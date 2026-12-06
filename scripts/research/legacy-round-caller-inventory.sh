#!/bin/sh
# Executable caller inventory for the legacy round cluster (#644 #660).
# Run from the repository root; output is the evidence log.
cd "$(dirname "$0")/../.." || exit 2
echo '# Legacy round caller inventory'
echo
echo 'Observed at commit:'
/usr/bin/git log -1 --format='%H %s'
echo
echo '## grep -rn "runPreparedRound|RunOptions|RoundExecution|makeControlledExecution" src tests scripts skills package.json'
grep -rn "runPreparedRound\|RunOptions\|RoundExecution\|makeControlledExecution" src tests scripts skills package.json
echo
echo '## grep -rn "scheduler/run" src tests scripts'
grep -rn "scheduler/run" src tests scripts
echo
echo '## grep -rn "new ControlService" src'
grep -rn "new ControlService" src
echo
echo '## package entry'
node -e "const p=require('./package.json');console.log(JSON.stringify({bin:p.bin,exports:p.exports??null}))"
echo
echo '## registry/MCP/CLI sweep (zero hits expected)'
grep -rn "runPreparedRound\|scheduler/run" src/commands src/entry
echo "grep_rc=$?"
echo
echo '## dynamic import sweep'
grep -rn "import(.*scheduler/run" src tests

#!/bin/bash
# brk.sh file old new tests...   (REBUILD=1 to rebuild dist)
cd <scratch>/r10-tools
f=$1; o=$2; n=$3; shift 3
python3 - "$f" "$o" "$n" <<'P' || exit 1
import sys
f,o,n=sys.argv[1:4];s=open(f).read()
if s.count(o)!=1: print('MATCHES',s.count(o),f,o); sys.exit(1)
open(f,'w').write(s.replace(o,n))
P
echo "### $f: $o  =>  $n"
[ -n "$REBUILD" ] && ./node_modules/.bin/tsc -p tsconfig.build.json
nice -n 15 ./node_modules/.bin/vitest run --maxWorkers=1 --minWorkers=1 "$@" 2>&1 | grep -E "^ *(×|FAIL|Tests|Test Files)|Error:" | sort -u | cut -c1-230 | head -${H:-12}
git checkout -- "$f"; git diff --stat

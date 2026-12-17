#!/bin/zsh
# usage: ci.sh name file 'python-replace-old' 'new' tests...
cd <scratch>/r10-core
name=$1; f=$2; old=$3; new=$4; shift 4
python3 - "$f" "$old" "$new" <<'P' || exit 1
import sys
f,o,n=sys.argv[1:]; s=open(f).read(); assert s.count(o)>=1,(f,o,s.count(o)); open(f,'w').write(s.replace(o,n,1))
P
echo "=== $name"; nice -n 15 npx vitest run --no-color --maxWorkers=1 "$@" 2>&1 | grep -E "FAIL|Tests |Error:|no test" | sort -u | cut -c1-200 | head -${MAXL:-7}
git checkout -- $f; git diff --stat

# merge-train.sh <pr:branch>...  merges each once its four checks pass, it is CLEAN and its head is the local branch's
cd ~/dev/openflow3d || exit 1
for x in "$@"; do n=${x%%:*}; b=${x#*:}; H=$(git rev-parse $b)
  until [ "$(gh pr checks $n 2>/dev/null | awk -F'\t' '$2!="pending"' | grep -c .)" -ge 4 ]; do sleep 45; done
  [ "$(gh pr checks $n | awk -F'\t' '$2=="pass"' | grep -c .)" -ge 4 ] || { echo "$n: a check failed"; gh pr checks $n; exit 1; }
  for i in 1 2 3 4 5 6; do s=$(gh pr view $n --json mergeStateStatus,headRefOid -q '.mergeStateStatus+" "+.headRefOid'); [ "$s" = "CLEAN $H" ] && break; sleep 10; done
  [ "$s" = "CLEAN $H" ] || { echo "$n: $s, wanted CLEAN $H"; exit 1; }
  gh pr merge $n --merge --match-head-commit $H; gh pr view $n --json number,state,mergedAt -q '"\(.number) \(.state) \(.mergedAt)"'
done

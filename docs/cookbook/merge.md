# Merge

[merge.json](merge.json): two feeds, `feed-a` along x and `feed-b` coming in from
the side, both ending at the start of `main`. Both list `main` as their exit, so
loads take turns through the junction.

```
in-a → feed-a ─┐
               ├─ main → out
in-b → feed-b ─┘
```

- A merge onto the **side** of a line: cut the line at the merge point, so the
  side feed and the upstream half both end where the downstream half starts
  (`openflow3d import` does this for drawings).
- The KPIs count arrivals turned away at each source (`<source>.blocked`): a
  feed that is too slow or a main line that is too full shows there first.
- Raise the rates until `check` warns "arrivals turned away" to find the
  merge's capacity, or use `openflow3d compare` / `capacity_sweep`.

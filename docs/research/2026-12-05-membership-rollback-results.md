# Membership rollback qualification results

#646 / #644 · 2026-12-05 · Orca session `4a06bc56`. Baseline production code: `bc43b5a2`. Built that unchanged source with `npm run build` in the isolated worktree. The drill imports the compiled store opener, canonical group writer and artifact GC planner from that build; the DDL is in the drill only. No live state or services are used. No artifact GC is applied.

```sh
node docs/research/2026-12-05-membership-rollback-drill.mjs dist --require-present-parity
node docs/research/2026-12-05-membership-rollback-drill.mjs dist
```

| Observation | Darwin, Node 22.23.4 / SQLite 3.53.4 | Darwin, Node 24.22.3 / SQLite 3.54.1 |
|---|---|---|
| No derived schema | `acceptance-g-retired` planned | Same |
| Derived table and trigger installed; old compiled store reopens and writer commits | Dirty row `g-retired`; planner holds artifact on the plain text key | Same |
| Fact key stores the same bytes in a BLOB | Same `held-by:drill_group_membership` | Same |
| Experimental triggers and tables dropped atomically under service lock, same DB reopened | Artifact planned; post-install group bytes retained; schema 27; integrity OK | Same |

On Node 24 the `--require-present-parity` arm exited 1 on the named assertion (`plain key changes old GC disposition`), after observing the positive baseline. The normal drill exited 0 on both runtimes. Logs: `/tmp/orca-644-blueprint.H0uruJ/rollback-red-final.uRSfkb`, `rollback-final.OUeqSj` (22) and `rollback-final.gfwmmO` (24), same directory. After independent review, the drill reads back the SQLite storage class and exact BLOB key bytes, compares complete planned entries, and checks artifact bytes after reopening. Three local-clone controls (bind TEXT instead of BLOB, remove synthetic artifact data, leave a derived table) exited 1 at the corresponding assertions. The probe clears the dirty row before the fact-encoding arms so the held result is attributable to the fact itself; that is **not** the future rebuild algorithm. The old GC scans unknown text and BLOB fields and discovers the bounded group-ID component of the artifact ID. A schema-compatible opener by itself is therefore not a safe GC rollback.

## Consequence

Do not leave raw-key side tables installed for an old GC unless parity is proved for a different representation. Prefer a small administrative opt-out under the service lock that drops only derived objects, then hands control to the old build without replacing its database. Qualify this on the actual supported rollback package. This drill does not test full installed command lifecycle transitions, dirty backfill, cursor epochs, indexed read work, history counts, or Linux. No product index, Web default or release behavior changed.

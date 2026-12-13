# Work health narrow-read qualification

2026-12-13 · Orca #646 / #667 / #668 · session `8aba463c` · based on `docs(readme): show an isolated first panel run`.

## Objective

Keep the normal `orca status` path proportional to current work where the read contract permits. Recoverability, validity diagnostics and the meanings of existing CLI JSON fields take precedence over the measured saving. The deployed S14 pin and the V1 list, summary, recovery and detail responses are compatibility inputs for this slice.

## Approaches

- Count membership and evaluate only open groups. This has the right cost shape but the wrong V1 authority. Verified membership classifies marks and Flow children, not whether the summary and all its dependencies can be read. An unreadable terminal group contributes neither to `totalGroups` nor to the set used to discount blockers.
- Persist full group summaries. This would add a second copy of large transient views and require invalidation for cross-group dependencies, up-to-date defaults and the clock. It is a poor fit without a bounded, measured missing fact.
- Establish the boundary by pairing the current work-health route with a candidate that omits only work proven irrelevant. This is the chosen first slice. Keep one derivation of shared facts and one count/fold implementation. Finish as a qualification with executable witnesses if a useful compatible reduction cannot be proved. A differently defined count or explicit diagnostic cardinality would need a separately versioned contract.

## Compatibility witness

Run one real SQLite-backed panel fixture using the production read routes. Take observations after each synchronous mutation with no writer between the paired observations. Test live and verified-membership modes where the fixture can positively prove which arm served the request. Use the normal compact response and the legacy fallback inputs as separate read entry points. Assert literal expectations in addition to parity; a common regression in both readers cannot be evidence of equality.

The mandatory matrix includes an eligible open group, a healthy terminal archive with an attributed blocker, and an archive whose canonical plan is removed after recording a successful baseline. Add an independently broken dependency that leaves archive membership and plan present but fails summary validation (for example a damaged canonical proposal or an invalid delivery block). Distinguish a group unreadable in summary, a group whose stricter overview source would refuse but whose summary can be returned, and a full route refusal. See `summarizeGroups` and the existing status fallback tests for the exception boundary. Assert total/open counts, blocker visibility and the exact diagnostic category/reason. Cover recovery refusal and the existing fallback of only the blocker count to zero. Keep the previous summary and recovery components independent, including the summary-first order on a fatal summary refusal.

For a candidate construction, share `withNeedsYouFromOverview` / existing confirm semantics and the current health fold. A useful candidate avoids card/detail augmentation on proven terminal cases, and never filters a recovery blocker from membership alone. Before switching any route, account for budget proposal, requirement, dependent work/run records, archive validation and final schema errors, including defects outside the selected fields. A whole-summary schema refusal must continue to refuse; it must not become a missing group or success. Fall back for an explicitly unqualified shape only if the reason the shape is unqualified is detectable without skipping required validation. A request-local shared read does not certify later snapshots. A production fallback cannot run both evaluators on every request.

## Evidence and exit conditions

1. Paired routes preserve the complete V1 health body and status fallback result, including severity, exact totals and recovery blockers. Tests use boundaries at real handler entry points, then target each candidate shortcut with an independent baseline failure or mutation witness.
2. For any proposed switch, use the preserved private-socket workload (zero, 200 and 2,000 historical groups, plus a current-work arm) to report statement/row counts and end-to-end samples for both arms. Retain timings and counts separately. A smaller response alone does not qualify.
3. A baseline counterexample remains actionable evidence even if there is no switch. Record precisely which validation prevented substituting a smaller input. Do not persist a new validity projection under this design. If one is needed, require a separate review of its dependency inventory, complete writer coverage, transactional invalidation, restore, rebuild and fallback.
4. S14 pinned `npm test` on the affected candidate and actual merged tree after any product change. Scope review-only changes and document checks separately. No live panel or provider is needed.

## Independent review disposition

The review found that an archive with both its membership and canonical plan intact can still fail a secondary authority check. A noncanonical proposal demonstrates group-local failure. A malformed pending decision read by `cardFacts` can refuse the whole request. A divergent overview source can omit `needsYou` while leaving `groupProblem` available to the existing health fold. Add the matching cases through the socket. Use literal verdicts for every case, including the reason and per-group blocker behavior. The mode fixture must make index use observable. The compact fatal path must not start the recovery read.

Do not switch to a narrow evaluator in this slice. The only product optimization in scope is to remove the discarded second group enumeration on full and forced reads. A reset returned by the journal still enumerates the current universe. A covered delta still uses only the changed IDs with its existing Flow filter. Use the existing builders to pin each path and measure the saved enumeration independently of any timing claim. A `runs(group_id)` index and wider conditions consolidation need separate read and write attribution.

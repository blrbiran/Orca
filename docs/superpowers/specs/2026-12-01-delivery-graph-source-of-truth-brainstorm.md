# The delivery graph needs a second source of truth (#548, absorbs #501's edge half and #516a) — brainstorm

Status: brainstorm for the human, not a spec. Session `94b2f66d` (Claude Opus 5.5), 2026-12-01. Nothing here is
implemented.

## The problem in one paragraph

The split's `deliveryGraph` (v9) is the model's own claim about the requirement's order, and code only checks that the
claim agrees with the same draft's tasks (`deliveryGraphProblems`, `requirementSplit.ts`). A model that leaves an edge
out of **both** its unit graph and its task graph is self-consistent and passes; the tester measured a second split of
the same requirement compressing six layers into four (#548), an "AFTER both" edge dropped (#501), and "in parallel"
squeezed out of the criteria at clarify time (#516a). A full group then runs (≈20M tokens in #548) before review finds
it. Code cannot read prose (v9 spec §3), so another check over the same draft cannot catch this; something the person
saw and agreed to has to exist for the split to be checked against.

(The other half of the cluster — valid graphs handed back repeatedly — was a code bug and is fixed this session:
`delivery-graph-edge` reads the closure and the hand-back carries the earlier graph, #551/#515.)

## Options

**A. Freeze a structured delivery graph at consensus (recommended).** The clarify call that reaches consensus also
outputs `deliveryGraph` (units, order, independent groups) next to the criteria; the requirement document renders it as
a short "Delivery order" section the person reads before accepting; the split must match it — same unit set, same
transitive order, independent units unordered — checked by code (a new hand-back reason naming the missing or extra
edge). Cost: clarify output grows by a small object; a new clarify instruction version; requirements with no stated
order produce an empty graph and nothing changes for them.

**B. The person confirms the split's graph at `requirement accept`.** `requirement show` already prints the draft;
add a rendered layer view and make accept refuse until the person acknowledges it (`--graph-checked`). Cheap, but it
moves the check to the moment the person is least likely to read carefully, and the tester's case shows the person
does not reconstruct six layers from a list.

**C. Ask the model twice and compare.** Two independent splits, refuse on graph disagreement. Doubles split cost; two
runs of one model share its blind spots.

**D. Keep today's behaviour and lean on review.** Review already catches it, after the spend.

## What I would ask the human

1. Is A acceptable — the clarify output gains a graph the person sees in the requirement document — or should the
   graph stay a split-time artefact (B)?
2. For a requirement that states no order at all, should A produce "no stated order" (split is free) — recommended — or
   ask a clarifying question?
3. Should a mismatch be a hand-back to the model (automatic redraft, recommended) or a refusal shown to the person?

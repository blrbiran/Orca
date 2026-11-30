import { z } from "zod";
import { idSchema, safeInteger } from "./schema.js";

const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const tipEvidence = z.union([
  z.object({ state: z.literal("not-recorded") }).strict(),
  z.object({ state: z.literal("not-run"), tip: z.null(), at: safeInteger, why: z.enum(["dir", "multi-repo", "work-branch-missing"]) }).strict(),
  z.object({ state: z.enum(["evidence-unknown", "suite-not-set", "suite-not-run"]), tip: sha, at: safeInteger }).strict(),
  z.object({ state: z.literal("unverified"), tip: sha, at: safeInteger, command: z.string().min(1) }).strict(),
]);
const deliveredEvidence = z.union([
  z.object({ state: z.literal("no-target") }).strict(),
  z.object({ state: z.literal("record-not-current"), tip: sha, commit: sha }).strict(),
  z.object({ state: z.enum(["not-needed", "evidence-unknown", "suite-not-run", "unverified"]), tip: sha, commit: sha, at: safeInteger }).strict(),
  z.object({ state: z.literal("same-tree"), tip: sha, commit: sha, at: safeInteger, source: tipEvidence }).strict(),
]);
export const suiteCountEvidenceViewSchema = z.object({
  schema: z.literal("orca-suite-count-evidence-v1"), epoch: z.string().min(1), groupId: idSchema,
  projectionSeq: safeInteger.positive(), tip: tipEvidence, delivered: deliveredEvidence,
}).strict();
export type SuiteCountEvidenceView = z.infer<typeof suiteCountEvidenceViewSchema>;

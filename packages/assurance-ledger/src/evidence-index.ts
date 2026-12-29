/**
 * `@tsyche/assurance-ledger/evidence`: check a covers run against a ledger
 * with project profiles.
 */
export {
  checkEvidence,
  renderEvidence,
  evidenceSubjects,
  invalidCoverReason,
  resolveCover,
  type CoverTarget,
  type CoverResolution,
  profileProblems,
  caseLabel,
  type EvidenceProfile,
  type EvidenceSubject,
  type EvidenceOptions,
  type EvidenceResult,
  type EvidenceFinding,
  type EvidenceFindingKind,
  type EvidenceProblem,
  type ProfileFinding,
  type SubjectReport,
  type SubjectStatus,
  type NotChecked,
} from './evidence';
export {
  readCoversRun,
  loadCoversRun,
  loadCoversRuns,
  mergeCoversRuns,
  normalizeCoversRun,
  compareCases,
  CoversRunError,
  type CoversRun,
  type CoversCase,
  type CaseRef,
  type CaseOutcome,
} from './covers-run';
export {
  validateCoversRun,
  validateEvidenceResult,
  COVERS_RUN_SCHEMA_PATH,
  EVIDENCE_RESULT_SCHEMA_PATH,
} from './schemas-extra';

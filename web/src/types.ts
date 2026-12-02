// The facts JSON type comes straight from the server (type-only), so the two can't drift.
// server/src/snapshot/types.ts has no imports, so it type-checks under the web tsconfig too.
export type {
  Activity,
  AgeCaveat,
  Average,
  Flag,
  Illness,
  IllnessActivity,
  MeasureFacts,
  ProvidersSection,
  RespiratorySection,
  SnapshotFacts,
  SnapshotSummary,
  SourceRef,
} from '../../server/src/snapshot/types';

/** Error bodies from GET /api/snapshot/:zip (400 / 404). */
export type SnapshotError =
  | { status: 'invalid'; message: string }
  | { status: 'no_zcta'; zip: string; message: string };

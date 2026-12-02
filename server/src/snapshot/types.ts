import type { Activity, Illness, IllnessActivity } from '../sources/respiratory.js';
import type { AgeCaveat, Flag } from './flags.js';

/**
 * The facts JSON returned by GET /api/snapshot/:zip and fed to the Phase 5 summarizer.
 * Every number is rounded to 1 decimal (percentages) or is a count. No raw API payloads.
 */
export interface SnapshotFacts {
  schemaVersion: 1;
  zip: string;
  /** The ZCTA the ZIP resolves to (same 5 digits; ZIPs without a ZCTA return 404). */
  zcta: string;
  place: PlaceFacts;
  population: { total: number | null; adults: number | null };
  dataYears: DataYears;
  measuresStatus: 'ok' | 'unavailable';
  /** Present when measuresStatus is 'unavailable' or some measures are missing. */
  measuresNote: string | null;
  measures: MeasureFacts[];
  ageCaveat: AgeCaveat;
  flagRule: { thresholdPercentagePoints: number; description: string };
  providers: ProvidersSection;
  respiratory: RespiratorySection;
  caveats: string[];
  sources: SourceRef[];
  generatedAt: string;
}

export interface PlaceFacts {
  state: string;
  stateFips: string;
  county: string;
  countyFips: string;
  /** True if the ZCTA has land in more than one state; it is assigned to the state with the most land. */
  multiState: boolean;
  /** Share of the ZCTA's land in the assigned state (1 = all), rounded to 2 decimals. */
  landShareInState: number;
  note: string | null;
}

export interface DataYears {
  /** Survey years of this ZIP's PLACES values, e.g. [2023] or [2021, 2022]. */
  zipYears: number[];
  /** PLACES releases this ZIP's values come from, e.g. ['2025'] or ['2024']. */
  zipReleases: string[];
  mixedReleases: boolean;
  note: string | null;
}

export interface Average {
  value: number;
  /** "2023", or "2022–2023" when older-release values are mixed in. */
  years: string;
  zctaCount: number;
}

export interface MeasureFacts {
  id: string;
  label: string;
  group: string;
  higherMeans: 'worse' | 'better';
  unit: '%';
  zip: { value: number; ciLow: number | null; ciHigh: number | null; year: number | null; release: string } | null;
  /** null when no state average exists or it is hidden by the small-state rule (see stateNote). */
  state: Average | null;
  stateNote: string | null;
  us: Average | null;
  /** Which average the flag compares with: the state, or the US when the state average is hidden. */
  comparedTo: 'state' | 'us' | null;
  /** ZIP value minus the compared average (1 decimal); null when either is missing. */
  difference: number | null;
  flag: Flag | null;
}

export type ProvidersSection =
  | {
      status: 'ok';
      fetchedAt: string;
      /** Registered providers with a practice (LOCATION) address in this ZIP, by group. */
      groups: { id: string; label: string; total: number; individuals: number; organizations: number; capped: boolean }[];
      totalInGroups: number;
      note: string;
    }
  | { status: 'unavailable'; error: string };

export type RespiratorySection =
  | {
      status: 'ok';
      weekEnd: string;
      fetchedAt: string;
      county: string;
      /** CDC Health Service Area for the county row, when any illness uses county data. */
      hsa: string | null;
      illnesses: Record<Illness, IllnessActivity>;
      us: Record<Illness, Activity> | null;
      note: string;
    }
  | { status: 'unavailable'; error: string };

export interface SourceRef {
  name: string;
  url: string;
  /** e.g. "2023 data (2025 release)" or "week ending 2026-11-21" or "fetched 2026-12-01". */
  period: string;
}

export type SnapshotResult =
  | { status: 'ok'; facts: SnapshotFacts }
  | { status: 'invalid'; message: string }
  | { status: 'no_zcta'; zip: string; message: string };

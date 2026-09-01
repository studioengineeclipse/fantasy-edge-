export type SlotEvidenceState =
  | 'UNKNOWN'
  | 'MAPPING_OBSERVED'
  | 'PROVISIONAL'
  | 'CORROBORATED'
  | 'CONFLICTED';

export type SlotEvidenceDescription = {
  label: string;
  severity: 'VERIFIED' | 'CAUTION' | 'DANGER';
  clockClaimsAllowed: boolean;
};

export function resolveDraftAnalysisPolicy(input?: {
  modelEnabled?: boolean;
  models?: readonly string[];
  egressPolicyVersion?: number;
} | null): {
  modelEnabled: boolean;
  models: string[];
  egressPolicyVersion: number;
};

export function describeDraftDiscovery(input?: {
  isError?: boolean;
  isLoading?: boolean;
  hasData?: boolean;
  errorMessage?: string | null;
  selectionStatus?: string | null;
}): { status: 'DEGRADED' | 'RECOVERING' | 'IN_DOUBT'; message: string } | null;

export function describeDraftProgress(input?: {
  draftCompleted?: boolean;
  status?: string | null;
  phase?: string | null;
  currentRound?: number | null;
  currentPickNo?: number | null;
}): { complete: boolean; label: string; clockLabel: string | null };

export function describeSlotEvidence(input?: {
  userDraftSlot?: number | string | null;
  slotEvidenceState?: SlotEvidenceState | string | null;
}): SlotEvidenceDescription;

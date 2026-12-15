/** Shared type-only contract. Never include account IDs, tickets or room credentials. */
export type LabStage = 'collect' | 'trial' | 'repair' | 'closed';
export type LabBadge = { round: number; stage: LabStage };
export type Mission = { number: number; station: string; goal: string; expected: string };
export type Receipt = {
  id: number;
  testerLeft?: boolean;
  trial?: { verdict: 'done' | 'stuck'; observation: string };
  change?: string;
  retest?: { verdict: 'done' | 'stuck'; observation: string };
};
export type Coverage = {
  number: number;
  withdrawn: boolean;
  assigned: number;
  received: number;
  blocked: number;
  changed: number;
  repeated: number;
  resolved: number;
  stranded: number;
};
export type LabView = LabBadge & {
  brief: string;
  target: number;
  // The facilitator never receives drafts, station names, or peer comments.
  report?: { rows: Coverage[]; online: number; helpers: number; replacements: number };
  own?: Mission;
  inbox?: Receipt[];
  work?: Array<Receipt & { mission: Mission }>;
  helper?: boolean;
};

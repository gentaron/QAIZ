export interface Observation {
  id: string;
  source_id: string;
  source_record_id: string;
  domain: string;
  kind: string;
  title: string;
  original_url: string;
  evidence_status: string;
  topics: string[];
  url_keys: string[];
  first_seen_at: string;
  event_at: string | null;
}

export interface Question {
  id: string;
  rank: number;
  role: "lead" | "alternative";
  text: string;
  lens: string;
  lens_label: string;
  frame_id: string;
  mode: string;
  coverage: string;
  premise: string[];
  assumption: string;
  evidence: {
    observation_id: string;
    source_id: string;
    domain: string;
    title: string;
    original_url: string;
    evidence_status: string;
    first_seen_at: string;
    concepts: string[];
  }[];
  what_changed: string;
  why_it_matters: string;
  counterargument: string;
  unknowns: string[];
  falsification: string;
  next_observation: string;
  generation: { method: string; weights_version: string; llm: false };
  score: { q_milli: number; components_milli: Record<string, number>; floor_milli: number; note: string };
}

export interface QuestionOptions {
  sourcesById: ReadonlyMap<string, { upstreamPool: string; lineage?: string[] }>;
  now: string;
  inactiveDomains?: string[];
}

export const QUESTIONS_SCHEMA: "onequest1on.questions/1";
export const METHOD: string;
export const WEIGHTS: Readonly<Record<string, number>>;
export function generateQuestions(observations: readonly Observation[], options: QuestionOptions): {
  items: Question[];
  stats: Record<string, number>;
  abstained: boolean;
};

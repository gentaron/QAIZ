export const RESOLVED: string[];
export const BLOCKED: string[];
export function summarize(defects: Record<string, unknown>[]): {
  total: number; resolved: number; unresolved: number; productionVerified: number; blocked: number;
  byStatus: Record<string, number>; bySeverity: Record<string, number>;
};
export function render(doc: Record<string, unknown>): string;

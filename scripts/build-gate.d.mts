/** scripts/build-gate.mjs の型宣言 (テストから型付きで読むため) */
export type Runner = (cmd: string, args: string[]) => string;
export function decideMode(wranglerCommand: string | null | undefined): "dev" | "release";
export function resolveCommit(run: Runner, env: Record<string, string | undefined>): { commit: string | null; source: string | null };
export function isDirty(run: Runner): boolean | null;
export function renderBuildInfo(info: Record<string, unknown>): string;
export function upstreamVerified(env: Record<string, string | undefined>, commit: string | null): boolean;

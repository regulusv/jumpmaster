import type { Usage } from "@jumpmaster/protocol";

export interface Pricing {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
}

/** Cost in USD. Cache writes are billed as input (conservative). Unknown pricing costs 0. */
export function costOf(u: Usage, p: Pricing | undefined): number {
  if (!p) return 0;
  const cacheRead = u.cacheReadTokens ?? 0;
  const freshInput = u.inputTokens;
  return (
    (freshInput * p.inputPerMTok) / 1e6 +
    (cacheRead * (p.cacheReadPerMTok ?? p.inputPerMTok)) / 1e6 +
    ((u.cacheWriteTokens ?? 0) * p.inputPerMTok) / 1e6 +
    (u.outputTokens * p.outputPerMTok) / 1e6
  );
}

export const LAMPORTS_PER_SOL = 1_000_000_000n;

export type GuardianPolicy = {
  maxPerTx: bigint;
  dailyLimit: bigint;
  allowlistOnly: boolean;
  frozen: boolean;
};

export const DEFAULT_POLICY: GuardianPolicy = {
  maxPerTx: 10_000_000n,
  dailyLimit: 50_000_000n,
  allowlistOnly: true,
  frozen: false,
};

/** Above this, amounts stop being meaningful for a demo vault. */
const MAX_SOL = 1_000_000;

/**
 * Throws instead of silently producing 0n or a RangeError. `Number("")` is 0,
 * `Number("abc")` is NaN, and any Infinity reaching BigInt() throws.
 */
export function solToLamports(sol: number): bigint {
  if (!Number.isFinite(sol) || sol < 0 || sol > MAX_SOL) {
    throw new Error(`Invalid SOL amount: ${sol}`);
  }
  return BigInt(Math.round(sol * Number(LAMPORTS_PER_SOL)));
}

export function lamportsToSol(amount: bigint): number {
  return Number(amount) / Number(LAMPORTS_PER_SOL);
}

export function formatSol(amount: bigint, maxDecimals = 4): string {
  const sol = lamportsToSol(amount);
  if (sol === 0) return "0";
  return sol
    .toFixed(maxDecimals)
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}

export type PolicyDraft = {
  maxPerTxSol: number;
  dailyLimitSol: number;
  allowlistOnly: boolean;
  frozen: boolean;
  explanation: string;
  source: "model" | "parser";
};

export function draftToPolicy(draft: PolicyDraft): GuardianPolicy {
  return {
    maxPerTx: solToLamports(draft.maxPerTxSol),
    dailyLimit: solToLamports(draft.dailyLimitSol),
    allowlistOnly: draft.allowlistOnly,
    frozen: draft.frozen,
  };
}

export function policyToDraft(
  policy: GuardianPolicy
): Omit<PolicyDraft, "explanation" | "source"> {
  return {
    maxPerTxSol: lamportsToSol(policy.maxPerTx),
    dailyLimitSol: lamportsToSol(policy.dailyLimit),
    allowlistOnly: policy.allowlistOnly,
    frozen: policy.frozen,
  };
}

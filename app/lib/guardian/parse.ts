import type { PolicyDraft } from "./policy";

/** Mirrors the ceiling the compile route applies to model replies. */
const MAX_SOL = 1_000_000;

/**
 * Deterministic fallback used when no model is available. It only understands
 * the shapes the demo needs — a rule it cannot read must be refused, never
 * guessed, because a wrong policy is worse than no policy.
 *
 * Input may be English or Indonesian; the output is always English.
 */
export function parsePolicyText(
  text: string,
  base?: Partial<PolicyDraft>
): PolicyDraft | null {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  const amount = String.raw`(\d+(?:[.,]\d+)?)`;
  const sol = String.raw`\s*sol`;

  // Per-transaction limit: a "max"-ish word near an amount, or an amount
  // described as happening once / per transfer.
  const perTxPatterns = [
    new RegExp(
      `(?:maks(?:imal)?|max(?:imum)?|paling banyak|batas|tidak lebih dari|jangan (?:kirim )?lebih dari|at most|no more than)\\D{0,30}?${amount}${sol}`
    ),
    new RegExp(
      `${amount}${sol}\\D{0,25}?(?:sekali(?: kirim)?|per (?:tx|transaksi|transaction|transfer))`
    ),
  ];

  // Daily limit: an amount tied to a day-ish word, before or after it.
  // A day word immediately followed by an amount is acting as a label for that
  // amount, so the trailing form must ignore it — otherwise "0.02 SOL per tx,
  // daily 0.1 SOL" would read the per-tx amount as the daily limit.
  const dayWord = String.raw`(?:per hari|sehari|harian|per day|daily|a day)`;
  const dayWordAsLabel = String.raw`${dayWord}(?!\D{0,12}?\d)`;
  const dailyPatterns = [
    new RegExp(
      `(?:per hari|sehari|harian|batas harian|limit harian|per day|daily|a day)\\D{0,25}?${amount}${sol}`
    ),
    new RegExp(`${amount}${sol}\\D{0,25}?${dayWordAsLabel}`),
  ];

  const firstMatch = (patterns: RegExp[]) => {
    for (const pattern of patterns) {
      const match = normalized.match(pattern);
      if (!match) continue;
      // A long enough run of digits parses to Infinity, and Infinity reaches
      // BigInt() later as a RangeError. Reject the text instead of guessing.
      const value = Number(match[1].replace(",", "."));
      if (!Number.isFinite(value) || value > MAX_SOL || value <= 0) continue;
      return value;
    }
    return undefined;
  };

  const perTx = firstMatch(perTxPatterns);
  const daily = firstMatch(dailyPatterns);

  const allowlistOnly =
    /\bhanya\b|\bonly\b|allowlist|daftar putih|alamat yang (?:sudah )?(?:saya )?izinkan/.test(
      normalized
    )
      ? true
      : undefined;

  const frozen = /bekukan|dibekukan|freeze|frozen|kunci semua|block all/.test(
    normalized
  )
    ? true
    : undefined;

  const hasAnySignal =
    perTx !== undefined ||
    daily !== undefined ||
    allowlistOnly !== undefined ||
    frozen !== undefined;

  if (!hasAnySignal) return null;

  const maxPerTxSol = perTx ?? base?.maxPerTxSol ?? 0.01;
  const dailyLimitSol = Math.max(
    daily ?? base?.dailyLimitSol ?? maxPerTxSol * 5,
    maxPerTxSol
  );
  const allowlist = allowlistOnly ?? base?.allowlistOnly ?? true;
  const isFrozen = frozen ?? base?.frozen ?? false;

  return {
    maxPerTxSol,
    dailyLimitSol,
    allowlistOnly: allowlist,
    frozen: isFrozen,
    explanation:
      `Read without a model: max ${maxPerTxSol} SOL per transaction, ` +
      `${dailyLimitSol} SOL per day` +
      (allowlist ? ", only to approved addresses" : "") +
      (isFrozen ? ", vault frozen" : "") +
      ".",
    source: "parser",
  };
}

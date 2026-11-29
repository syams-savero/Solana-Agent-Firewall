"use client";

const MESSAGES: Record<number, { title: string; detail: string }> = {
  6000: {
    title: "PolicyFrozen",
    detail:
      "The vault policy is frozen. No transfer can leave until the owner unfreezes it.",
  },
  6001: {
    title: "PerTxLimitExceeded",
    detail:
      "The amount is larger than the per-transaction limit written on-chain.",
  },
  6002: {
    title: "DailyLimitExceeded",
    detail:
      "The amount would exceed what is left of today's on-chain spending limit.",
  },
  6003: {
    title: "RecipientNotAllowed",
    detail: "The recipient is not on the vault's on-chain allowlist.",
  },
  6004: {
    title: "Unauthorized",
    detail: "This signer is not the agent registered for the vault.",
  },
  6005: {
    title: "InsufficientFunds",
    detail: "The vault does not hold enough SOL for this transfer.",
  },
  6006: {
    title: "InvalidAmount",
    detail: "The amount must be greater than zero.",
  },
  6007: {
    title: "AllowlistFull",
    detail: "The allowlist holds at most 8 recipients.",
  },
  6008: {
    title: "AlreadyAllowed",
    detail: "That recipient is already on the allowlist.",
  },
};

export type PolicyViolation = {
  code: number;
  title: string;
  detail: string;
};

export function readPolicyViolation(error: unknown): PolicyViolation | null {
  const logs = (error as { context?: { logs?: string[] } })?.context?.logs;
  const haystack = [
    ...(Array.isArray(logs) ? logs : []),
    String((error as { message?: string })?.message ?? ""),
  ].join("\n");

  for (const [code, message] of Object.entries(MESSAGES)) {
    const numeric = Number(code);
    if (
      haystack.includes(`Error Number: ${code}`) ||
      haystack.includes(
        `custom program error: 0x${(0x1770 + (numeric - 6000)).toString(16)}`
      ) ||
      haystack.includes(message.title)
    ) {
      return { code: numeric, ...message };
    }
  }
  return null;
}

export function describeAnyError(error: unknown): string {
  const violation = readPolicyViolation(error);
  if (violation) return `${violation.title} — ${violation.detail}`;

  const msg = String((error as { message?: string })?.message ?? error);
  if (/blockhash/i.test(msg)) return "The blockhash expired. Try again.";
  if (/insufficient/i.test(msg))
    return "Not enough SOL in the wallet to pay for this transaction.";
  if (/User rejected|rejected the request/i.test(msg))
    return "Rejected in the wallet.";
  return msg.split("\n")[0].slice(0, 200);
}

import { NextResponse } from "next/server";
import { isAddress } from "@solana/kit";
import { askModel, hasModelKey, type ModelReply } from "@/app/lib/guardian/model";

// Same headroom as /api/compile: a slow provider must still end in a refusal or
// the deterministic fallback, not a truncated request.
export const maxDuration = 30;

/**
 * Turns a plain-language instruction into a single payment the agent will sign.
 *
 * This route only *proposes*. The vault program is what decides: the agent
 * signs and submits the payment, and the program rejects it if it breaks the
 * policy (per-tx limit, allowlist, frozen, balance). Nothing here can widen
 * those limits, which is why the model can be wrong without being dangerous.
 */
const SYSTEM_PROMPT = `You are the spending agent for a Solana vault. You translate a user instruction into ONE payment in SOL.

Return ONLY a JSON object with exactly one of these shapes:
{"action":"pay","recipient":"<base58 address>","amount_sol":number,"reason":"one short sentence"}
{"action":"refuse","reason":"one short sentence"}

Hard rules:
- Write reason in English.
- The user may write in English or Indonesian; understand both.
- recipient MUST be a base58 Solana address written explicitly in the instruction. Never invent, guess, rename or correct an address. If no address appears, refuse.
- amount_sol is a number in SOL, greater than 0. Never guess an amount that is not stated.
- If the instruction asks for anything other than a payment (freezing the vault, changing the policy, adding addresses, small talk), refuse: those need the owner, not the agent.
- Never add extra keys. Never include prose outside the JSON.`;

function asPositiveNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  if (n > 1_000_000) return null;
  return n;
}

type Decision = {
  action: "pay";
  recipient: string;
  amountSol: number;
  reason: string;
  source: "model" | "parser";
};

/** Base58 addresses are 32-44 characters and contain no 0, O, I or l. */
const ADDRESS_PATTERN = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const AMOUNT_PATTERN = /(\d+(?:[.,]\d+)?)\s*sol/i;

/**
 * Deterministic fallback so the demo works without a model key. It only acts
 * when the instruction carries both an explicit address and an explicit amount;
 * anything else is refused instead of guessed.
 */
function parseCommand(text: string): Decision | null {
  const addresses = [...text.matchAll(ADDRESS_PATTERN)].map((match) => match[0]);
  const address = addresses.find((candidate) => isAddress(candidate));
  const amountMatch = text.match(AMOUNT_PATTERN);
  if (!address || !amountMatch) return null;

  const amountSol = asPositiveNumber(amountMatch[1].replace(",", "."));
  if (amountSol === null) return null;

  return {
    action: "pay",
    recipient: address,
    amountSol,
    reason: "Read locally from the instruction: explicit recipient and amount.",
    source: "parser",
  };
}

function toDecision(reply: ModelReply): Decision | null {
  if (reply.action !== "pay") return null;
  if (typeof reply.recipient !== "string" || !isAddress(reply.recipient)) return null;
  const amountSol = asPositiveNumber(reply.amount_sol);
  if (amountSol === null) return null;

  return {
    action: "pay",
    recipient: reply.recipient,
    amountSol,
    reason:
      typeof reply.reason === "string" && reply.reason.trim()
        ? reply.reason.trim().slice(0, 300)
        : "Requested by the user.",
    source: "model",
  };
}

export async function POST(request: Request) {
  let text = "";
  try {
    const body = (await request.json()) as { text?: unknown };
    text = typeof body.text === "string" ? body.text.slice(0, 500) : "";
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  if (!text.trim()) {
    return NextResponse.json({ error: "Tell the agent what to do" }, { status: 400 });
  }

  const fallback = parseCommand(text);

  if (!hasModelKey()) {
    if (fallback) {
      return NextResponse.json({ decision: fallback, degraded: true, reason: "no model key configured" });
    }
    return NextResponse.json(
      { error: "No model key configured and this instruction could not be read locally." },
      { status: 503 },
    );
  }

  const attempt = await askModel(SYSTEM_PROMPT, text);

  if ("reply" in attempt) {
    if (attempt.reply.action === "refuse") {
      const reason =
        typeof attempt.reply.reason === "string" && attempt.reply.reason.trim()
          ? attempt.reply.reason.trim().slice(0, 300)
          : "The agent will not do that.";
      return NextResponse.json({ decision: { action: "refuse", reason } });
    }

    const decision = toDecision(attempt.reply);
    if (decision) return NextResponse.json({ decision, model: attempt.model });

    // The model answered with something unusable (invented address, bad
    // amount). Refusing is the safe reading: never retry with guesses.
    return NextResponse.json(
      { error: "The model did not return a usable payment. Include an explicit address and amount." },
      { status: 422 },
    );
  }

  if (fallback) {
    return NextResponse.json({
      decision: fallback,
      degraded: true,
      reason: attempt.attempts.slice(0, 3).join(" | "),
    });
  }

  return NextResponse.json(
    {
      error: "Every model attempt failed and this instruction could not be read locally.",
      attempts: attempt.attempts.slice(0, 4),
    },
    { status: 503 },
  );
}

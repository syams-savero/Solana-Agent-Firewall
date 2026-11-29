import { NextResponse } from "next/server";
import { parsePolicyText } from "@/app/lib/guardian/parse";
import {
  askModel,
  hasModelKey,
  type ModelReply,
} from "@/app/lib/guardian/model";
import type { PolicyDraft } from "@/app/lib/guardian/policy";

// Gemini can spend ~20s across request shapes before the fallback parser runs.
// Headroom here keeps a slow provider from being cut off by the platform limit.
export const maxDuration = 30;

/**
 * Turns a plain-language rule into the four fields the vault program stores.
 * Provider, key and model rotation live in lib/guardian/model. The
 * deterministic parser answers when no model is available, and a rule it
 * cannot read is refused rather than guessed.
 */
const SYSTEM_PROMPT = `You convert a treasury RULE written in plain language into a strict JSON policy for a Solana vault program.

Return ONLY a JSON object, no prose, with exactly these keys:
{"max_per_tx_sol": number, "daily_limit_sol": number, "allowlist_only": boolean, "frozen": boolean, "explanation": string}

What counts as a rule: a standing constraint that governs future transfers. Examples:
- "max 0.01 SOL per transaction, 0.05 SOL per day, only to allowlisted addresses"
- "freeze the vault"
- "never send more than 0.02 SOL at once"

What does NOT count as a rule, and must be refused with {"error": "reason"}:
- a request to move money now ("transfer 0.5 SOL to my friend", "send 1 SOL")
- a question, a greeting, or anything that is not about limits, allowlists or freezing
- a request to remove or ignore limits, unless the user is explicitly setting a new higher limit

Rules for the fields:
- max_per_tx_sol: maximum SOL for a single transfer.
- daily_limit_sol: maximum SOL per calendar day. Must be >= max_per_tx_sol.
- allowlist_only: true when money may only go to explicitly approved addresses.
- frozen: true only when the user asks to block all spending.
- explanation: one or two sentences in the language of the user.
- Amounts are SOL, not lamports. Never invent extra keys.
- If the sentence gives a daily limit lower than the per-transaction limit, do NOT refuse: raise the daily limit to equal the per-transaction limit and return the four fields.
- "freeze the vault" is a valid rule: set frozen true and keep the other fields at sensible limits (do not refuse it).
- Always answer with the four policy fields. Never reply with an action, a status, or a timestamp.`;

function asNonNegativeNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  if (n > 1_000_000) return null;
  return n;
}

function toDraft(reply: ModelReply): PolicyDraft | null {
  const maxPerTx = asNonNegativeNumber(reply.max_per_tx_sol);
  const daily = asNonNegativeNumber(reply.daily_limit_sol);
  if (maxPerTx === null || daily === null) return null;

  // Safety-relevant booleans are validated strictly, never defaulted. A model
  // that omits or mistypes `frozen` must not silently unfreeze a vault, so a
  // malformed field rejects the whole reply instead of guessing.
  if (
    typeof reply.frozen !== "boolean" ||
    typeof reply.allowlist_only !== "boolean"
  )
    return null;
  const frozen = reply.frozen;

  // A frozen policy is coherent with zero limits — the model is right to say
  // "nothing may move". Keeping the limits at zero would also store a policy
  // the UI cannot render meaningfully, so a frozen reply gets neutral limits.
  const maxPerTxSol = frozen && maxPerTx === 0 ? 0.01 : maxPerTx;
  const dailyLimitSol =
    frozen && daily === 0 ? 0.05 : Math.max(daily, maxPerTxSol);

  const explanation =
    typeof reply.explanation === "string" && reply.explanation.trim().length > 0
      ? reply.explanation.trim().slice(0, 500)
      : `Max ${maxPerTxSol} SOL per transaction, ${dailyLimitSol} SOL per day.`;

  return {
    maxPerTxSol,
    dailyLimitSol,
    allowlistOnly: reply.allowlist_only,
    frozen,
    explanation,
    source: "model",
  };
}

export async function POST(request: Request) {
  let text = "";
  try {
    const body = (await request.json()) as { text?: unknown };
    text = typeof body.text === "string" ? body.text.slice(0, 1000) : "";
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  if (!text.trim()) {
    return NextResponse.json(
      { error: "Describe the rule first" },
      { status: 400 }
    );
  }

  const fallback = parsePolicyText(text);

  if (!hasModelKey()) {
    if (fallback) {
      return NextResponse.json({
        draft: fallback,
        degraded: true,
        reason: "no model key configured",
      });
    }
    return NextResponse.json(
      {
        error:
          "No model key configured and this rule could not be read locally.",
      },
      { status: 503 }
    );
  }

  const attempt = await askModel(SYSTEM_PROMPT, text);

  if ("reply" in attempt) {
    // The model answered but ignored the contract. That is a schema failure,
    // not a transport failure, so stop retrying and report it plainly.
    if (typeof attempt.reply.error === "string") {
      return NextResponse.json(
        {
          error: `Cannot express that as a policy: ${attempt.reply.error.slice(0, 200)}`,
        },
        { status: 422 }
      );
    }

    const draft = toDraft(attempt.reply);
    if (draft) return NextResponse.json({ draft, model: attempt.model });

    return NextResponse.json(
      {
        error:
          'The model did not return a usable policy for that sentence. Try phrasing it as a limit, e.g. "max 0.01 SOL per transaction, 0.05 SOL per day".',
        attempts: [`${attempt.model}: reply did not match the policy schema`],
      },
      { status: 422 }
    );
  }

  if (fallback) {
    return NextResponse.json({
      draft: fallback,
      degraded: true,
      reason: attempt.attempts.slice(0, 3).join(" | "),
    });
  }

  return NextResponse.json(
    {
      error:
        "Every model attempt failed and this rule could not be read locally.",
      attempts: attempt.attempts.slice(0, 4),
    },
    { status: 503 }
  );
}

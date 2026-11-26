import { NextResponse } from "next/server";
import { parsePolicyText } from "@/app/lib/guardian/parse";
import type { PolicyDraft } from "@/app/lib/guardian/policy";

/**
 * Any OpenAI-compatible chat endpoint works here, so the demo is not tied to
 * one vendor. Defaults point at Command Code's Provider API.
 *
 *   GUARDIAN_API_URL   full /chat/completions URL
 *   GUARDIAN_API_KEY   bearer token
 *   GUARDIAN_MODEL     model id
 */
const API_URL =
  process.env.GUARDIAN_API_URL ??
  "https://api.commandcode.ai/provider/v1/chat/completions";
const API_KEY = process.env.GUARDIAN_API_KEY ?? process.env.COMMAND_CODE_API_KEY;
const MODEL = process.env.GUARDIAN_MODEL ?? "recursive/flint-v1.0:free";

const SYSTEM_PROMPT = `You convert a treasury rule written in plain language into a strict JSON policy for a Solana vault program.

Return ONLY a JSON object, no prose, with these exact keys:
{"max_per_tx_sol": number, "daily_limit_sol": number, "allowlist_only": boolean, "frozen": boolean, "explanation": string}

Rules:
- max_per_tx_sol: maximum SOL for a single transfer.
- daily_limit_sol: maximum SOL per calendar day. Must be >= max_per_tx_sol.
- allowlist_only: true when money may only go to explicitly approved addresses.
- frozen: true only when the user asks to block all spending.
- explanation: one or two sentences in the language of the user.
- If the request cannot be expressed with these four fields, return {"error": "reason"} instead. Never invent extra keys.`;

type ModelReply = {
  max_per_tx_sol?: unknown;
  daily_limit_sol?: unknown;
  allowlist_only?: unknown;
  frozen?: unknown;
  explanation?: unknown;
  error?: unknown;
};

function asPositiveNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  if (n > 1_000_000) return null;
  return n;
}

function toDraft(reply: ModelReply): PolicyDraft | null {
  const maxPerTx = asPositiveNumber(reply.max_per_tx_sol);
  const daily = asPositiveNumber(reply.daily_limit_sol);
  if (maxPerTx === null || daily === null) return null;

  const explanation =
    typeof reply.explanation === "string" && reply.explanation.trim().length > 0
      ? reply.explanation.trim().slice(0, 500)
      : `Max ${maxPerTx} SOL per transaction, ${daily} SOL per day.`;

  return {
    maxPerTxSol: maxPerTx,
    dailyLimitSol: Math.max(daily, maxPerTx),
    allowlistOnly: reply.allowlist_only !== false,
    frozen: reply.frozen === true,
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
    return NextResponse.json({ error: "Describe the rule first" }, { status: 400 });
  }

  const fallback = parsePolicyText(text);

  if (!API_KEY) {
    if (fallback) {
      return NextResponse.json({ draft: fallback, degraded: true, reason: "no model key configured" });
    }
    return NextResponse.json(
      { error: "No model key configured and this rule could not be read locally." },
      { status: 503 },
    );
  }

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: text },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status} ${detail.slice(0, 120)}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content ?? "";
    const jsonText = content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1);
    const parsed = JSON.parse(jsonText) as ModelReply;

    if (typeof parsed.error === "string") {
      return NextResponse.json(
        { error: `Cannot express that as a policy: ${parsed.error.slice(0, 200)}` },
        { status: 422 },
      );
    }

    const draft = toDraft(parsed);
    if (!draft) throw new Error("Model reply failed validation");
    return NextResponse.json({ draft });
  } catch (err) {
    if (fallback) {
      return NextResponse.json({
        draft: fallback,
        degraded: true,
        reason: err instanceof Error ? err.message.slice(0, 160) : "model unavailable",
      });
    }
    return NextResponse.json(
      { error: "Model unavailable and this rule could not be read locally." },
      { status: 503 },
    );
  }
}

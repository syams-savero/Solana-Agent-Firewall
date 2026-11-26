import { NextResponse } from "next/server";
import { parsePolicyText } from "@/app/lib/guardian/parse";
import type { PolicyDraft } from "@/app/lib/guardian/policy";

/**
 * The compiler speaks Google Gemini (Generative Language API) by default, but
 * any OpenAI-compatible chat endpoint works too — set GUARDIAN_PROVIDER=openai.
 *
 *   GUARDIAN_PROVIDER  "gemini" (default) | "openai"
 *   GUARDIAN_API_KEY   one or more keys, comma-separated; tried in order
 *   GUARDIAN_MODEL     one or more models, comma-separated; tried per key
 *
 * Free-tier Gemini returns 503 under load, so both lists are rotated. A failed
 * model must never take the demo down: when every attempt fails, the
 * deterministic parser answers instead.
 */
const PROVIDER = (process.env.GUARDIAN_PROVIDER ?? "gemini").toLowerCase();

const GEMINI_BASE =
  process.env.GUARDIAN_API_URL ?? "https://generativelanguage.googleapis.com/v1beta";
const OPENAI_URL =
  process.env.GUARDIAN_API_URL ??
  "https://api.commandcode.ai/provider/v1/chat/completions";

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const KEYS = list(process.env.GUARDIAN_API_KEY ?? process.env.COMMAND_CODE_API_KEY);
const MODELS = list(
  process.env.GUARDIAN_MODEL ?? "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash",
);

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
- "freeze the vault" is a valid rule: set frozen true and keep the other fields at sensible limits (do not refuse it).
- Always answer with the four policy fields. Never reply with an action, a status, or a timestamp.`;

type ModelReply = {
  max_per_tx_sol?: unknown;
  daily_limit_sol?: unknown;
  allowlist_only?: unknown;
  frozen?: unknown;
  explanation?: unknown;
  error?: unknown;
};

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

  const frozen = reply.frozen === true;

  // A frozen policy is coherent with zero limits — the model is right to say
  // "nothing may move". Keeping the limits at zero would also store a policy
  // the UI cannot render meaningfully, so a frozen reply gets neutral limits.
  const maxPerTxSol = frozen && maxPerTx === 0 ? 0.01 : maxPerTx;
  const dailyLimitSol = frozen && daily === 0 ? 0.05 : Math.max(daily, maxPerTxSol);

  const explanation =
    typeof reply.explanation === "string" && reply.explanation.trim().length > 0
      ? reply.explanation.trim().slice(0, 500)
      : `Max ${maxPerTxSol} SOL per transaction, ${dailyLimitSol} SOL per day.`;

  return {
    maxPerTxSol,
    dailyLimitSol,
    allowlistOnly: reply.allowlist_only !== false,
    frozen,
    explanation,
    source: "model",
  };
}

function extractJson(content: string): ModelReply {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("no JSON in reply");
  return JSON.parse(content.slice(start, end + 1)) as ModelReply;
}

async function askGemini(key: string, model: string, text: string): Promise<ModelReply> {
  // Not every Flash-Lite model accepts an explicit thinking budget: 3.5 rejects
  // `thinkingBudget: 0` with INVALID_ARGUMENT, while 3.1 accepts it. Retrying
  // without the field keeps both working instead of silently dropping a model.
  for (const generationConfig of [
    { temperature: 0, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
    { temperature: 0, responseMimeType: "application/json" },
  ]) {
    const response = await fetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (response.ok) {
      const payload = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const content =
        payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
      return extractJson(content);
    }

    const detail = await response.text().catch(() => "");
    // A rejected thinkingConfig is worth retrying without it; anything else
    // (503 under load, auth, quota) will not be fixed by dropping the field.
    const rejectsThinkingConfig =
      response.status === 400 && detail.includes("INVALID_ARGUMENT");
    if (!rejectsThinkingConfig) {
      throw new Error(`${model} HTTP ${response.status} ${detail.slice(0, 100)}`);
    }
  }

  throw new Error(`${model} rejected every request shape`);
}

async function askOpenAi(key: string, model: string, text: string): Promise<ModelReply> {
  const response = await fetch(OPENAI_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: text },
      ],
    }),
    signal: AbortSignal.timeout(25_000),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`${model} HTTP ${response.status} ${detail.slice(0, 100)}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return extractJson(payload.choices?.[0]?.message?.content ?? "");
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

  if (KEYS.length === 0) {
    if (fallback) {
      return NextResponse.json({ draft: fallback, degraded: true, reason: "no model key configured" });
    }
    return NextResponse.json(
      { error: "No model key configured and this rule could not be read locally." },
      { status: 503 },
    );
  }

  const attempts: string[] = [];
  // Retrying every key/model pair can multiply a slow reply into minutes, so
  // the whole loop is bounded rather than the individual calls.
  const deadline = Date.now() + 12_000;

  for (const key of KEYS) {
    for (const model of MODELS) {
      if (Date.now() > deadline) {
        attempts.push("deadline reached");
        break;
      }

      let reply: ModelReply;
      try {
        const ask = PROVIDER === "openai" ? askOpenAi : askGemini;
        reply = await ask(key, model, text);
      } catch (err) {
        attempts.push(err instanceof Error ? err.message.slice(0, 100) : "unknown error");
        continue;
      }

      // The model answered but ignored the contract. That is a schema failure,
      // not a transport failure, so stop retrying and report it plainly.
      if (typeof reply.error === "string") {
        return NextResponse.json(
          { error: `Cannot express that as a policy: ${reply.error.slice(0, 200)}` },
          { status: 422 },
        );
      }

      const draft = toDraft(reply);
      if (draft) return NextResponse.json({ draft, model });

      return NextResponse.json(
        {
          error:
            "The model did not return a usable policy for that sentence. Try phrasing it as a limit, e.g. \"max 0.01 SOL per transaction, 0.05 SOL per day\".",
          attempts: [`${model}: reply did not match the policy schema`],
        },
        { status: 422 },
      );
    }
  }

  if (fallback) {
    return NextResponse.json({
      draft: fallback,
      degraded: true,
      reason: attempts.slice(0, 3).join(" | "),
    });
  }

  return NextResponse.json(
    {
      error: "Every model attempt failed and this rule could not be read locally.",
      attempts: attempts.slice(0, 4),
    },
    { status: 503 },
  );
}

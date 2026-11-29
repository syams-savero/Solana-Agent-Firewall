/**
 * Shared model access for the server routes. Both the policy compiler and the
 * agent command route need the same provider/key/model rotation, so the
 * transport lives here instead of being duplicated per route.
 *
 *   GUARDIAN_PROVIDER  "gemini" (default) | "openai"
 *   GUARDIAN_API_KEY   one or more keys, comma-separated; tried in order
 *   GUARDIAN_MODEL     one or more models, comma-separated; tried per key
 *
 * Free-tier Gemini returns 503 under load, so both lists are rotated. Callers
 * decide what to do when every attempt fails; they must never be taken down by
 * a provider outage alone.
 */
const PROVIDER = (process.env.GUARDIAN_PROVIDER ?? "gemini").toLowerCase();

const GEMINI_BASE =
  process.env.GUARDIAN_API_URL ??
  "https://generativelanguage.googleapis.com/v1beta";
const OPENAI_URL =
  process.env.GUARDIAN_API_URL ??
  "https://api.commandcode.ai/provider/v1/chat/completions";

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const KEYS = list(
  process.env.GUARDIAN_API_KEY ?? process.env.COMMAND_CODE_API_KEY
);
const MODELS = list(
  process.env.GUARDIAN_MODEL ??
    "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash"
);

export function hasModelKey(): boolean {
  return KEYS.length > 0;
}

/** Raw JSON object returned by the model, already parsed but not yet validated. */
export type ModelReply = Record<string, unknown>;

export function extractJson(content: string): ModelReply {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("no JSON in reply");
  return JSON.parse(content.slice(start, end + 1)) as ModelReply;
}

async function askGemini(
  key: string,
  model: string,
  system: string,
  text: string
): Promise<ModelReply> {
  // Not every Flash-Lite model accepts an explicit thinking budget: 3.5 rejects
  // `thinkingBudget: 0` with INVALID_ARGUMENT, while 3.1 accepts it. Retrying
  // without the field keeps both working instead of silently dropping a model.
  for (const generationConfig of [
    {
      temperature: 0,
      responseMimeType: "application/json",
      thinkingConfig: { thinkingBudget: 0 },
    },
    { temperature: 0, responseMimeType: "application/json" },
  ]) {
    const response = await fetch(
      `${GEMINI_BASE}/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text }] }],
          generationConfig,
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );

    if (response.ok) {
      const payload = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const content =
        payload.candidates?.[0]?.content?.parts
          ?.map((part) => part.text ?? "")
          .join("") ?? "";
      return extractJson(content);
    }

    const detail = await response.text().catch(() => "");
    // A rejected thinkingConfig is worth retrying without it; anything else
    // (503 under load, auth, quota) will not be fixed by dropping the field.
    const rejectsThinkingConfig =
      response.status === 400 && detail.includes("INVALID_ARGUMENT");
    if (!rejectsThinkingConfig) {
      throw new Error(
        `${model} HTTP ${response.status} ${detail.slice(0, 100)}`
      );
    }
  }

  throw new Error(`${model} rejected every request shape`);
}

async function askOpenAi(
  key: string,
  model: string,
  system: string,
  text: string
): Promise<ModelReply> {
  const response = await fetch(OPENAI_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        { role: "system", content: system },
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

export type ModelAttempt =
  { model: string; reply: ModelReply } | { error: string; attempts: string[] };

/**
 * Tries every key/model pair until one answers within the deadline. The
 * deadline bounds the whole loop rather than each call, because retrying every
 * pair can otherwise multiply a slow reply into minutes.
 */
export async function askModel(
  system: string,
  text: string,
  { deadlineMs = 12_000 }: { deadlineMs?: number } = {}
): Promise<ModelAttempt> {
  const attempts: string[] = [];
  const deadline = Date.now() + deadlineMs;

  for (const key of KEYS) {
    for (const model of MODELS) {
      if (Date.now() > deadline) {
        attempts.push("deadline reached");
        break;
      }

      try {
        const ask = PROVIDER === "openai" ? askOpenAi : askGemini;
        return { model, reply: await ask(key, model, system, text) };
      } catch (err) {
        attempts.push(
          err instanceof Error ? err.message.slice(0, 100) : "unknown error"
        );
      }
    }
  }

  return { error: "every model attempt failed", attempts };
}

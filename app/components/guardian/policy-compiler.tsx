"use client";

import { useState } from "react";
import { toast } from "sonner";
import { formatSol, type PolicyDraft } from "../../lib/guardian/policy";

const EXAMPLES = [
  "maksimal 0.01 SOL per transaksi, 0.05 SOL per hari, hanya ke alamat yang sudah saya izinkan",
  "jangan kirim lebih dari 0.02 SOL sekali kirim, batas harian 0.1 SOL",
  "bekukan vault",
];

export function PolicyCompiler({
  onDraft,
  disabled,
}: {
  onDraft: (draft: PolicyDraft) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState(EXAMPLES[0]);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<PolicyDraft | null>(null);
  const [model, setModel] = useState<string | null>(null);

  const compile = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const payload = (await res.json()) as {
        draft?: PolicyDraft;
        error?: string;
        degraded?: boolean;
        model?: string;
      };

      if (!res.ok || !payload.draft) {
        toast.error(payload.error ?? "Could not turn that into a policy.", {
          duration: 7000,
        });
        setResult(null);
        setModel(null);
        return;
      }

      setResult(payload.draft);
      setModel(payload.model ?? null);
      onDraft(payload.draft);
      if (payload.degraded) {
        toast.warning("Read without the model", {
          description: "The rule was parsed by the deterministic fallback.",
        });
      }
    } catch {
      toast.error("Compiler request failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="w-full space-y-4 rounded-2xl border border-border-low bg-card p-6">
      <div className="space-y-1">
        <p className="text-lg font-semibold">1 · Write the rule in plain language</p>
        <p className="text-sm text-muted">
          The model turns it into a policy. The policy is enforced by the program, not by the text.
        </p>
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        disabled={disabled || loading}
        className="w-full resize-none rounded-lg border border-border-low bg-background px-4 py-3 text-sm outline-none transition focus:border-foreground/30 disabled:opacity-50"
        placeholder="maksimal 0.01 SOL per transaksi..."
      />

      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            onClick={() => setText(example)}
            className="rounded-full border border-border-low px-3 py-1 text-xs text-muted transition hover:bg-cream hover:text-foreground"
          >
            {example.slice(0, 42)}…
          </button>
        ))}
      </div>

      <button
        onClick={compile}
        disabled={disabled || loading || !text.trim()}
        className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
      >
        {loading ? "Compiling…" : "Compile to policy"}
      </button>

      {result && (
        <div className="space-y-3 rounded-xl border border-border-low bg-cream/30 p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">
              Compiled policy
            </p>
            <span className="rounded-full bg-background px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
              {result.source === "model" ? (model ?? "model") : "fallback parser"}
            </span>
          </div>

          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted">Max per transaction</dt>
              <dd className="font-mono text-base font-semibold">
                {formatSol(BigInt(Math.round(result.maxPerTxSol * 1e9)))} SOL
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Daily limit</dt>
              <dd className="font-mono text-base font-semibold">
                {formatSol(BigInt(Math.round(result.dailyLimitSol * 1e9)))} SOL
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Allowlist only</dt>
              <dd className="font-medium">{result.allowlistOnly ? "yes" : "no"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Frozen</dt>
              <dd className="font-medium">{result.frozen ? "yes" : "no"}</dd>
            </div>
          </dl>

          <p className="border-t border-border-low pt-3 text-xs leading-relaxed text-muted">
            {result.explanation}
          </p>
        </div>
      )}
    </section>
  );
}

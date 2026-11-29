"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  formatSol,
  solToLamports,
  type GuardianPolicy,
  type PolicyDraft,
} from "../../lib/guardian/policy";

const EXAMPLES = [
  "maksimal 0.01 SOL per transaksi, 0.05 SOL per hari, hanya ke alamat yang sudah saya izinkan",
  "jangan kirim lebih dari 0.02 SOL sekali kirim, batas harian 0.1 SOL",
  "bekukan vault",
];

type Form = {
  maxPerTxSol: string;
  dailyLimitSol: string;
  allowlistOnly: boolean;
  frozen: boolean;
};

const DEFAULT_FORM: Form = {
  maxPerTxSol: "0.01",
  dailyLimitSol: "0.05",
  allowlistOnly: true,
  frozen: false,
};

/**
 * The form — not the sentence — is what gets signed, so it is visible and
 * editable from the start with safe defaults. Compiling a rule is an optional
 * shortcut that fills the form; the owner can always type their own numbers.
 */
export function PolicyCompiler({
  onPolicy,
}: {
  onPolicy: (policy: GuardianPolicy | null) => void;
}) {
  const [text, setText] = useState(EXAMPLES[0]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(DEFAULT_FORM);
  const [advanced, setAdvanced] = useState(false);

  // Recompute the signed policy whenever a field changes. Invalid numbers make
  // the policy null, which disables the create/update button downstream.
  useEffect(() => {
    try {
      const maxPerTx = solToLamports(Number(form.maxPerTxSol));
      const dailyLimit = solToLamports(Number(form.dailyLimitSol));
      if (maxPerTx <= 0n) {
        onPolicy(null);
        return;
      }
      onPolicy({
        maxPerTx,
        dailyLimit,
        allowlistOnly: form.allowlistOnly,
        frozen: form.frozen,
      });
    } catch {
      onPolicy(null);
    }
  }, [form, onPolicy]);

  const update = (patch: Partial<Form>) =>
    setForm((current) => ({ ...current, ...patch }));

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
        // The sentence was not understood, so the old draft no longer describes
        // it. The form keeps its values: those are still what gets signed.
        setDraft(null);
        setModel(null);
        return;
      }

      setDraft(payload.draft);
      setModel(payload.model ?? null);
      setForm({
        maxPerTxSol: String(payload.draft.maxPerTxSol),
        dailyLimitSol: String(payload.draft.dailyLimitSol),
        allowlistOnly: payload.draft.allowlistOnly,
        frozen: payload.draft.frozen,
      });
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

  const perTx = Number(form.maxPerTxSol);
  const daily = Number(form.dailyLimitSol);
  const mismatch =
    Number.isFinite(perTx) &&
    Number.isFinite(daily) &&
    daily > 0 &&
    daily < perTx;

  return (
    <section className="w-full space-y-5 rounded-2xl border border-border-low bg-card p-6">
      <div className="space-y-1">
        <p className="text-lg font-semibold">1 · Set the spending rule</p>
        <p className="text-sm text-muted">
          These four fields are the whole on-chain policy. Type the numbers
          yourself, or describe the rule in a sentence to fill them in —
          whatever is in this form is what gets signed.
        </p>
      </div>

      <div className="space-y-3 rounded-xl border border-border-low p-4">
        <label className="space-y-1">
          <span className="text-xs text-muted">Max per transaction (SOL)</span>
          <input
            type="number"
            min="0.000001"
            step="0.001"
            value={form.maxPerTxSol}
            onChange={(e) => update({ maxPerTxSol: e.target.value })}
            className="w-full rounded-lg border border-border-low bg-background px-3 py-2 font-mono text-base outline-none focus:border-foreground/30"
          />
          <span className="text-[11px] text-muted">
            The most the agent may send in a single payment. Any value you want.
          </span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted">Allowlist only</span>
            <select
              value={form.allowlistOnly ? "yes" : "no"}
              onChange={(e) =>
                update({ allowlistOnly: e.target.value === "yes" })
              }
              className="w-full rounded-lg border border-border-low bg-background px-3 py-2 text-sm outline-none focus:border-foreground/30"
            >
              <option value="yes">yes — only addresses I approve</option>
              <option value="no">no — any address</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-xs text-muted">Frozen</span>
            <select
              value={form.frozen ? "yes" : "no"}
              onChange={(e) => update({ frozen: e.target.value === "yes" })}
              className="w-full rounded-lg border border-border-low bg-background px-3 py-2 text-sm outline-none focus:border-foreground/30"
            >
              <option value="no">no — payments allowed</option>
              <option value="yes">yes — block every payment</option>
            </select>
          </label>
        </div>

        {advanced && (
          <label className="space-y-1">
            <span className="text-xs text-muted">Daily allowance (SOL)</span>
            <input
              type="number"
              min="0"
              step="0.001"
              value={form.dailyLimitSol}
              onChange={(e) => update({ dailyLimitSol: e.target.value })}
              className="w-full rounded-lg border border-border-low bg-background px-3 py-2 font-mono text-sm outline-none focus:border-foreground/30"
            />
            <span className="text-[11px] text-muted">
              Total the agent may spend per day. Must be at least the
              per-transaction limit.
            </span>
          </label>
        )}

        <button
          onClick={() => setAdvanced((current) => !current)}
          className="text-[10px] uppercase tracking-wide text-muted underline underline-offset-2 transition hover:text-foreground"
        >
          {advanced ? "Hide daily allowance" : "Advanced: daily allowance"}
        </button>

        {mismatch && (
          <p className="rounded-lg bg-background px-3 py-2 text-[11px] text-muted">
            Daily allowance is below the per-transaction limit, so no payment
            can ever fit. The program will reject every transfer.
          </p>
        )}

        {form.allowlistOnly && (
          <p className="rounded-lg bg-background px-3 py-2 text-[11px] text-muted">
            With an allowlist, you approve each destination in step 2 before the
            agent can pay it. That is what stops a hijacked agent from sending
            money anywhere else.
          </p>
        )}
      </div>

      <div className="space-y-2 border-t border-border-low pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">
          Or describe the rule
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={2}
          disabled={loading}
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

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={compile}
            disabled={loading || !text.trim()}
            className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
          >
            {loading ? "Compiling…" : "Fill the form from this sentence"}
          </button>
          {draft && (
            <span className="rounded-full bg-cream px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
              {draft.source === "model"
                ? (model ?? "model")
                : "fallback parser"}
            </span>
          )}
        </div>

        {draft?.explanation && (
          <p className="text-xs leading-relaxed text-muted">
            {draft.explanation}
          </p>
        )}
      </div>

      <p className="rounded-lg bg-cream/40 px-3 py-2 text-[11px] leading-relaxed text-muted">
        On-chain this is{" "}
        {formatSol(solToLamports(Number(form.maxPerTxSol) || 0))} SOL per
        payment,{" "}
        {form.allowlistOnly ? "only to approved addresses" : "to any address"}
        {form.frozen ? ", and the vault is frozen." : "."}
      </p>
    </section>
  );
}

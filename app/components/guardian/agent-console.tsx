"use client";

import { useState } from "react";
import { toast } from "sonner";
import { isAddress, type Address, type KeyPairSigner } from "@solana/kit";
import { useCluster } from "../cluster-context";
import {
  getAllowRecipientInstruction,
  getPayInstruction,
} from "../../generated/vault";
import { useWallet } from "../../lib/wallet/context";
import { useSendTransaction } from "../../lib/hooks/use-send-transaction";
import { describeAnyError } from "../../lib/guardian/errors";
import { ellipsify } from "../../lib/explorer";
import { solToLamports } from "../../lib/guardian/policy";
import { useAgentClient } from "../../lib/guardian/use-agent-client";
import type { VaultView } from "../../lib/guardian/vault";

type Decision = {
  action: "pay" | "refuse";
  recipient?: string;
  amountSol?: number;
  reason: string;
  source?: "model" | "parser";
};

type Attempt = {
  command: string;
  outcome: "paid" | "rejected" | "refused" | "error";
  detail: string;
  signature?: string;
  /** Set when the program refused the address because the owner has not approved it. */
  pendingRecipient?: string;
};

const EXAMPLES = ["pay 0.002 SOL to ", "pay 0.05 SOL to ", "freeze the vault"];

export function AgentConsole({
  agent,
  vault,
  onDone,
}: {
  agent: KeyPairSigner | null;
  vault: VaultView | null;
  onDone: () => void;
}) {
  const { getExplorerUrl } = useCluster();
  const { signer } = useWallet();
  const { send } = useSendTransaction();
  const agentClient = useAgentClient(agent);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempts, setAttempts] = useState<Attempt[]>([]);

  const push = (attempt: Attempt) =>
    setAttempts((current) => [attempt, ...current].slice(0, 6));

  const ask = async () => {
    if (!agent || !vault?.exists || !agentClient) return;
    const command = text.trim();
    if (!command) return;

    // Remembered so a refusal can name the address the owner would have to
    // approve, without asking the agent again.
    let lastRecipient: string | undefined;

    setBusy(true);
    try {
      const response = await fetch("/api/agent/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: command }),
      });
      const payload = (await response.json()) as {
        decision?: Decision;
        error?: string;
        degraded?: boolean;
      };

      if (!response.ok || !payload.decision) {
        toast.error(
          payload.error ?? "The agent could not read that instruction.",
          {
            duration: 7000,
          }
        );
        push({
          command,
          outcome: "error",
          detail: payload.error ?? "Unreadable instruction",
        });
        return;
      }

      if (payload.degraded) {
        toast.warning("Agent read the instruction without the model", {
          description:
            "Deterministic fallback: explicit address and amount only.",
        });
      }

      const decision = payload.decision;
      if (
        decision.action === "refuse" ||
        !decision.recipient ||
        decision.amountSol === undefined
      ) {
        push({ command, outcome: "refused", detail: decision.reason });
        toast.info("The agent refused", {
          description: decision.reason,
          duration: 7000,
        });
        return;
      }

      if (!isAddress(decision.recipient)) {
        push({
          command,
          outcome: "error",
          detail: "Agent returned an invalid address",
        });
        toast.error("The agent returned an invalid address. Nothing was sent.");
        return;
      }

      lastRecipient = decision.recipient;

      let amount: bigint;
      try {
        amount = solToLamports(decision.amountSol);
      } catch {
        push({
          command,
          outcome: "error",
          detail: `Invalid amount ${decision.amountSol}`,
        });
        toast.error("The agent returned an invalid amount. Nothing was sent.");
        return;
      }

      // The agent signs and submits on its own. No owner approval here: the
      // vault program is the only thing that can stop it.
      const result = await agentClient.sendTransaction([
        getPayInstruction({
          agent,
          vault: vault.address,
          recipient: decision.recipient as Address,
          amount,
        }),
      ]);

      const signature = result.context.signature;
      push({ command, outcome: "paid", detail: decision.reason, signature });
      toast.success("Agent paid, confirmed", {
        description: (
          <a
            href={getExplorerUrl(`/tx/${signature}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {decision.amountSol} SOL to {ellipsify(decision.recipient, 6)} ·
            View on Explorer
          </a>
        ),
      });
      onDone();
    } catch (err) {
      const detail = describeAnyError(err);
      // A named policy error is the demo working as intended, not a failure.
      const blocked = /Frozen|Limit|Allow|Unauthorized|Insufficient/.test(
        detail
      );
      const notAllowed = /RecipientNotAllowed/.test(detail);
      const recipient = /RecipientNotAllowed/.test(detail)
        ? lastRecipient
        : undefined;
      push({
        command,
        outcome: blocked ? "rejected" : "error",
        detail,
        pendingRecipient: notAllowed ? recipient : undefined,
      });
      toast[blocked ? "warning" : "error"](detail, {
        description: blocked
          ? notAllowed
            ? "The program refused this address because it is not on the allowlist."
            : "Rejected by the program, not by the UI."
          : undefined,
        duration: 8000,
      });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Approving an address is the owner's call, never the agent's. This exists so
   * the demo does not dead-end when the program refuses an unknown address.
   */
  const approve = async (recipient: string) => {
    if (!signer || !vault?.exists) return;
    setBusy(true);
    try {
      const signature = await send({
        instructions: [
          getAllowRecipientInstruction({
            authority: signer,
            vault: vault.address,
            recipient: recipient as Address,
          }),
        ],
      });
      toast.success("Address approved by the owner", {
        description: (
          <a
            href={getExplorerUrl(`/tx/${signature}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Now ask the agent again · View on Explorer
          </a>
        ),
      });
      setAttempts((current) =>
        current.map((attempt) =>
          attempt.pendingRecipient === recipient
            ? {
                ...attempt,
                pendingRecipient: undefined,
                detail: `${attempt.detail} (owner approved it)`,
              }
            : attempt
        )
      );
      onDone();
    } catch (err) {
      toast.error(describeAnyError(err));
    } finally {
      setBusy(false);
    }
  };

  if (!agent) {
    return (
      <section className="space-y-3 rounded-2xl border border-border-low bg-card p-6">
        <p className="text-lg font-semibold">4 · Tell the agent to pay</p>
        <p className="text-xs text-muted">
          Generate the agent keypair first (section 3).
        </p>
      </section>
    );
  }

  const ready = !!vault?.exists;
  const agentMismatch =
    ready && !!vault?.agent && vault.agent !== agent.address;

  return (
    <section className="space-y-4 rounded-2xl border border-border-low bg-card p-6">
      <div className="space-y-1">
        <p className="text-lg font-semibold">4 · Tell the agent to pay</p>
        <p className="text-sm text-muted">
          Write an instruction in plain language. The agent decides, signs, and
          submits on its own — no owner approval. The program then accepts or
          refuses it.
        </p>
      </div>

      {!ready && (
        <p className="rounded-lg bg-cream/40 px-3 py-2 text-xs text-muted">
          Create the vault first (section 2), otherwise there is no money to
          spend.
        </p>
      )}

      {agentMismatch && (
        <p className="rounded-lg bg-cream/40 px-3 py-2 text-xs leading-relaxed text-muted">
          This vault was created for a different agent key, so every payment
          here will be refused with{" "}
          <span className="font-mono">Unauthorized</span>. Fix it in section 2 —
          &ldquo;Point this vault at my current agent key&rdquo;.
        </p>
      )}

      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={2}
        disabled={busy}
        placeholder="pay 0.002 SOL to <recipient address>"
        className="w-full resize-none rounded-lg border border-border-low bg-background px-4 py-3 font-mono text-sm outline-none transition focus:border-foreground/30 disabled:opacity-50"
      />

      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            onClick={() => setText(example)}
            disabled={busy}
            className="rounded-full border border-border-low px-3 py-1 text-xs text-muted transition hover:bg-cream hover:text-foreground disabled:opacity-50"
          >
            {example.trim()}
          </button>
        ))}
      </div>

      <button
        onClick={ask}
        disabled={busy || !text.trim() || !ready}
        className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
      >
        {busy ? "Agent is working…" : "Ask the agent to pay"}
      </button>

      {attempts.length > 0 && (
        <ol className="space-y-3 border-t border-border-low pt-3">
          {attempts.map((attempt, index) => (
            <li key={`${attempt.command}-${index}`} className="text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 font-semibold uppercase tracking-wide ${
                    attempt.outcome === "paid"
                      ? "bg-primary/10 text-primary"
                      : attempt.outcome === "rejected"
                        ? "bg-cream text-foreground"
                        : "bg-cream/50 text-muted"
                  }`}
                >
                  {attempt.outcome}
                </span>
                <span className="font-mono text-muted">
                  {ellipsify(attempt.command, 40)}
                </span>
              </div>
              <p className="mt-1 text-muted">{attempt.detail}</p>
              {attempt.signature && (
                <a
                  href={getExplorerUrl(`/tx/${attempt.signature}`)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-block font-mono underline underline-offset-2"
                >
                  {ellipsify(attempt.signature, 12)}
                </a>
              )}
              {attempt.pendingRecipient && (
                <button
                  onClick={() => approve(attempt.pendingRecipient!)}
                  disabled={busy || !signer}
                  className="mt-2 rounded-lg border border-border-low px-3 py-1.5 text-xs font-medium transition hover:bg-cream disabled:opacity-50"
                >
                  Owner: allowlist {ellipsify(attempt.pendingRecipient, 6)}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

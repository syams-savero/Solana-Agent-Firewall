"use client";

import type { KeyPairSigner } from "@solana/kit";
import { toast } from "sonner";
import { useWallet } from "../../lib/wallet/context";
import { useSendTransaction } from "../../lib/hooks/use-send-transaction";
import { useBalance } from "../../lib/hooks/use-balance";
import { useCluster } from "../cluster-context";
import { ellipsify } from "../../lib/explorer";
import { formatSol } from "../../lib/guardian/policy";
import { DEMO_RECIPIENT } from "../../lib/guardian/agent";
import { buildSolTransfer } from "../../lib/guardian/transfer";

const AGENT_FUEL = 5_000_000n; // 0.005 SOL — enough for a few fees, not enough to matter

export function AgentPanel({
  agent,
  onCreate,
  onRefresh,
}: {
  agent: KeyPairSigner | null;
  onCreate: () => Promise<void>;
  onRefresh: () => void;
}) {
  const { signer, status } = useWallet();
  const { send, isSending } = useSendTransaction();
  const { getExplorerUrl } = useCluster();
  const agentBalance = useBalance(agent?.address);

  const fundAgent = async () => {
    if (!signer || !agent) return;
    try {
      const signature = await send({
        instructions: [buildSolTransfer(signer, agent.address, AGENT_FUEL)],
      });
      toast.success("Agent funded with 0.005 SOL", {
        description: (
          <a
            href={getExplorerUrl(`/tx/${signature}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            View on Explorer
          </a>
        ),
      });
      onRefresh();
    } catch {
      toast.error("Could not fund the agent.");
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-border-low bg-card p-6">
      <div className="space-y-1">
        <p className="text-lg font-semibold">
          3 · Give the agent its own budget
        </p>
        <p className="text-sm text-muted">
          A separate keypair with its own wallet. It signs and pays its own
          network fees, and holds no owner key. This balance is only for fees —
          the money it spends comes from the vault.
        </p>
      </div>

      {agent ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <code className="rounded-lg bg-cream/50 px-3 py-1.5 font-mono text-xs">
              {agent.address}
            </code>
            <span className="font-mono text-sm font-semibold">
              {agentBalance.lamports != null
                ? formatSol(agentBalance.lamports)
                : "—"}{" "}
              SOL
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={fundAgent}
              disabled={isSending || status !== "connected"}
              className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
            >
              Fund agent with 0.005 SOL
            </button>
            <a
              href={getExplorerUrl(`/address/${agent.address}`)}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream"
            >
              Open in Explorer
            </a>
          </div>

          <p className="text-xs leading-relaxed text-muted">
            Demo recipient for agent payments:{" "}
            <span className="font-mono">{ellipsify(DEMO_RECIPIENT, 8)}</span>
          </p>
        </>
      ) : (
        <button
          onClick={onCreate}
          disabled={status !== "connected"}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
        >
          Generate agent keypair
        </button>
      )}
    </section>
  );
}

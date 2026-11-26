"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { Address, KeyPairSigner } from "@solana/kit";
import { useWallet } from "../../lib/wallet/context";
import { useSendTransaction } from "../../lib/hooks/use-send-transaction";
import { useBalance } from "../../lib/hooks/use-balance";
import { useCluster } from "../cluster-context";
import { formatSol, solToLamports, type GuardianPolicy } from "../../lib/guardian/policy";
import { describeAnyError } from "../../lib/guardian/errors";
import { ellipsify } from "../../lib/explorer";
import {
  getAllowRecipientInstruction,
  getDepositInstruction,
  getInitVaultInstructionAsync,
  getPayInstruction,
  getSetPolicyInstruction,
} from "../../generated/vault";
import { useVault } from "../../lib/guardian/vault";
import { useAgentClient } from "../../lib/guardian/use-agent-client";
import { DEMO_RECIPIENT } from "../../lib/guardian/agent";

export function VaultPanel({
  policy,
  agent,
}: {
  policy: GuardianPolicy | null;
  agent: KeyPairSigner | null;
}) {
  const { wallet, signer, status } = useWallet();
  const { send, isSending } = useSendTransaction();
  const { getExplorerUrl } = useCluster();

  const owner = wallet?.account.address;
  const { vault, refresh } = useVault(owner);
  const ownerBalance = useBalance(owner);
  const agentClient = useAgentClient(agent);
  const agentBalance = useBalance(agent?.address);

  const [depositAmount, setDepositAmount] = useState("0.05");
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    try {
      const sig = await fn();
      toast.success(`${label} confirmed`, {
        description: (
          <a
            href={getExplorerUrl(`/tx/${sig}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            View on Explorer
          </a>
        ),
      });
      await refresh();
    } catch (err) {
      const message = describeAnyError(err);
      const blocked = /Frozen|Limit|Allow|Unauthorized|Insufficient/.test(message);
      toast[blocked ? "warning" : "error"](message, {
        description: blocked ? "Rejected by the program, not by the UI." : undefined,
        duration: 6000,
      });
    } finally {
      setBusy(null);
    }
  };

  const deployPolicy = async () => {
    if (!signer || !agent || !policy) return;
    await run("Policy written on-chain", async () => {
      if (vault?.exists) {
        return send({
          instructions: [
            getSetPolicyInstruction({
              authority: signer,
              vault: vault.address,
              policy,
            }),
          ],
        });
      }
      return send({
        instructions: [
          await getInitVaultInstructionAsync({
            authority: signer,
            agent: agent.address,
            policy,
          }),
        ],
      });
    });
  };

  const deposit = async () => {
    if (!signer || !vault?.exists) return;
    const amount = solToLamports(Number(depositAmount));
    if (amount <= 0n) return;
    await run(`Deposit ${depositAmount} SOL`, () =>
      send({
        instructions: [getDepositInstruction({ funder: signer, vault: vault.address, amount })],
      }),
    );
  };

  const allowAgentRecipient = async () => {
    if (!signer || !vault?.exists) return;
    await run("Recipient allowlisted", () =>
      send({
        instructions: [
          getAllowRecipientInstruction({
            authority: signer,
            vault: vault.address,
            recipient: DEMO_RECIPIENT as Address,
          }),
        ],
      }),
    );
  };

  const toggleFreeze = async () => {
    if (!signer || !vault?.exists || !vault.policy) return;
    const next = { ...vault.policy, frozen: !vault.policy.frozen };
    await run(next.frozen ? "Vault frozen" : "Vault unfrozen", () =>
      send({
        instructions: [getSetPolicyInstruction({ authority: signer, vault: vault.address, policy: next })],
      }),
    );
  };

  const agentPay = async (amountLamports: bigint, label: string) => {
    if (!vault?.exists || !agent || !agentClient) return;
    await run(label, async () => {
      const result = await agentClient.sendTransaction([
        getPayInstruction({
          agent,
          vault: vault.address,
          recipient: DEMO_RECIPIENT as Address,
          amount: amountLamports,
        }),
      ]);
      return result.context.signature;
    });
  };

  if (status !== "connected") {
    return (
      <section className="rounded-2xl border border-border-low bg-card p-6">
        <p className="text-lg font-semibold">2 · Connect the owner wallet</p>
        <p className="mt-1 text-sm text-muted">
          The owner writes the policy and funds the vault. The agent never touches this key.
        </p>
        <div className="mt-4 rounded-lg bg-cream/50 p-4 text-center text-sm text-muted">
          Wallet not connected
        </div>
      </section>
    );
  }

  const vaultAddress = vault?.address;
  const balance = vault?.balance ?? 0n;

  return (
    <section className="space-y-4 rounded-2xl border border-border-low bg-card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-lg font-semibold">2 · Vault and policy on-chain</p>
          <p className="text-sm text-muted">
            The policy below is decoded from the vault account, not from app state.
          </p>
        </div>
        <span className="rounded-full bg-cream px-3 py-1 text-xs font-semibold uppercase tracking-wide">
          {vault?.exists ? (vault.policy?.frozen ? "frozen" : "active") : "not created"}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border-low bg-cream/30 p-4">
          <p className="text-xs uppercase tracking-wide text-muted">Vault balance</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {formatSol(balance)} <span className="text-sm font-normal text-muted">SOL</span>
          </p>
        </div>
        <div className="rounded-xl border border-border-low bg-cream/30 p-4">
          <p className="text-xs uppercase tracking-wide text-muted">Spent today</p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {formatSol(vault?.spentToday ?? 0n)}{" "}
            <span className="text-sm font-normal text-muted">
              / {vault?.policy ? formatSol(vault.policy.dailyLimit) : "—"} SOL
            </span>
          </p>
        </div>
      </div>

      {vaultAddress && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span>Vault PDA</span>
          <a
            href={getExplorerUrl(`/address/${vaultAddress}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono underline underline-offset-2"
          >
            {ellipsify(vaultAddress, 8)}
          </a>
          <span className="text-muted/60">·</span>
          <span>allowlist {vault?.allowlist.length ?? 0}/8</span>
        </p>
      )}

      {vault?.policy && (
        <dl className="grid gap-2 rounded-xl border border-border-low p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted">Max per transaction</dt>
            <dd className="font-mono font-semibold">{formatSol(vault.policy.maxPerTx)} SOL</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Daily limit</dt>
            <dd className="font-mono font-semibold">{formatSol(vault.policy.dailyLimit)} SOL</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Allowlist only</dt>
            <dd className="font-medium">{vault.policy.allowlistOnly ? "yes" : "no"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Frozen</dt>
            <dd className="font-medium">{vault.policy.frozen ? "yes" : "no"}</dd>
          </div>
        </dl>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          onClick={deployPolicy}
          disabled={isSending || !!busy || !policy}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
        >
          {vault?.exists ? "Update policy on-chain" : "Create vault with this policy"}
        </button>
        <button
          onClick={toggleFreeze}
          disabled={isSending || !!busy || !vault?.exists}
          className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
        >
          {vault?.policy?.frozen ? "Unfreeze" : "Freeze"}
        </button>
        <button
          onClick={allowAgentRecipient}
          disabled={isSending || !!busy || !vault?.exists}
          className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
        >
          Allowlist demo recipient
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-border-low pt-4">
        <label className="flex-1 space-y-1">
          <span className="text-xs text-muted">Deposit SOL into the vault</span>
          <input
            type="number"
            min="0"
            step="0.01"
            value={depositAmount}
            onChange={(e) => setDepositAmount(e.target.value)}
            disabled={!vault?.exists || !!busy}
            className="w-full rounded-lg border border-border-low bg-background px-3 py-2 font-mono text-sm outline-none focus:border-foreground/30 disabled:opacity-50"
          />
        </label>
        <button
          onClick={deposit}
          disabled={isSending || !!busy || !vault?.exists}
          className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
        >
          Deposit
        </button>
        <span className="text-xs text-muted">
          owner {ownerBalance.lamports != null ? formatSol(ownerBalance.lamports) : "—"} SOL
        </span>
      </div>

      <div className="space-y-3 border-t border-border-low pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold">3 · The agent spends on its own</p>
            <p className="text-xs text-muted">
              The agent signs and pays its own fee. No owner approval is involved.
            </p>
          </div>
          <span className="font-mono text-xs text-muted">
            {agent ? `${ellipsify(agent.address, 4)} · ` : ""}
            {agentBalance.lamports != null ? `${formatSol(agentBalance.lamports)} SOL` : "no agent"}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => agentPay(1_000_000n, "Agent paid 0.001 SOL")}
            disabled={!!busy || !vault?.exists || !agent}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            Agent pays 0.001 SOL
          </button>
          <button
            onClick={() => agentPay(solToLamports(0.5), "Agent tried 0.5 SOL")}
            disabled={!!busy || !vault?.exists || !agent}
            className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
          >
            Agent tries 0.5 SOL
          </button>
        </div>

        <p className="text-xs leading-relaxed text-muted">
          Both buttons pay the same recipient with the same keypair. Only the amount differs — so
          when one fails, it is the program refusing it.
        </p>
      </div>
    </section>
  );
}

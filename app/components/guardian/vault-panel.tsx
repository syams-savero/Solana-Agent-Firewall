"use client";

import { useState } from "react";
import { toast } from "sonner";
import { isAddress, type Address, type KeyPairSigner } from "@solana/kit";
import { useWallet } from "../../lib/wallet/context";
import { useSendTransaction } from "../../lib/hooks/use-send-transaction";
import { useBalance } from "../../lib/hooks/use-balance";
import { useCluster } from "../cluster-context";
import {
  formatSol,
  solToLamports,
  type GuardianPolicy,
} from "../../lib/guardian/policy";
import { describeAnyError } from "../../lib/guardian/errors";
import { ellipsify } from "../../lib/explorer";
import {
  getAllowRecipientInstruction,
  getCloseVaultInstruction,
  getDepositInstruction,
  getInitVaultInstructionAsync,
  getRevokeRecipientInstruction,
  getSetAgentInstruction,
  getSetPolicyInstruction,
} from "../../generated/vault";
import { type VaultView } from "../../lib/guardian/vault";
import { DEMO_RECIPIENT } from "../../lib/guardian/agent";

const MAX_ALLOW = 8;

export function VaultPanel({
  policy,
  agent,
  vault,
  refresh,
}: {
  policy: GuardianPolicy | null;
  agent: KeyPairSigner | null;
  vault: VaultView | null;
  refresh: () => Promise<unknown>;
}) {
  const { wallet, signer, status } = useWallet();
  const { send, isSending } = useSendTransaction();
  const { getExplorerUrl } = useCluster();

  const owner = wallet?.account.address;
  const ownerBalance = useBalance(owner);
  const [depositAmount, setDepositAmount] = useState("0.05");
  const [recipientInput, setRecipientInput] = useState("");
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
      const blocked = /Frozen|Limit|Allow|Unauthorized|Insufficient/.test(
        message
      );
      toast[blocked ? "warning" : "error"](message, {
        description: blocked
          ? "Rejected by the program, not by the UI."
          : undefined,
        duration: 6000,
      });
    } finally {
      setBusy(null);
    }
  };

  const parsedDeposit = (): bigint | null => {
    try {
      const amount = solToLamports(Number(depositAmount));
      return amount > 0n ? amount : null;
    } catch {
      return null;
    }
  };

  /**
   * Step 2 in one action: create the vault with the signed policy, then put the
   * agent's spending money in it. Two transactions, because `deposit` needs the
   * vault account to exist first.
   */
  const createVaultAndDeposit = async () => {
    if (!signer || !agent || !policy) return;
    const amount = parsedDeposit();
    if (!amount) {
      toast.error("Enter a valid deposit amount.");
      return;
    }
    // Wait for the vault account to be read: its PDA address is needed for the
    // deposit, and it is only known once the owner is connected.
    if (!vault) {
      toast.error("Still reading the vault account. Try again in a second.");
      return;
    }

    if (vault.exists) {
      await run(`Deposit ${depositAmount} SOL`, () =>
        send({
          instructions: [
            getDepositInstruction({
              funder: signer,
              vault: vault.address,
              amount,
            }),
          ],
        })
      );
      return;
    }

    const init = await getInitVaultInstructionAsync({
      authority: signer,
      agent: agent.address,
      policy,
    });
    await run("Vault created", () => send({ instructions: [init] }));
    await refresh();
    await run(`Deposit ${depositAmount} SOL`, () =>
      send({
        instructions: [
          getDepositInstruction({
            funder: signer,
            vault: vault.address,
            amount,
          }),
        ],
      })
    );
  };

  const updatePolicy = async () => {
    if (!signer || !vault?.exists || !policy) return;
    await run("Policy updated", () =>
      send({
        instructions: [
          getSetPolicyInstruction({
            authority: signer,
            vault: vault.address,
            policy,
          }),
        ],
      })
    );
  };

  /**
   * The vault stores the agent key it was created with. If the browser has a
   * different keypair — new browser, cleared storage, regenerated agent — every
   * payment is refused with Unauthorized. Only the owner can point the vault at
   * the key that is actually here.
   */
  const rotateAgent = async () => {
    if (!signer || !vault?.exists || !agent) return;
    await run("Vault now accepts this agent key", () =>
      send({
        instructions: [
          getSetAgentInstruction({
            authority: signer,
            vault: vault.address,
            agent: agent.address,
          }),
        ],
      })
    );
  };

  const agentMismatch =
    !!vault?.exists &&
    !!agent &&
    !!vault.agent &&
    vault.agent !== agent.address;

  // The form is only a draft until the owner writes it on-chain. When the two
  // disagree, the program keeps enforcing the old numbers, so say it loudly
  // instead of hiding the fix inside a collapsed section.
  const policyDiffers =
    !!vault?.exists &&
    !!vault.policy &&
    !!policy &&
    (vault.policy.maxPerTx !== policy.maxPerTx ||
      vault.policy.dailyLimit !== policy.dailyLimit ||
      vault.policy.allowlistOnly !== policy.allowlistOnly ||
      vault.policy.frozen !== policy.frozen);

  const allowRecipient = async (
    recipient: Address,
    label = "Recipient allowlisted"
  ) => {
    if (!signer || !vault?.exists) return;
    await run(label, () =>
      send({
        instructions: [
          getAllowRecipientInstruction({
            authority: signer,
            vault: vault.address,
            recipient,
          }),
        ],
      })
    );
  };

  const revokeRecipient = async (recipient: Address) => {
    if (!signer || !vault?.exists) return;
    await run("Recipient revoked", () =>
      send({
        instructions: [
          getRevokeRecipientInstruction({
            authority: signer,
            vault: vault.address,
            recipient,
          }),
        ],
      })
    );
  };

  const allowTypedRecipient = async () => {
    const candidate = recipientInput.trim();
    if (!isAddress(candidate)) {
      toast.error("That is not a valid Solana address.");
      return;
    }
    await allowRecipient(candidate as Address, "Recipient allowlisted");
  };

  const toggleFreeze = async () => {
    if (!signer || !vault?.exists || !vault.policy) return;
    const next = { ...vault.policy, frozen: !vault.policy.frozen };
    await run(next.frozen ? "Vault frozen" : "Vault unfrozen", () =>
      send({
        instructions: [
          getSetPolicyInstruction({
            authority: signer,
            vault: vault.address,
            policy: next,
          }),
        ],
      })
    );
  };

  const resetVault = async () => {
    if (!signer || !agent || !policy || !vault?.exists) return;
    const confirmed = window.confirm(
      "Reset the demo? This closes the vault, returns every remaining SOL to the owner, and creates a fresh vault with a zero spend counter and an empty allowlist."
    );
    if (!confirmed) return;

    // Anchor runs `close` after the instruction body, so the vault account is
    // still alive during this transaction. Re-creating it must be a second
    // transaction, otherwise `init` collides with the account being closed.
    await run("Vault closed", () =>
      send({
        instructions: [
          getCloseVaultInstruction({ authority: signer, vault: vault.address }),
        ],
      })
    );
    const init = await getInitVaultInstructionAsync({
      authority: signer,
      agent: agent.address,
      policy,
    });
    await run("Fresh vault created", () => send({ instructions: [init] }));
  };

  if (status !== "connected") {
    return (
      <section className="rounded-2xl border border-border-low bg-card p-6">
        <p className="text-lg font-semibold">
          2 · Create the vault, then fund it
        </p>
        <p className="mt-1 text-sm text-muted">
          Connect a wallet first. It becomes the vault authority: it writes the
          policy and funds the vault, and it never signs a payment.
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
          <p className="text-lg font-semibold">
            2 · Create the vault, then fund it
          </p>
          <p className="text-sm text-muted">
            The vault is where the agent&apos;s spending money lives. The policy
            above is written into it, and the program enforces it on every
            payment.
          </p>
        </div>
        <span className="rounded-full bg-cream px-3 py-1 text-xs font-semibold uppercase tracking-wide">
          {vault?.exists
            ? vault.policy?.frozen
              ? "frozen"
              : "active"
            : "not created"}
        </span>
      </div>

      {!agent && (
        <p className="rounded-lg bg-cream/40 px-3 py-2 text-xs leading-relaxed text-muted">
          Generate the agent keypair first (section 3). The vault has to know
          which key is allowed to spend.
        </p>
      )}

      {policyDiffers && (
        <div className="space-y-2 rounded-lg border border-border-low bg-cream/40 px-3 py-3">
          <p className="text-xs font-semibold">
            The form does not match the vault yet
          </p>
          <p className="text-xs leading-relaxed text-muted">
            The program still enforces{" "}
            <span className="font-mono">
              {formatSol(vault.policy!.maxPerTx)} SOL
            </span>{" "}
            per payment, while the form says{" "}
            <span className="font-mono">{formatSol(policy!.maxPerTx)} SOL</span>
            . Until you write it on-chain, the old numbers are what get checked.
          </p>
          <button
            onClick={updatePolicy}
            disabled={isSending || !!busy}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            Write {formatSol(policy!.maxPerTx)} SOL per payment on-chain
          </button>
        </div>
      )}

      {agentMismatch && (
        <div className="space-y-2 rounded-lg border border-border-low bg-cream/40 px-3 py-3">
          <p className="text-xs font-semibold">
            This vault expects a different agent key
          </p>
          <p className="text-xs leading-relaxed text-muted">
            The vault was created for{" "}
            <span className="font-mono">{ellipsify(vault.agent!, 8)}</span>, but
            this browser holds{" "}
            <span className="font-mono">{ellipsify(agent.address, 8)}</span>.
            Every payment will be refused with{" "}
            <span className="font-mono">Unauthorized</span> until the vault is
            pointed at the key that is actually here.
          </p>
          <button
            onClick={rotateAgent}
            disabled={isSending || !!busy}
            className="rounded-lg border border-border-low bg-background px-3 py-1.5 text-xs font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
          >
            Point this vault at my current agent key
          </button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-border-low bg-cream/30 p-4">
          <p className="text-xs uppercase tracking-wide text-muted">
            Vault balance — money the agent may spend
          </p>
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {formatSol(balance)}{" "}
            <span className="text-sm font-normal text-muted">SOL</span>
          </p>
        </div>
        <div className="rounded-xl border border-border-low bg-cream/30 p-4">
          <p className="text-xs uppercase tracking-wide text-muted">
            Spent today
          </p>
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
            <dd className="font-mono font-semibold">
              {formatSol(vault.policy.maxPerTx)} SOL
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Allowlist only</dt>
            <dd className="font-medium">
              {vault.policy.allowlistOnly ? "yes" : "no"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Frozen</dt>
            <dd className="font-medium">
              {vault.policy.frozen ? "yes" : "no"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Daily allowance</dt>
            <dd className="font-mono font-semibold">
              {formatSol(vault.policy.dailyLimit)} SOL
            </dd>
          </div>
        </dl>
      )}

      <div className="space-y-2 rounded-xl border border-border-low p-4">
        <label className="space-y-1">
          <span className="text-xs text-muted">Deposit SOL into the vault</span>
          <input
            type="number"
            min="0"
            step="0.01"
            value={depositAmount}
            onChange={(e) => setDepositAmount(e.target.value)}
            disabled={!!busy}
            className="w-full rounded-lg border border-border-low bg-background px-3 py-2 font-mono text-sm outline-none focus:border-foreground/30 disabled:opacity-50"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={createVaultAndDeposit}
            disabled={isSending || !!busy || !policy || !agent}
            className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            {vault?.exists
              ? `Deposit ${depositAmount} SOL`
              : `Create vault and deposit ${depositAmount} SOL`}
          </button>
          <span className="text-xs text-muted">
            owner{" "}
            {ownerBalance.lamports != null
              ? formatSol(ownerBalance.lamports)
              : "—"}{" "}
            SOL
          </span>
        </div>
      </div>

      {vault?.exists && (
        <div className="space-y-3 rounded-xl border border-border-low p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold">Who the agent may pay</p>
              <p className="text-xs text-muted">
                The program refuses every other address. You approve them here,
                never the agent.
              </p>
            </div>
            <span className="font-mono text-xs text-muted">
              {vault.allowlist.length}/{MAX_ALLOW}
            </span>
          </div>

          {vault.allowlist.length > 0 && (
            <ul className="space-y-1">
              {vault.allowlist.map((recipient) => (
                <li
                  key={recipient}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-cream/30 px-3 py-1.5"
                >
                  <span className="font-mono text-xs">
                    {ellipsify(recipient, 10)}
                  </span>
                  <button
                    onClick={() => revokeRecipient(recipient)}
                    disabled={isSending || !!busy}
                    className="text-xs text-muted underline underline-offset-2 transition hover:text-foreground disabled:opacity-50"
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-end gap-2">
            <label className="flex-1 space-y-1">
              <span className="text-xs text-muted">
                Address the agent is allowed to pay
              </span>
              <input
                type="text"
                value={recipientInput}
                onChange={(event) => setRecipientInput(event.target.value)}
                placeholder="Solana address"
                disabled={!!busy}
                className="w-full rounded-lg border border-border-low bg-background px-3 py-2 font-mono text-sm outline-none focus:border-foreground/30 disabled:opacity-50"
              />
            </label>
            <button
              onClick={allowTypedRecipient}
              disabled={
                isSending ||
                !!busy ||
                !recipientInput.trim() ||
                vault.allowlist.length >= MAX_ALLOW
              }
              className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
            >
              {vault.allowlist.length >= MAX_ALLOW
                ? "Allowlist full"
                : "Allowlist"}
            </button>
            <button
              onClick={() => allowRecipient(DEMO_RECIPIENT as Address)}
              disabled={
                isSending || !!busy || vault.allowlist.length >= MAX_ALLOW
              }
              className="rounded-lg border border-border-low px-3 py-2 text-xs text-muted transition hover:bg-cream hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            >
              Use demo address
            </button>
          </div>
        </div>
      )}

      <details className="rounded-xl border border-border-low p-4">
        <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted">
          Advanced: change the policy, freeze, or reset
        </summary>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={updatePolicy}
            disabled={isSending || !!busy || !policy || !vault?.exists}
            className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
          >
            Write the form policy on-chain
          </button>
          <button
            onClick={toggleFreeze}
            disabled={isSending || !!busy || !vault?.exists}
            className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
          >
            {vault?.policy?.frozen ? "Unfreeze" : "Freeze"}
          </button>
          <button
            onClick={resetVault}
            disabled={
              isSending || !!busy || !vault?.exists || !agent || !policy
            }
            className="rounded-lg border border-border-low px-4 py-2 text-sm font-medium transition hover:bg-cream disabled:pointer-events-none disabled:opacity-50"
          >
            Reset demo
          </button>
        </div>
      </details>
    </section>
  );
}

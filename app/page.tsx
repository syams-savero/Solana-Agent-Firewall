"use client";

import { useCallback, useEffect, useState } from "react";
import type { KeyPairSigner } from "@solana/kit";
import { toast } from "sonner";
import { useWallet } from "./lib/wallet/context";
import { useBalance } from "./lib/hooks/use-balance";
import { lamportsToSolString } from "./lib/lamports";
import { ellipsify } from "./lib/explorer";
import { type GuardianPolicy } from "./lib/guardian/policy";
import { createAgent, loadAgentSeed, restoreAgent } from "./lib/guardian/agent";
import { PolicyCompiler } from "./components/guardian/policy-compiler";
import { VaultPanel } from "./components/guardian/vault-panel";
import { AgentPanel } from "./components/guardian/agent-panel";
import { AgentConsole } from "./components/guardian/agent-console";
import { useVault } from "./lib/guardian/vault";
import { GridBackground } from "./components/grid-background";
import { ThemeToggle } from "./components/theme-toggle";
import { ClusterSelect } from "./components/cluster-select";
import { WalletButton } from "./components/wallet-button";
import { useCluster } from "./components/cluster-context";
import { getClusterUrl } from "./lib/solana-client";

const PROGRAM_ID = "6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3";

export default function Home() {
  const { wallet, status } = useWallet();
  const { cluster, getExplorerUrl } = useCluster();
  const address = wallet?.account.address;
  const balance = useBalance(address);
  // Shared at the page level so the vault panel and the agent console describe
  // the same account. Two independent useVault() calls would drift apart.
  const { vault: vaultForConsole, refresh: refreshVault } = useVault(address);

  const [agent, setAgent] = useState<KeyPairSigner | null>(null);
  const [policy, setPolicy] = useState<GuardianPolicy | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const seed = loadAgentSeed();
    if (!seed) return;
    let cancelled = false;
    void restoreAgent(seed).then((restored) => {
      if (!cancelled) setAgent(restored);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCreateAgent = useCallback(async () => {
    const created = await createAgent();
    setAgent(created);
    toast.success("Agent keypair created", {
      description: "It lives in this browser only. Fund it so it can pay fees.",
    });
  }, []);

  const handleCopy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleAirdrop = async () => {
    if (!address) return;
    try {
      const { createSolanaRpc, lamports } = await import("@solana/kit");
      const rpc = createSolanaRpc(getClusterUrl(cluster));
      toast.info("Requesting airdrop…");
      await rpc.requestAirdrop(address, lamports(1_000_000_000n)).send();
      toast.success("Airdrop requested");
    } catch {
      toast.error("Faucet rate-limited", {
        description: (
          <a
            href="https://faucet.solana.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Use faucet.solana.com
          </a>
        ),
      });
    }
  };

  return (
    <div className="relative min-h-screen bg-background text-foreground">
      <GridBackground />

      <div className="relative z-10">
        <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <span className="text-sm font-semibold tracking-tight">
            Agent Vault
          </span>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            <ClusterSelect />
            <WalletButton />
          </div>
        </header>

        <main className="mx-auto max-w-6xl space-y-8 px-6 pb-24">
          <section className="pt-4">
            <h1 className="text-4xl font-black tracking-tight md:text-6xl">
              Spending limits that
              <br />
              the model cannot override
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-foreground/60">
              An AI agent holds its own wallet and pays on its own. What it may
              spend is not a line in a prompt — it is a policy account enforced
              by a Solana program. When the agent asks for more than the policy
              allows, the transfer fails before any funds move, and the failure
              is permanent on-chain.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-3 text-xs text-muted">
              <a
                href={getExplorerUrl(`/address/${PROGRAM_ID}`)}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full border border-border-low px-3 py-1 font-mono transition hover:bg-cream"
              >
                program {ellipsify(PROGRAM_ID, 6)}
              </a>
              <span>
                Anchor · devnet · Codama client generated from our IDL
              </span>
            </div>
          </section>

          {status === "connected" && address && (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-low bg-card px-5 py-4">
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium">Owner wallet</span>
                <button
                  onClick={handleCopy}
                  className="flex items-center gap-1.5 font-mono text-xs text-muted transition hover:text-foreground"
                >
                  {ellipsify(address, 4)}
                  {copied ? " ✓" : ""}
                </button>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono text-lg font-bold tabular-nums">
                  {balance.lamports != null
                    ? lamportsToSolString(balance.lamports)
                    : "—"}
                  <span className="ml-1 text-xs font-normal text-muted">
                    SOL
                  </span>
                </span>
                {cluster !== "mainnet" && (
                  <button
                    onClick={handleAirdrop}
                    className="rounded-lg border border-border-low px-3 py-1.5 text-xs font-medium transition hover:bg-cream"
                  >
                    Airdrop
                  </button>
                )}
              </div>
            </section>
          )}

          <div className="space-y-6">
            <PolicyCompiler onPolicy={setPolicy} />
            <VaultPanel
              policy={policy}
              agent={agent}
              vault={vaultForConsole ?? null}
              refresh={refreshVault}
            />
            <AgentPanel
              agent={agent}
              onCreate={handleCreateAgent}
              onRefresh={() => {}}
            />
            <AgentConsole
              agent={agent}
              vault={vaultForConsole ?? null}
              onDone={refreshVault}
            />
          </div>

          <section className="rounded-2xl border border-border-low bg-card p-6">
            <p className="text-sm font-semibold">What this is not</p>
            <p className="mt-2 max-w-3xl text-xs leading-relaxed text-muted">
              The vault only governs funds it holds. It cannot freeze an
              arbitrary wallet, and it does not audit the agent&apos;s model.
              The claim is narrower and testable: money that lives in this vault
              cannot leave it in a way the on-chain policy forbids, no matter
              what the agent was told to do.
            </p>
          </section>
        </main>
      </div>
    </div>
  );
}

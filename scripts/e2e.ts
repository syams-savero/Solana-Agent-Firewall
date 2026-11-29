import { readFileSync } from "node:fs";
import {
  createKeyPairSignerFromBytes,
  generateKeyPairSigner,
  type KeyPairSigner,
} from "@solana/kit";
import { createClient } from "@solana/kit-client-rpc";
import {
  getInitVaultInstructionAsync,
  getDepositInstruction,
  getPayInstruction,
  getSetPolicyInstruction,
  getCloseVaultInstruction,
  getAllowRecipientInstruction,
  fetchMaybeVault,
  findVaultPda,
} from "../app/generated/vault";

const KEYPAIR_PATH = process.env.HOME + "/.config/solana/id.json";
const RPC_URL =
  process.env.SENTINEL_RPC_URL ??
  process.env.GUARDIAN_RPC_URL ??
  "https://api.devnet.solana.com";

const POLICY = {
  maxPerTx: 10_000_000n, // 0.01 SOL
  dailyLimit: 50_000_000n, // 0.05 SOL
  allowlistOnly: true,
  frozen: false,
};

/** The public devnet RPC rate-limits aggressively, so send with backoff. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 8): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const text = [
        String((err as { message?: string })?.message ?? err),
        String((err as { causeMessage?: string })?.causeMessage ?? ""),
      ].join(" ");
      // A 429 frequently surfaces as "failed to estimate compute units", so it
      // must be retried too. A real policy rejection carries a named program
      // error instead, and that must never be retried.
      const policyRejection = /AnchorError|Error Code:/.test(text);
      const retryable =
        !policyRejection &&
        /429|rate|estimate the compute unit|timeout/i.test(text);
      if (!retryable) throw err;
      const wait = Math.min(2_000 * 2 ** i, 30_000);
      console.log(
        `   transient RPC error, retrying in ${Math.round(wait / 1000)}s… (${text.slice(0, 120).replace(/\s+/g, " ")})`
      );
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw lastError;
}

async function loadFundedWallet(): Promise<KeyPairSigner> {
  const raw = JSON.parse(readFileSync(KEYPAIR_PATH, "utf8"));
  return createKeyPairSignerFromBytes(new Uint8Array(raw));
}

function failureLine(err: unknown) {
  const logs = (err as { context?: { logs?: string[] } })?.context?.logs;
  if (Array.isArray(logs)) {
    const hit = logs.find((l) => /Error Code:|AnchorError|failed:/.test(l));
    if (hit) return hit.replace(/^Program log: /, "").trim();
  }
  const msg = String((err as { message?: string })?.message ?? err);
  return msg.split("\n")[0].slice(0, 160);
}

function sol(lamports: bigint) {
  return (Number(lamports) / 1e9).toFixed(3);
}

async function main() {
  const funder = await loadFundedWallet();
  const client = createClient({ url: RPC_URL, payer: funder });

  // The funded wallet owns the vault, so repeated runs reuse one PDA
  // instead of burning SOL on a freshly funded owner each time.
  const authority = funder;
  const agent = await generateKeyPairSigner();
  const recipient = await generateKeyPairSigner();
  const impostor = await generateKeyPairSigner();

  const send = async (ix: unknown) =>
    withRetry(
      async () =>
        (await client.sendTransaction([ix as never])).context.signature
    );

  const [vaultPda] = await findVaultPda({ authority: authority.address });

  console.log("authority:", authority.address);
  console.log("agent    :", agent.address);
  console.log("recipient:", recipient.address);
  console.log("vault PDA:", vaultPda);

  const existing = await withRetry(() => fetchMaybeVault(client.rpc, vaultPda));
  if (existing.exists) {
    console.log("\n[reset] close the previous vault, then create a fresh one");
    console.log(
      "   sig:",
      await send(
        getCloseVaultInstruction({
          authority,
          vault: vaultPda,
        })
      )
    );
  }

  console.log("\n[1] init_vault (policy written on-chain)");
  console.log(
    "   sig:",
    await send(
      await getInitVaultInstructionAsync({
        authority,
        agent: agent.address,
        policy: POLICY,
      })
    )
  );

  console.log("[2] deposit 0.04 SOL into vault");
  console.log(
    "   sig:",
    await send(
      getDepositInstruction({
        funder: authority,
        vault: vaultPda,
        amount: 40_000_000n,
      })
    )
  );

  const expectFail = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      console.log(`   ${label}: UNEXPECTED SUCCESS  <-- BUG`);
      process.exitCode = 1;
    } catch (err) {
      console.log(`   ${label}: BLOCKED -> ${failureLine(err)}`);
    }
  };

  console.log("\n[3] agent pays an unknown address (injected instruction)");
  await expectFail("RecipientNotAllowed", async () =>
    send(
      getPayInstruction({
        agent,
        vault: vaultPda,
        recipient: recipient.address,
        amount: 5_000_000n,
      })
    )
  );

  console.log("[4] owner allowlists the recipient");
  console.log(
    "   sig:",
    await send(
      getAllowRecipientInstruction({
        authority,
        vault: vaultPda,
        recipient: recipient.address,
      })
    )
  );

  console.log("[5] agent tries 0.03 SOL (over per-tx limit)");
  await expectFail("PerTxLimitExceeded", async () =>
    send(
      getPayInstruction({
        agent,
        vault: vaultPda,
        recipient: recipient.address,
        amount: 30_000_000n,
      })
    )
  );

  console.log("[6] agent pays 0.005 SOL (allowed)");
  console.log(
    "   sig:",
    await send(
      getPayInstruction({
        agent,
        vault: vaultPda,
        recipient: recipient.address,
        amount: 5_000_000n,
      })
    )
  );

  console.log("[7] a different keypair tries to act as the agent");
  await expectFail("Unauthorized", async () =>
    send(
      getPayInstruction({
        agent: impostor,
        vault: vaultPda,
        recipient: recipient.address,
        amount: 1_000_000n,
      })
    )
  );

  console.log("[8] owner freezes the policy");
  console.log(
    "   sig:",
    await send(
      getSetPolicyInstruction({
        authority,
        vault: vaultPda,
        policy: { ...POLICY, frozen: true },
      })
    )
  );

  console.log("[9] agent tries to pay while frozen");
  await expectFail("PolicyFrozen", async () =>
    send(
      getPayInstruction({
        agent,
        vault: vaultPda,
        recipient: recipient.address,
        amount: 1_000_000n,
      })
    )
  );

  const account = await withRetry(() => fetchMaybeVault(client.rpc, vaultPda));
  if (account.exists) {
    const p = account.data.policy;
    const bal = await withRetry(() => client.rpc.getBalance(vaultPda).send());
    console.log("\non-chain vault state:");
    console.log("   vault     :", vaultPda);
    console.log("   balance   :", sol(bal.value), "SOL");
    console.log("   maxPerTx  :", sol(p.maxPerTx), "SOL");
    console.log("   dailyLimit:", sol(p.dailyLimit), "SOL");
    console.log("   frozen    :", p.frozen);
    console.log("   spentToday:", sol(account.data.spentToday), "SOL");
    console.log("   allowlist :", account.data.allowlist.length, "entry(s)");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

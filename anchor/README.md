# Vault Program (Anchor)

The on-chain half of Agent Vault. For the product story, the demo flow and the web app, read the
[main README](../README.md) instead.

## Deployed program

| Item       | Value                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------- |
| Program ID | `6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3`                                                  |
| Cluster    | devnet                                                                                          |
| Vault PDA  | `[b"vault", authority]` under this program                                                      |
| Explorer   | https://explorer.solana.com/address/6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3?cluster=devnet |

## What it stores

One `Vault` account per authority, holding `authority`, `agent`, `policy`, `spent_today`, `last_day`,
`bump`, and an allowlist of at most **8** addresses. `VAULT_SPACE` is derived from those fields, so
changing the allowlist cap changes the account size and requires re-creating existing vaults.

`Policy` is four fields: `max_per_tx`, `daily_limit`, `allowlist_only`, `frozen`.

## Instructions

| Instruction                   | Signer    | Purpose                                |
| ----------------------------- | --------- | -------------------------------------- |
| `init_vault(agent, policy)`   | authority | create the vault PDA with its policy   |
| `set_policy(policy)`          | authority | change limits or freeze/unfreeze       |
| `set_agent(agent)`            | authority | point the vault at a different agent   |
| `allow_recipient(recipient)`  | authority | add to the allowlist (max 8)           |
| `revoke_recipient(recipient)` | authority | remove from the allowlist              |
| `deposit(amount)`             | anyone    | fund the vault                         |
| `pay(amount)`                 | agent     | the only way the agent moves funds     |
| `close_vault()`               | authority | close the account, return the lamports |

`pay` checks, in this order: not frozen → amount > 0 → per-tx limit → daily limit (reset on a new UTC
day) → allowlist → balance above the rent-exempt minimum. It then moves lamports directly, because the
System Program refuses a CPI transfer from an account that carries data.

Error codes 6000–6008 are part of the interface: `PolicyFrozen`, `PerTxLimitExceeded`,
`DailyLimitExceeded`, `RecipientNotAllowed`, `Unauthorized`, `InsufficientFunds`, `InvalidAmount`,
`AllowlistFull`, `AlreadyAllowed`.

## Tests

Eight LiteSVM tests run against the compiled program with no RPC, wallet or SOL:

```bash
npm run anchor-test     # from the repo root: builds, then runs cargo test
```

Running `cargo test` directly on a fresh clone fails: `tests.rs` loads `target/deploy/vault.so` via
`include_bytes!`, and `anchor/target/` is not committed. Build first.

## Rebuild and redeploy

Requires Rust, the Solana CLI and the Anchor CLI.

```bash
cd anchor
anchor build
anchor program deploy --provider.cluster devnet
cd ..
npm run codama:js      # regenerate app/generated/vault from the new IDL
```

If you deploy under a new program ID, update `declare_id!` in `programs/vault/src/lib.rs` and the
`[programs.devnet]` entry in `Anchor.toml` first. The UI also hardcodes the program ID in
`app/page.tsx`, so update that too.

Generating a fresh keypair for your own deployment:

```bash
solana-keygen new -o target/deploy/vault-keypair.json
solana address -k target/deploy/vault-keypair.json
```

## Warning

This program has not been audited. It is a hackathon demo deployed on devnet. Do not use it to hold
funds you are not prepared to lose.

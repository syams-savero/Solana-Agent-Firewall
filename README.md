# Agent Vault

> **Status: hackathon demo. Devnet only. Not audited.** Do not put real funds in it.
> MIT licensed — see [LICENSE](./LICENSE).

An AI agent holds its own Solana wallet and pays on its own. What it may spend is not a line in a
prompt — it is a policy account enforced by an on-chain program. When the agent asks for more than
the policy allows, the transfer fails before any funds move, and the failure is permanent on-chain.

Built for the Dev3pack hackathon, Solana global tracks.

## Quick start

```bash
git clone https://github.com/syams-savero/Solana-Agent-Firewall.git
cd Solana-Agent-Firewall
npm install
npm run dev
```

Open http://localhost:3000 and switch to devnet.

**No API key is required.** Without one the app still runs: a deterministic parser reads simple rules
like "max 0.01 SOL per transaction, 0.05 SOL per day". For free-form sentences, copy the env template
and add a Gemini key:

```bash
cp .env.example .env.local   # then set GUARDIAN_API_KEY
```

You will need a browser wallet with a little devnet SOL — https://faucet.solana.com.

## Requirements

| Tool                              | Needed for                            |
| --------------------------------- | ------------------------------------- |
| Node.js 20+ and npm 10+           | running the web app                   |
| A Solana wallet (Wallet Standard) | signing owner transactions in the UI  |
| Rust, Solana CLI, Anchor CLI      | rebuilding or redeploying the program |

The web app alone does not need Rust or the Solana CLI — the generated client in `app/generated/vault`
is committed.

## Submission

- **Track:** Best App Overall
- **Live demo:** _TBD_
- **Demo video (< 3 min):** _TBD_
- **Program (devnet):** `6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3`
- **Source:** https://github.com/syams-savero/Solana-Agent-Firewall

## The problem

Agents are being given money. The spending limit is almost always a sentence in a system prompt.
Prompts can be overridden by injected text, and even when they are not, a prompt is not an
enforcement mechanism: there is no evidence, no audit trail, and no guarantee about what happens
when the model is wrong. A prompt is a suggestion to a model. It is not a limit.

## The claim

Money held by this vault cannot leave it in a way the on-chain policy forbids, regardless of what
the agent was instructed to do. That is narrower than "we secure your agent", and it is testable:

- the policy lives in a program account, readable by anyone,
- the checks run inside the program, in a fixed order, before lamports move,
- a violating transfer returns a named error and is recorded as a failed transaction.

## How it works

```
owner wallet ──► init_vault / set_policy / allow_recipient / deposit
                        │
                        ▼
              ┌───────────────────────┐
              │  Vault PDA            │  authority, agent, policy,
              │  seeds: ["vault",     │  spent_today, allowlist
              │          authority]   │
              └───────────┬───────────┘
                          │  pay(amount, recipient)
        agent keypair ────┘
                          ▼
        frozen → per-tx limit → daily limit → allowlist → balance
                          │
              pass ──► lamports move
              fail ──► named error, nothing moves
```

The owner and the agent are **different keypairs**. The agent signs and pays its own transaction
fee, so no owner approval is involved in a payment. The owner only writes policy and funds the
vault.

## Why Solana

- **Per-payment fees are negligible**, so an agent paying a fraction of a cent for a single
  transaction is economically sensible. On a chain with meaningful fees, the guardrail would cost
  more than the payment it protects.
- **Fast finality** means the agent can act and retry immediately instead of waiting out a long
  confirmation window.
- **Accounts are publicly readable**, so the policy that governs an agent can be inspected by anyone
  without trusting this app or its operator.
- **One program, one account per owner.** There is no indexer, database, or backend state to keep in
  sync — the chain is the source of truth.

## Deployed program

| Item             | Value                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Program ID       | `6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3`                                                  |
| Cluster          | devnet                                                                                          |
| Vault PDA        | `[b"vault", authority]` under the program                                                       |
| Program explorer | https://explorer.solana.com/address/6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3?cluster=devnet |

The TypeScript client in `app/generated/vault` is generated by Codama from this program's own IDL —
not hand-written, and not the template's example program.

## Instructions

| Instruction                   | Signer    | Purpose                               |
| ----------------------------- | --------- | ------------------------------------- |
| `init_vault(agent, policy)`   | authority | create the vault PDA with its policy  |
| `set_policy(policy)`          | authority | change limits or freeze/unfreeze      |
| `set_agent(agent)`            | authority | rotate the agent key                  |
| `allow_recipient(recipient)`  | authority | add to the on-chain allowlist (max 8) |
| `revoke_recipient(recipient)` | authority | remove from the allowlist             |
| `deposit(amount)`             | anyone    | fund the vault                        |
| `pay(amount)`                 | agent     | the only way the agent can move funds |
| `close_vault()`               | authority | return rent and remaining lamports    |

`close_vault` is the owner taking the vault down, not a payment. The claim this project makes is
narrower: **the agent** cannot move funds outside the policy while the vault exists.

Errors are part of the product surface, because the demo leans on them:
`PolicyFrozen`, `PerTxLimitExceeded`, `DailyLimitExceeded`, `RecipientNotAllowed`,
`Unauthorized`, `InsufficientFunds`, `InvalidAmount`, `AllowlistFull`, `AlreadyAllowed`.

## The demo flow

Connect a wallet with a little devnet SOL. The page is a single numbered flow.

**1 · Set the spending rule.** The form shows the four fields the program actually stores:
`max per transaction`, `allowlist only`, `frozen`, and (under _Advanced_) the `daily allowance`.
Type any amounts you like — nothing is hardcoded. Describing the rule in a sentence is an optional
shortcut that fills the same form. **The form is what gets signed, not the sentence.**

**2 · Create the vault, then fund it.** Press **Create vault and deposit** — it writes the policy
on-chain and puts SOL into the vault, which is the money the agent may spend. Then approve the address
the agent is allowed to pay (or press **Use demo address**). With `allowlist only` on, the program
refuses every other destination.

**3 · Give the agent its own budget.** Generate the agent keypair and fund it with 0.005 SOL. This is
only its network-fee budget; it never holds the owner key, and the money it spends comes from the
vault.

**4 · Tell the agent to pay.** Type an instruction such as `pay 0.002 SOL to <address>`. The agent
decides, signs and submits on its own. Then try:

- `pay 0.05 SOL to <address>` → refused with `PerTxLimitExceeded`
- `pay 0.002 SOL to <a new address>` → refused with `RecipientNotAllowed`, and the console offers
  an **Owner: allowlist …** button so the demo is not a dead end

Those refusals are the point: the _agent_ attempted the payment and the _program_ refused it. Neither
the UI nor the prompt stopped it.

**Reset demo** (under _Advanced_) closes the vault and creates a fresh one with a zero spend counter
and an empty allowlist, so the demo can be run again from scratch.

Note that "buying something" here means **paying SOL to an address**. The program moves native SOL; it
does not swap tokens. Do not claim more than that.

### What the agent can and cannot do

The agent holds its own keypair and pays its own fees. It can only call `pay`, and only to allowlisted
addresses within the policy. It cannot change the policy, add recipients, rotate itself, or close the
vault — those all require the owner's signature on-chain.

### Rule compilation

`/api/compile` turns plain language into the policy object using Gemini
(`generativelanguage.googleapis.com`, free tier). Configure it with environment variables:

| Variable            | Default                                                        | Notes                                                    |
| ------------------- | -------------------------------------------------------------- | -------------------------------------------------------- |
| `GUARDIAN_PROVIDER` | `gemini`                                                       | `gemini`, or `openai` for any OpenAI-compatible endpoint |
| `GUARDIAN_API_KEY`  | —                                                              | comma-separated list; keys are tried in order            |
| `GUARDIAN_MODEL`    | `gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash` | comma-separated, tried in order                          |
| `GUARDIAN_API_URL`  | Gemini v1beta / Command Code                                   | override the endpoint                                    |

Design decisions worth knowing:

- **Thinking is disabled where possible.** Without it the free tier can spend a minute reasoning
  about a four-field extraction; with it, a compile takes about a second. `gemini-3.5-flash-lite`
  rejects an explicit budget outright, so the route retries without the field when it sees
  `INVALID_ARGUMENT` — otherwise that model would fail on every call.
- **`gemini-3.5-flash-lite` leads.** It is the best balance measured here: correct on rules,
  refusals and freeze, in 0.8–2s.
- **Two keys, several models, one 12-second deadline.** Free-tier Gemini returns 503 under load, so
  the route rotates keys and models but never runs past the deadline.
- **A non-rule is refused, not guessed.** "transfer 0.5 SOL to my friend" is an instruction to move
  money, not a policy; it returns 422 with a reason. So does small talk.
- **The parser is a real fallback.** If every model attempt fails, the deterministic parser answers
  and the UI labels the result `fallback parser`. A rule it cannot read is refused.
- **A frozen rule is complete.** The model returns zero limits alongside `frozen: true`; the route
  normalises that to neutral limits so the UI has something coherent to display.
- **Booleans are validated, never defaulted.** If the model omits or mistypes `frozen` or
  `allowlist_only`, the reply is rejected. Defaulting a safety control is how a frozen vault silently
  becomes unfrozen.
- **A failed compile drops the previous policy.** Otherwise the owner could sign an old policy while
  looking at a new sentence.

### Agent commands

`/api/agent/command` turns a free-form instruction into one payment for the agent to sign. It only
_proposes_: the vault program still checks the per-tx limit, the daily allowance, the allowlist, the
freeze flag and the balance.

The route refuses rather than guesses:

- no base58 address in the instruction → `refuse`
- no explicit amount → `refuse`
- anything that is not a payment (freeze, policy change, small talk) → `refuse`
- a model reply with an invalid address or a non-finite amount → `422`, nothing is sent

Without a model key it falls back to a deterministic parser that only acts when both an address and an
amount appear literally in the text.

The agent key lives in the browser (`localStorage`) for this demo. That is not production custody.

## Verify the enforcement yourself

```bash
npm run anchor-test    # builds the program, then runs 8 tests, no network
```

Do not start with `cd anchor && cargo test` on a fresh clone: the tests load
`anchor/target/deploy/vault.so` via `include_bytes!`, and `anchor/target/` is not committed. Build
first (as above), or the test target fails to compile.

These run against the real compiled program inside LiteSVM, so they are deterministic and need no
RPC, wallet or SOL. They assert each rule independently:

| Test                                 | Asserts                                           |
| ------------------------------------ | ------------------------------------------------- |
| `agent_pays_within_policy`           | a payment inside the policy succeeds              |
| `unknown_recipient_is_rejected`      | a recipient outside the allowlist is refused      |
| `per_transaction_limit_is_rejected`  | one lamport over the per-tx limit is refused      |
| `daily_limit_is_rejected`            | the daily allowance cannot be exceeded in steps   |
| `a_different_signer_cannot_pay`      | only the registered agent key may pay             |
| `frozen_policy_blocks_everything`    | a frozen policy blocks every payment              |
| `unfreezing_restores_payments`       | payments resume after unfreezing                  |
| `vault_cannot_be_drained_below_rent` | repeated maximum payments cannot reap the account |

There is also a devnet smoke test that walks part of the same flow with real transactions:

```bash
npm run verify:onchain
```

It prints the signature of every step. It covers init, deposit, an unknown recipient, allowlisting,
the per-tx limit, a successful payment, a wrong signer, freeze, and a payment while frozen. It does
**not** cover the daily limit, insufficient funds, allowlist-full, `set_agent` or `revoke_recipient` —
the LiteSVM tests above are the broader check.

Note that the public devnet RPC rate-limits hard, so the script retries with backoff. It also closes
any existing vault owned by the keypair in `~/.config/solana/id.json`, so do not point it at a wallet
whose vault you want to keep.

## Rebuild the program

Requires Rust, the Solana CLI and the Anchor CLI.

```bash
cd anchor
anchor build
anchor program deploy --provider.cluster devnet
cd ..
npm run codama:js      # regenerate app/generated/vault from the new IDL
```

Note for future changes: the vault is a program-owned account that holds data, so the System Program
refuses a CPI transfer from it ("`from` must not carry data"). `pay` moves lamports directly instead.

## Security

This is a hackathon demo. Read this before pointing it at anything valuable.

- **Not audited.** No third-party review has been done. Treat the program as experimental.
- **Devnet only.** The documented deployment is devnet. There is no per-cluster program registry, so
  selecting another cluster in the UI points at the same program ID.
- **The agent key lives in `localStorage`.** A script on the same origin, or an XSS, can read it.
  That is acceptable for a demo, not for custody. Any production version needs a signer that is not
  extractable from the browser.
- **The allowlist caps at 8 addresses**, hardcoded in `VAULT_SPACE`. Raising it needs a program
  change and a redeploy, and existing vaults would have to be re-created.
- **Only native SOL moves.** There is no SPL token support and no DEX integration. "Buying something"
  in the demo means paying SOL to an address; it is not a swap.
- **The owner can close the vault** and take every remaining lamport via `close_vault`. That is the
  authority's right, not a bug — the policy constrains the _agent_, not the owner.
- **`allowlist only = no` removes the main protection.** With it off, a hijacked agent can pay any
  address within the limits instead of only the addresses you approved.

If you find something that could put funds at risk, please report it privately rather than opening a
public issue.

## What this is not

- It governs **only funds inside the vault**. It cannot freeze an arbitrary wallet.
- It does **not** audit or sandbox the agent's model. It constrains what the agent can do with money,
  which is the part that needs a hard guarantee.
- The allowlist is capped at 8 entries; it is not designed for large counterparty sets.
- Keys are stored in the browser for the demo. That is not production custody.

## Layout

```
anchor/programs/vault/src/lib.rs    the program (policy + enforcement)
anchor/programs/vault/src/tests.rs  the 8 LiteSVM tests
app/generated/vault/                Codama client generated from the program's IDL
app/api/compile/route.ts            plain language -> policy
app/api/agent/command/route.ts      plain language -> one payment
app/lib/guardian/                   policy types, parser fallback, model access, agent client
app/components/guardian/            policy form, vault panel, agent panel, agent console
scripts/e2e.ts                      devnet smoke test
```

## License

[MIT](./LICENSE) © 2026 syams-savero

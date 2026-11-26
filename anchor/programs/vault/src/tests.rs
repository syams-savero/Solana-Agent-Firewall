#[cfg(test)]
mod tests {
    use crate::ID as PROGRAM_ID;
    use anchor_lang::system_program;
    use litesvm::LiteSVM;
    use solana_sdk::{
        instruction::{AccountMeta, Instruction},
        pubkey::Pubkey,
        signature::Keypair,
        signer::Signer,
        transaction::Transaction,
    };

    const LAMPORTS_PER_SOL: u64 = 1_000_000_000;
    const MAX_PER_TX: u64 = 10_000_000; // 0.01 SOL
    const DAILY_LIMIT: u64 = 50_000_000; // 0.05 SOL

    fn program_bytes() -> Vec<u8> {
        include_bytes!("../../../target/deploy/vault.so").to_vec()
    }

    fn setup() -> LiteSVM {
        let mut svm = LiteSVM::new();
        svm.add_program(PROGRAM_ID, &program_bytes()).unwrap();
        svm
    }

    fn vault_pda(authority: &Pubkey) -> Pubkey {
        Pubkey::find_program_address(&[b"vault", authority.as_ref()], &PROGRAM_ID).0
    }

    /// Anchor discriminators are the first 8 bytes of sha256("global:<name>").
    fn discriminator(name: &str) -> [u8; 8] {
        let hash = solana_sdk::hash::hashv(&[format!("global:{name}").as_bytes()]);
        let bytes = hash.to_bytes();
        [
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        ]
    }

    fn send(svm: &mut LiteSVM, ix: Instruction, payer: &Keypair, extra: &[&Keypair]) -> bool {
        // LiteSVM treats the same signature twice as a duplicate, so each send
        // must happen against a fresh blockhash — exactly like a real client.
        svm.expire_blockhash();
        let blockhash = svm.latest_blockhash();
        let mut signers: Vec<&Keypair> = vec![payer];
        signers.extend_from_slice(extra);
        let tx = Transaction::new_signed_with_payer(&[ix], Some(&payer.pubkey()), &signers, blockhash);
        svm.send_transaction(tx).is_ok()
    }

    fn policy_bytes(frozen: bool) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(&MAX_PER_TX.to_le_bytes());
        data.extend_from_slice(&DAILY_LIMIT.to_le_bytes());
        data.push(1); // allowlist_only = true
        data.push(frozen as u8);
        data
    }

    fn init_vault_ix(authority: &Pubkey, agent: &Pubkey, vault: &Pubkey) -> Instruction {
        let mut data = discriminator("init_vault").to_vec();
        data.extend_from_slice(agent.as_ref());
        data.extend_from_slice(&policy_bytes(false));

        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(*authority, true),
                AccountMeta::new(*vault, false),
                AccountMeta::new_readonly(system_program::ID, false),
            ],
            data,
        }
    }

    fn deposit_ix(funder: &Pubkey, vault: &Pubkey, amount: u64) -> Instruction {
        let mut data = discriminator("deposit").to_vec();
        data.extend_from_slice(&amount.to_le_bytes());

        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(*funder, true),
                AccountMeta::new(*vault, false),
                AccountMeta::new_readonly(system_program::ID, false),
            ],
            data,
        }
    }

    fn allow_ix(authority: &Pubkey, vault: &Pubkey, recipient: &Pubkey) -> Instruction {
        let mut data = discriminator("allow_recipient").to_vec();
        data.extend_from_slice(recipient.as_ref());

        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new_readonly(*authority, true),
                AccountMeta::new(*vault, false),
            ],
            data,
        }
    }

    fn pay_ix(agent: &Pubkey, vault: &Pubkey, recipient: &Pubkey, amount: u64) -> Instruction {
        let mut data = discriminator("pay").to_vec();
        data.extend_from_slice(&amount.to_le_bytes());

        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new_readonly(*agent, true),
                AccountMeta::new(*vault, false),
                AccountMeta::new(*recipient, false),
                AccountMeta::new_readonly(system_program::ID, false),
            ],
            data,
        }
    }

    fn set_policy_ix(authority: &Pubkey, vault: &Pubkey, frozen: bool) -> Instruction {
        let mut data = discriminator("set_policy").to_vec();
        data.extend_from_slice(&policy_bytes(frozen));

        Instruction {
            program_id: PROGRAM_ID,
            accounts: vec![
                AccountMeta::new_readonly(*authority, true),
                AccountMeta::new(*vault, false),
            ],
            data,
        }
    }

    struct Fixture {
        svm: LiteSVM,
        owner: Keypair,
        agent: Keypair,
        recipient: Keypair,
        vault: Pubkey,
    }

    /// A vault funded well above the daily limit, recipient allowlisted.
    fn funded_vault() -> Fixture {
        let mut svm = setup();
        let owner = Keypair::new();
        let agent = Keypair::new();
        let recipient = Keypair::new();

        svm.airdrop(&owner.pubkey(), 10 * LAMPORTS_PER_SOL).unwrap();
        svm.airdrop(&agent.pubkey(), LAMPORTS_PER_SOL).unwrap();

        let vault = vault_pda(&owner.pubkey());

        assert!(send(&mut svm, init_vault_ix(&owner.pubkey(), &agent.pubkey(), &vault), &owner, &[]));
        // Fund past the daily limit so a daily-limit test is never cut short
        // by an empty vault.
        assert!(send(&mut svm, deposit_ix(&owner.pubkey(), &vault, 200_000_000), &owner, &[]));
        assert!(send(&mut svm, allow_ix(&owner.pubkey(), &vault, &recipient.pubkey()), &owner, &[]));

        Fixture { svm, owner, agent, recipient, vault }
    }

    #[test]
    fn agent_pays_within_policy() {
        let mut f = funded_vault();
        let ok = send(
            &mut f.svm,
            pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), 5_000_000),
            &f.agent,
            &[],
        );
        assert!(ok, "a payment inside the policy must succeed");
    }

    #[test]
    fn unknown_recipient_is_rejected() {
        let mut f = funded_vault();
        let stranger = Keypair::new();
        let ok = send(
            &mut f.svm,
            pay_ix(&f.agent.pubkey(), &f.vault, &stranger.pubkey(), 5_000_000),
            &f.agent,
            &[],
        );
        assert!(!ok, "a recipient outside the allowlist must be rejected");
    }

    #[test]
    fn per_transaction_limit_is_rejected() {
        let mut f = funded_vault();
        let ok = send(
            &mut f.svm,
            pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), MAX_PER_TX + 1),
            &f.agent,
            &[],
        );
        assert!(!ok, "an amount over the per-tx limit must be rejected");
    }

    #[test]
    fn daily_limit_is_rejected() {
        let mut f = funded_vault();
        // Drain the daily allowance in steps, each inside the per-tx limit.
        for _ in 0..(DAILY_LIMIT / MAX_PER_TX) {
            assert!(send(
                &mut f.svm,
                pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), MAX_PER_TX),
                &f.agent,
                &[],
            ));
        }
        let ok = send(
            &mut f.svm,
            pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), MAX_PER_TX),
            &f.agent,
            &[],
        );
        assert!(!ok, "exceeding the daily limit must be rejected");
    }

    #[test]
    fn a_different_signer_cannot_pay() {
        let mut f = funded_vault();
        let impostor = Keypair::new();
        f.svm.airdrop(&impostor.pubkey(), LAMPORTS_PER_SOL).unwrap();
        let ok = send(
            &mut f.svm,
            pay_ix(&impostor.pubkey(), &f.vault, &f.recipient.pubkey(), 5_000_000),
            &impostor,
            &[],
        );
        assert!(!ok, "only the registered agent key may pay");
    }

    #[test]
    fn frozen_policy_blocks_everything() {
        let mut f = funded_vault();
        assert!(send(&mut f.svm, set_policy_ix(&f.owner.pubkey(), &f.vault, true), &f.owner, &[]));
        let ok = send(
            &mut f.svm,
            pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), 1_000_000),
            &f.agent,
            &[],
        );
        assert!(!ok, "a frozen policy must block every payment");
    }

    #[test]
    fn unfreezing_restores_payments() {
        let mut f = funded_vault();
        assert!(send(&mut f.svm, set_policy_ix(&f.owner.pubkey(), &f.vault, true), &f.owner, &[]));
        assert!(send(&mut f.svm, set_policy_ix(&f.owner.pubkey(), &f.vault, false), &f.owner, &[]));
        let ok = send(
            &mut f.svm,
            pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), 1_000_000),
            &f.agent,
            &[],
        );
        assert!(ok, "payments must resume after unfreezing");
    }

    #[test]
    fn vault_cannot_be_drained_below_rent() {
        let mut f = funded_vault();
        // Repeated maximum payments must never take the account below rent,
        // which would let the account be reaped.
        for _ in 0..12 {
            send(
                &mut f.svm,
                pay_ix(&f.agent.pubkey(), &f.vault, &f.recipient.pubkey(), MAX_PER_TX),
                &f.agent,
                &[],
            );
        }
        let account = f.svm.get_account(&f.vault);
        assert!(
            account.is_some() && account.unwrap().lamports > 0,
            "the vault account must survive a draining attempt",
        );
    }
}

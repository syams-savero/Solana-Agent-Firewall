use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

#[cfg(test)]
mod tests;

declare_id!("6WSqjQcJnULVVykzVUDF3xNTrFhEqLq1BJjojWupWbP3");

pub const MAX_ALLOW: usize = 8;
pub const VAULT_SPACE: usize =
    8 + 32 + 32 + Policy::INIT_SPACE + 8 + 8 + 1 + 4 + (32 * MAX_ALLOW);

#[program]
pub mod vault {
    use super::*;

    pub fn init_vault(ctx: Context<InitVault>, agent: Pubkey, policy: Policy) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.authority = ctx.accounts.authority.key();
        vault.agent = agent;
        vault.policy = policy;
        vault.spent_today = 0;
        vault.last_day = clock_day()?;
        vault.allowlist = Vec::new();
        vault.bump = ctx.bumps.vault;
        Ok(())
    }

    pub fn set_policy(ctx: Context<AuthorityAction>, policy: Policy) -> Result<()> {
        ctx.accounts.vault.policy = policy;
        Ok(())
    }

    pub fn set_agent(ctx: Context<AuthorityAction>, agent: Pubkey) -> Result<()> {
        ctx.accounts.vault.agent = agent;
        Ok(())
    }

    pub fn allow_recipient(ctx: Context<AuthorityAction>, recipient: Pubkey) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        require!(!vault.allowlist.contains(&recipient), VaultError::AlreadyAllowed);
        require!(vault.allowlist.len() < MAX_ALLOW, VaultError::AllowlistFull);
        vault.allowlist.push(recipient);
        Ok(())
    }

    pub fn revoke_recipient(ctx: Context<AuthorityAction>, recipient: Pubkey) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.allowlist.retain(|key| key != &recipient);
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::InvalidAmount);
        transfer(
            CpiContext::new(
                System::id(),
                Transfer {
                    from: ctx.accounts.funder.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            amount,
        )?;
        Ok(())
    }

    pub fn pay(ctx: Context<Pay>, amount: u64) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        let recipient = ctx.accounts.recipient.key();

        require!(!vault.policy.frozen, VaultError::PolicyFrozen);
        require!(amount > 0, VaultError::InvalidAmount);
        require!(amount <= vault.policy.max_per_tx, VaultError::PerTxLimitExceeded);

        let today = clock_day()?;
        if today != vault.last_day {
            vault.spent_today = 0;
            vault.last_day = today;
        }
        require!(
            vault.spent_today.saturating_add(amount) <= vault.policy.daily_limit,
            VaultError::DailyLimitExceeded
        );
        require!(
            !vault.policy.allowlist_only || vault.allowlist.contains(&recipient),
            VaultError::RecipientNotAllowed
        );

        let rent = Rent::get()?.minimum_balance(VAULT_SPACE);
        let available = vault.to_account_info().lamports().saturating_sub(rent);
        require!(amount <= available, VaultError::InsufficientFunds);

        // The vault is a program-owned account holding data, so the System
        // Program rejects a CPI transfer from it ("`from` must not carry
        // data"). Move lamports directly between the two accounts instead.
        let vault_info = vault.to_account_info();
        let recipient_info = ctx.accounts.recipient.to_account_info();
        **vault_info.try_borrow_mut_lamports()? = vault_info
            .lamports()
            .checked_sub(amount)
            .ok_or(VaultError::InsufficientFunds)?;
        **recipient_info.try_borrow_mut_lamports()? = recipient_info
            .lamports()
            .checked_add(amount)
            .ok_or(VaultError::InvalidAmount)?;

        vault.spent_today = vault.spent_today.saturating_add(amount);
        Ok(())
    }

    pub fn close_vault(ctx: Context<CloseVault>) -> Result<()> {
        Ok(())
    }
}

fn clock_day() -> Result<i64> {
    Ok(Clock::get()?.unix_timestamp / 86_400)
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub authority: Pubkey,
    pub agent: Pubkey,
    pub policy: Policy,
    pub spent_today: u64,
    pub last_day: i64,
    pub bump: u8,
    #[max_len(MAX_ALLOW)]
    pub allowlist: Vec<Pubkey>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default, InitSpace)]
pub struct Policy {
    pub max_per_tx: u64,
    pub daily_limit: u64,
    pub allowlist_only: bool,
    pub frozen: bool,
}

#[derive(Accounts)]
#[instruction(agent: Pubkey, policy: Policy)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = VAULT_SPACE,
        seeds = [b"vault", authority.key().as_ref()],
        bump,
    )]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AuthorityAction<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [b"vault", authority.key().as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::Unauthorized,
    )]
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut)]
    pub funder: Signer<'info>,
    #[account(
        mut,
        seeds = [b"vault", vault.authority.as_ref()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Pay<'info> {
    #[account(constraint = agent.key() == vault.agent @ VaultError::Unauthorized)]
    pub agent: Signer<'info>,
    #[account(
        mut,
        seeds = [b"vault", vault.authority.as_ref()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, Vault>,
    #[account(mut)]
    pub recipient: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        mut,
        close = authority,
        seeds = [b"vault", authority.key().as_ref()],
        bump = vault.bump,
        has_one = authority @ VaultError::Unauthorized,
    )]
    pub vault: Account<'info, Vault>,
}

#[error_code]
pub enum VaultError {
    #[msg("Vault policy is frozen")]
    PolicyFrozen,
    #[msg("Amount exceeds the per-transaction limit")]
    PerTxLimitExceeded,
    #[msg("Amount exceeds the remaining daily limit")]
    DailyLimitExceeded,
    #[msg("Recipient is not on the allowlist")]
    RecipientNotAllowed,
    #[msg("Signer is not authorised for this vault")]
    Unauthorized,
    #[msg("Vault does not hold enough SOL")]
    InsufficientFunds,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Allowlist is full")]
    AllowlistFull,
    #[msg("Recipient is already allowlisted")]
    AlreadyAllowed,
}

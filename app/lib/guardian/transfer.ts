import type { Address, Instruction, TransactionSigner } from "@solana/kit";

const SYSTEM_PROGRAM =
  "11111111111111111111111111111111" as Address<"11111111111111111111111111111111">;

/**
 * The installed @solana/kit build does not ship a system-transfer helper,
 * so the instruction is encoded directly: u32 discriminator 2, then the
 * u64 lamport amount in little-endian, per the System Program interface.
 */
export function buildSolTransfer(
  source: TransactionSigner,
  destination: Address,
  amount: bigint,
): Instruction {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, amount, true);

  return {
    programAddress: SYSTEM_PROGRAM,
    accounts: [
      { address: source.address, role: 3, signer: source },
      { address: destination, role: 1 },
    ],
    data,
  } as Instruction;
}

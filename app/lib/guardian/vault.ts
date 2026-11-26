"use client";

import useSWR from "swr";
import type { Address } from "@solana/kit";
import { useCluster } from "../../components/cluster-context";
import { useSolanaClient } from "../solana-client-context";
import { fetchMaybeVault, findVaultPda } from "../../generated/vault";
import type { GuardianPolicy } from "./policy";

export type VaultView = {
  address: Address;
  exists: boolean;
  balance: bigint;
  agent: Address | null;
  authority: Address | null;
  policy: GuardianPolicy | null;
  spentToday: bigint;
  allowlist: Address[];
};

export function useVault(owner?: Address) {
  const { cluster } = useCluster();
  const client = useSolanaClient();

  const { data, isLoading, mutate, error } = useSWR(
    owner ? (["vault", cluster, owner] as const) : null,
    async ([, , addr]) => {
      const [pda] = await findVaultPda({ authority: addr });
      const account = await fetchMaybeVault(client.rpc, pda);
      const balance = await client.rpc.getBalance(pda).send();

      if (!account.exists) {
        return {
          address: pda,
          exists: false,
          balance: balance.value,
          agent: null,
          authority: null,
          policy: null,
          spentToday: 0n,
          allowlist: [],
        } satisfies VaultView;
      }

      return {
        address: pda,
        exists: true,
        balance: balance.value,
        agent: account.data.agent,
        authority: account.data.authority,
        policy: account.data.policy as GuardianPolicy,
        spentToday: account.data.spentToday,
        allowlist: account.data.allowlist,
      } satisfies VaultView;
    },
    { refreshInterval: 15_000, revalidateOnFocus: true },
  );

  return { vault: data, isLoading, error, refresh: mutate };
}

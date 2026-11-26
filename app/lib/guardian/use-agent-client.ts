"use client";

import { useMemo } from "react";
import { createClient } from "@solana/kit-client-rpc";
import type { KeyPairSigner } from "@solana/kit";
import { useCluster } from "../../components/cluster-context";
import { getClusterUrl, getClusterWsConfig } from "../solana-client";

/**
 * The agent pays its own fees, so it signs and submits with its own keypair
 * instead of borrowing the owner's wallet session. That is what makes an
 * autonomous payment — and its rejection — believable in the demo.
 */
export function useAgentClient(agent: KeyPairSigner | null) {
  const { cluster } = useCluster();

  return useMemo(
    () =>
      agent
        ? createClient({
            url: getClusterUrl(cluster),
            rpcSubscriptionsConfig: getClusterWsConfig(cluster),
            payer: agent,
          })
        : null,
    [cluster, agent],
  );
}

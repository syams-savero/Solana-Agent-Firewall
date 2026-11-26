"use client";

import type { KeyPairSigner } from "@solana/kit";

const STORAGE_KEY = "guardian:agent-seed";

export function loadAgentSeed(): Uint8Array | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as number[];
    if (!Array.isArray(parsed) || parsed.length !== 32) return null;
    return new Uint8Array(parsed);
  } catch {
    return null;
  }
}

export async function createAgent(): Promise<KeyPairSigner> {
  const { createKeyPairFromPrivateKeyBytes, createSignerFromKeyPair } =
    await import("@solana/kit");
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const keyPair = await createKeyPairFromPrivateKeyBytes(seed);
  const signer = await createSignerFromKeyPair(keyPair);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(seed)));
  return signer;
}

export async function restoreAgent(seed: Uint8Array): Promise<KeyPairSigner> {
  const { createKeyPairFromPrivateKeyBytes, createSignerFromKeyPair } =
    await import("@solana/kit");
  const keyPair = await createKeyPairFromPrivateKeyBytes(seed);
  return createSignerFromKeyPair(keyPair);
}

export function clearAgent() {
  localStorage.removeItem(STORAGE_KEY);
}

// A fixed, obviously-not-ours address used as the payment target in the demo.
export const DEMO_RECIPIENT =
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" as const;

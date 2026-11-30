// Where the interface finds Midnight: the network, its indexer, the deployed
// Inkan contract and the ZK artifacts the page serves.
//
// SPDX-License-Identifier: Apache-2.0
//
// Preview is Midnight-hosted and needs no token. Its endpoints are the ones in
// the Midnight docs' environment reference (docs/guides/networks-and-environments.mdx).
// The indexer is named here rather than taken from the wallet: Lace's built-in
// default points at a proxy that answers 410 for Midnight
// (docs/guides/browser-dapp.mdx, "Building the providers from the wallet").

const env = (value: string | undefined, fallback: string): string =>
  value !== undefined && value.trim() !== '' ? value.trim() : fallback;

export const MIDNIGHT = {
  networkId: env(process.env.NEXT_PUBLIC_MIDNIGHT_NETWORK, 'preview'),
  indexer: env(
    process.env.NEXT_PUBLIC_MIDNIGHT_INDEXER,
    'https://indexer.preview.midnight.network/api/v4/graphql',
  ),
  indexerWS: env(
    process.env.NEXT_PUBLIC_MIDNIGHT_INDEXER_WS,
    'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
  ),
  /** The Inkan contract every page talks to. Written by the Preview deploy. */
  contractAddress: env(process.env.NEXT_PUBLIC_INKAN_CONTRACT, ''),
  /** Served from `public/zk/inkan`: `keys/`, `zkir/` and `compiler/` from the full compile. */
  zkBasePath: '/zk/inkan',
  /** The tJPY test token invoices are paid in. Written by the Preview deploy. */
  testYenAddress: env(process.env.NEXT_PUBLIC_TJPY_CONTRACT, ''),
  testYenZkBasePath: '/zk/tjpy',
} as const;

export const explorerTxUrl = (txHash: string): string =>
  `https://explorer.1am.xyz/tx/${txHash}?network=${MIDNIGHT.networkId}`;

export const explorerContractUrl = (address: string): string =>
  `https://explorer.1am.xyz/contract/${address}?network=${MIDNIGHT.networkId}`;

export const hasContract = (): boolean => /^[0-9a-f]{64}$/i.test(MIDNIGHT.contractAddress);

export const hasTestYen = (): boolean => /^[0-9a-f]{64}$/i.test(MIDNIGHT.testYenAddress);

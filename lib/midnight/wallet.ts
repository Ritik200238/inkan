// Finding and connecting a Midnight wallet through the DApp Connector API.
//
// SPDX-License-Identifier: Apache-2.0
//
// Every wallet adds an entry to `window.midnight` under a key it generates afresh
// on each page load, so a wallet is never looked up by key. It is identified by
// its `rdns` and `apiVersion` (docs/guides/browser-dapp.mdx, "Connecting to the
// wallet and setting the network"). Lace reports `io.lace.wallet`.

import type { ConnectedAPI, InitialAPI } from '@midnightntwrk/dapp-connector-api';

import { MIDNIGHT } from './config';

export type WalletChoice = Pick<InitialAPI, 'name' | 'icon' | 'rdns' | 'apiVersion'> & {
  readonly api: InitialAPI;
};

/** Wallets that implement version 4 of the connector, which ledger 9 needs. */
export const findWallets = (): WalletChoice[] => {
  if (typeof window === 'undefined') return [];
  const entries = Object.values((window as unknown as { midnight?: Record<string, InitialAPI> }).midnight ?? {});
  return entries
    .filter((w) => typeof w?.connect === 'function' && typeof w.apiVersion === 'string' && w.apiVersion.startsWith('4.'))
    .map((api) => ({ name: api.name, icon: api.icon, rdns: api.rdns, apiVersion: api.apiVersion, api }));
};

/**
 * Two wallets that report the same or a similar `rdns` may be one impersonating
 * the other. The connector specification asks the page to warn about it.
 */
export const lookalikes = (wallets: WalletChoice[]): string[] => {
  const seen = new Map<string, number>();
  for (const w of wallets) seen.set(w.rdns, (seen.get(w.rdns) ?? 0) + 1);
  return [...seen.entries()].filter(([, n]) => n > 1).map(([rdns]) => rdns);
};

export class WalletNetworkMismatch extends Error {
  constructor(readonly expected: string, readonly actual: string | undefined) {
    super(`The wallet is on ${actual ?? 'no network'}, and Inkan runs on ${expected}. Switch the network in the wallet's settings.`);
    this.name = 'WalletNetworkMismatch';
  }
}

/** Connect, and refuse a wallet that is not on the network Inkan is deployed to. */
export const connectWallet = async (choice: WalletChoice): Promise<ConnectedAPI> => {
  const api = await choice.api.connect(MIDNIGHT.networkId);
  const status = await api.getConnectionStatus();
  if (status.status !== 'connected' || status.networkId !== MIDNIGHT.networkId) {
    throw new WalletNetworkMismatch(
      MIDNIGHT.networkId,
      status.status === 'connected' ? status.networkId : undefined,
    );
  }
  return api;
};

/**
 * A wallet error carries `type: 'DAppConnectorAPIError'` and a `reason`. It is not
 * an instance of a class the page can import, so it is recognised by shape.
 */
export const describeWalletError = (error: unknown): string => {
  const e = error as { type?: string; reason?: string; message?: string; name?: string };
  if (e?.type === 'DAppConnectorAPIError' && e.reason) return e.reason;
  return e?.message || e?.name || String(error);
};

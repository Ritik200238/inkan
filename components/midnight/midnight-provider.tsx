'use client';

// Holds the Midnight connection for every page: which wallets are installed, the
// connected wallet, and the unlocked session that can act on the contract.
//
// SPDX-License-Identifier: Apache-2.0
//
// Midnight.js, the ledger and the compiled contract are WebAssembly and large, so
// they load only when a page first needs them, not with the app shell.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConnectedAPI } from '@midnightntwrk/dapp-connector-api';

import { connectWallet, describeWalletError, findWallets, type WalletChoice } from '@/lib/midnight/wallet';
import type { Session } from '@/lib/midnight/inkan';

const loadInkan = () => import('@/lib/midnight/inkan');

type Phase = 'idle' | 'connecting' | 'connected' | 'unlocking' | 'ready';

type MidnightContextValue = {
  readonly wallets: WalletChoice[];
  readonly phase: Phase;
  readonly address: string | null;
  readonly session: Session | null;
  readonly partyKey: string | null;
  readonly error: string | null;
  connect(choice?: WalletChoice): Promise<void>;
  unlock(password: string): Promise<void>;
  disconnect(): void;
  /** Re-read the session's private state after a call changed it. */
  refresh(): void;
  readonly version: number;
};

const MidnightContext = createContext<MidnightContextValue | null>(null);

export function MidnightProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<WalletChoice[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [address, setAddress] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [partyKey, setPartyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const api = useRef<ConnectedAPI | null>(null);

  // Wallet extensions inject `window.midnight` after the page starts, so look
  // again for a few seconds rather than once.
  useEffect(() => {
    let tries = 0;
    const look = () => {
      const found = findWallets();
      setWallets(found);
      if (found.length === 0 && tries++ < 10) timer = window.setTimeout(look, 500);
    };
    let timer = window.setTimeout(look, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const connect = useCallback(
    async (choice?: WalletChoice) => {
      setError(null);
      const target = choice ?? findWallets()[0];
      if (!target) {
        setError('no-wallet');
        return;
      }
      setPhase('connecting');
      try {
        api.current = await connectWallet(target);
        const { unshieldedAddress } = await api.current.getUnshieldedAddress();
        setAddress(unshieldedAddress);
        setPhase('connected');
      } catch (e) {
        setError(describeWalletError(e));
        setPhase('idle');
      }
    },
    [],
  );

  const unlock = useCallback(async (password: string) => {
    if (api.current === null) return;
    setError(null);
    setPhase('unlocking');
    try {
      const inkan = await loadInkan();
      const s = await inkan.openSession(api.current, password);
      setSession(s);
      setPartyKey(inkan.myPartyKey(s));
      setPhase('ready');
    } catch (e) {
      setError(describeWalletError(e));
      setPhase('connected');
    }
  }, []);

  const disconnect = useCallback(() => {
    api.current = null;
    setSession(null);
    setPartyKey(null);
    setAddress(null);
    setPhase('idle');
  }, []);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const value = useMemo<MidnightContextValue>(
    () => ({ wallets, phase, address, session, partyKey, error, connect, unlock, disconnect, refresh, version }),
    [wallets, phase, address, session, partyKey, error, connect, unlock, disconnect, refresh, version],
  );

  return <MidnightContext.Provider value={value}>{children}</MidnightContext.Provider>;
}

export function useMidnight(): MidnightContextValue {
  const value = useContext(MidnightContext);
  if (value === null) throw new Error('useMidnight must be used inside <MidnightProvider>');
  return value;
}

export { loadInkan };

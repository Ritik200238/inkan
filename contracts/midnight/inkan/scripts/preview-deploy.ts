// Deploy Inkan and the tJPY test token to Midnight Preview, then run the flow.
//
// SPDX-License-Identifier: Apache-2.0
//
// Tests that run in process prove the rules. They prove nothing to a reader who
// will not clone this repository, so this script does the other half: it deploys
// the real contracts to a public network, runs the flow in `flow.ts` against them,
// and writes `docs/receipts/preview.json` -- one entry per transaction with the
// circuit called, the transaction hash, the block, public explorer links, and the
// state change read back through the public indexer rather than taken from the
// local result of the call.
//
//   INKAN_SEED_FILE=<path outside this repo> npm run preview:deploy
//
// A wallet's first scan of a public chain is slow, and every correction to a script
// used to cost another one. So this process does the slow part once and then stays
// alive: with INKAN_SESSION=1 it waits, and each time `scripts/.run-flow` appears it
// loads a fresh copy of `flow.ts` and runs it. Create `scripts/.stop` to end it.
//
// Other switches:
//   INKAN_CHECK_ONLY=1           sync, print the address and balances, and stop
//   INKAN_CONTRACT_ADDRESS=...   join an Inkan contract an earlier run deployed
//   INKAN_DEPLOY_TX=...          that contract's deploy transaction, read from the chain
//   TJPY_CONTRACT_ADDRESS=...    the same for tJPY
//   TJPY_DEPLOY_TX=...
//
// The seed is read from INKAN_SEED or from the file named by INKAN_SEED_FILE. It
// is never printed and is refused if it sits inside this repository: a funded seed
// on a public network is a key.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pino from 'pino';
import * as Rx from 'rxjs';

import { deployContract, findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';
import { UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';

import { compiledInkanContract, emptyPrivateState, type InkanPrivateState } from '../src/index.js';
import { compiledTestYenContract, type TestYenPrivateState } from '../src/test-yen.js';
import { randomBytes32 } from '../src/util.js';
import type { DeployedHandle, Session, TxReceipt } from './flow.js';
import {
  addressesOf,
  buildWallet,
  nightBalances,
  registerForDust,
  waitForSync,
  walletProviders,
  type WalletContext,
} from './lib/wallet.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..', '..');

/**
 * Where the full compiles (proving and verifying keys) live. The fast compile used
 * by the tests has no keys, so deploying from it would fail to prove.
 */
const ZK_DIR = 'build-zk';
const YEN_ZK_DIR = 'build-yen-zk';

const TOOLCHAIN = { compact: '0.36.1', language: '0.28', ledger: '9', midnightJs: '5.0.1' };

// Preview endpoints, from the networks guide in the Midnight docs
// (docs/guides/networks-and-environments.mdx, "Environment reference"). Preview is
// Midnight-hosted and needs no token. It relaunched as a new ledger 9 chain on
// 7 November 2026 with the same endpoints (docs/relnotes/ledger-9.mdx).
const PREVIEW: EnvironmentConfiguration = {
  walletNetworkId: 'preview',
  networkId: 'preview',
  indexer: 'https://indexer.preview.midnight.network/api/v4/graphql',
  indexerWS: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
  node: 'https://rpc.preview.midnight.network',
  nodeWS: 'wss://rpc.preview.midnight.network',
  faucet: 'https://faucet.preview.midnight.network/',
  proofServer: process.env.INKAN_PROOF_SERVER ?? 'http://127.0.0.1:6300',
};

const logger = pino({
  level: process.env.INKAN_LOG_LEVEL ?? 'info',
  transport: { target: 'pino-pretty', options: { colorize: false, translateTime: 'HH:MM:ss' } },
});

const assertOk = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(`inkan: ${message}`);
};

/**
 * Read a transaction back from the public indexer by hash.
 *
 * Used when joining a contract that an earlier run deployed: that run's own result
 * is gone, and the chain is the better source for its receipt anyway.
 */
export const fetchTransaction = async (txHash: string): Promise<TxReceipt> => {
  const response = await fetch(PREVIEW.indexer, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query:
        `{ transactions(offset:{hash:"${txHash}"}) { hash block { height timestamp } ` +
        '... on RegularTransaction { transactionResult { status } } } }',
    }),
  });
  const body = (await response.json()) as {
    data?: {
      transactions?: {
        hash: string;
        transactionResult?: { status: string };
        block: { height: number; timestamp: number };
      }[];
    };
    errors?: { message: string }[];
  };
  const t = body.data?.transactions?.[0];
  if (t === undefined) {
    throw new Error(`inkan: the indexer does not know transaction ${txHash} ${JSON.stringify(body.errors ?? [])}`);
  }
  return {
    txHash: t.hash,
    txId: t.hash,
    blockHeight: t.block.height,
    blockTimestamp: t.block.timestamp,
    status: t.transactionResult?.status ?? 'UNKNOWN',
  };
};

const resolveSeed = (): string => {
  const fromEnv = process.env.INKAN_SEED?.trim();
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const file = process.env.INKAN_SEED_FILE?.trim();
  if (file === undefined || file === '') {
    throw new Error('inkan: set INKAN_SEED_FILE to the funded wallet seed (a file outside this repository).');
  }
  const resolved = path.resolve(file);
  const relative = path.relative(REPO_ROOT, resolved);
  if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    throw new Error(`inkan: refusing to read a funded seed from inside the repository (${resolved}).`);
  }
  const seed = fs.readFileSync(resolved, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/i.test(seed)) {
    throw new Error(`inkan: ${file} does not hold a 32-byte hex seed.`);
  }
  return seed;
};

/** An earlier deploy to join, named by two environment variables; read from the chain. */
const existingDeploy = async (
  addressVar: string,
  txVar: string,
): Promise<{ address: string; receipt: TxReceipt } | undefined> => {
  const address = process.env[addressVar]?.trim();
  if (address === undefined || address === '') return undefined;
  const tx = process.env[txVar]?.trim();
  assertOk(tx !== undefined && tx !== '', `${txVar} is needed to join, so the deploy receipt can be read from the chain`);
  const receipt = await fetchTransaction(tx!);
  assertOk(receipt.status === 'SUCCESS', `the deploy transaction ${tx} did not succeed (${receipt.status})`);
  logger.info(`${addressVar}: deploy transaction ${receipt.txHash} read from the chain, block ${receipt.blockHeight}`);
  return { address, receipt };
};

const main = async (): Promise<void> => {
  const startedAt = new Date().toISOString();

  // The cheap checks come first. The scan below is slow, and a mistake found
  // after it costs another one.
  const joinInkan = await existingDeploy('INKAN_CONTRACT_ADDRESS', 'INKAN_DEPLOY_TX');
  const joinYen = await existingDeploy('TJPY_CONTRACT_ADDRESS', 'TJPY_DEPLOY_TX');
  // A balance check proves nothing and needs no keys, so it can run before the
  // slow full compile has.
  if (process.env.INKAN_CHECK_ONLY !== '1') {
    for (const dir of [ZK_DIR, YEN_ZK_DIR]) {
      if (!fs.existsSync(path.resolve(PACKAGE_ROOT, dir, 'keys'))) {
        throw new Error(`inkan: ${dir}/keys is missing. Run: npm run compact`);
      }
    }
  }
  const seed = resolveSeed();

  const ctx: WalletContext = await buildWallet(PREVIEW, seed, logger);
  const { unshielded } = await addressesOf(ctx);
  const payer = UnshieldedAddress.codec.encode('preview', unshielded).toString();
  logger.info(`network preview, paying from ${payer}`);

  await waitForSync(ctx, logger, 3_600_000);

  const balances = nightBalances(await Rx.firstValueFrom(ctx.wallet.state()));
  logger.info(`NIGHT balance: unshielded ${balances.unshielded}`);
  if (process.env.INKAN_CHECK_ONLY === '1') {
    await ctx.wallet.stop().catch(() => undefined);
    return;
  }
  // NIGHT is what generates DUST, and DUST pays every fee.
  assertOk(balances.unshielded > 0n, `the wallet holds no NIGHT. Fund ${payer} first.`);

  await registerForDust(ctx, logger);

  const { walletProvider, midnightProvider } = walletProviders(ctx, logger);
  const publicDataProvider = indexerPublicDataProvider(PREVIEW.indexer, PREVIEW.indexerWS);

  // One provider set per contract: each has its own keys, and compactc 0.36 writes
  // `compiler/contract-manifest.json`, which the zk-config provider checks every
  // artifact against.
  const providersFor = <S>(zkDir: string, store: string) => {
    const zkConfigProvider = new NodeZkConfigProvider<string>(path.resolve(PACKAGE_ROOT, zkDir), { verify: 'require' });
    return {
      privateStateProvider: levelPrivateStateProvider<string, S>({
        privateStateStoreName: `${store}-private-state`,
        signingKeyStoreName: `${store}-signing-keys`,
        privateStoragePasswordProvider: () => 'Inkan-preview-deploy-1',
        accountId: randomBytes(16).toString('hex'),
      }),
      publicDataProvider,
      zkConfigProvider,
      proofProvider: httpClientProofProvider(PREVIEW.proofServer, zkConfigProvider),
      walletProvider,
      midnightProvider,
      config: { networkId: PREVIEW.networkId, ttlSeconds: 3600 },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
  };
  const providers = providersFor<InkanPrivateState>(ZK_DIR, 'inkan-preview');
  const yenProviders = providersFor<TestYenPrivateState>(YEN_ZK_DIR, 'tjpy-preview');

  /** Deploy a contract, or join the one an earlier run deployed. */
  const deployOrJoin = async (
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    p: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    options: { compiledContract: any; privateStateId: string; initialPrivateState: unknown; args: unknown[] },
    join: { address: string; receipt: TxReceipt } | undefined,
  ): Promise<DeployedHandle> => {
    if (join !== undefined) {
      const { args: _args, ...findOptions } = options;
      const deployed = await findDeployedContract(p, { ...findOptions, contractAddress: join.address });
      logger.info(`joined ${name} at ${join.address}`);
      return { deployed, address: join.address, deployReceipt: join.receipt };
    }
    logger.info(`deploying ${name} (this builds real proofs and takes a while)`);
    const deployed = await deployContract(p, options);
    const pub = deployed.deployTxData.public;
    const deployReceipt: TxReceipt = {
      txHash: pub.txHash,
      txId: pub.txId,
      blockHeight: pub.blockHeight,
      blockTimestamp: pub.blockTimestamp,
      status: String(pub.status),
    };
    logger.info(`${name} at ${pub.contractAddress}; deploy transaction ${deployReceipt.txHash} in block ${deployReceipt.blockHeight}`);
    return { deployed, address: pub.contractAddress, deployReceipt };
  };

  const inkan = await deployOrJoin(
    'Inkan',
    providers,
    {
      compiledContract: compiledInkanContract(`../${ZK_DIR}`),
      privateStateId: 'inkanPrivateState',
      initialPrivateState: emptyPrivateState(randomBytes32()),
      args: [randomBytes32()],
    },
    joinInkan,
  );
  const yen = await deployOrJoin(
    'tJPY',
    yenProviders,
    {
      compiledContract: compiledTestYenContract(`../${YEN_ZK_DIR}`),
      privateStateId: 'testYenPrivateState',
      initialPrivateState: {},
      args: [],
    },
    joinYen,
  );

  const session: Session = {
    ctx,
    providers,
    inkan,
    yen,
    payer,
    network: PREVIEW.networkId,
    indexer: PREVIEW.indexer,
    startedAt,
    repoRoot: REPO_ROOT,
    toolchain: TOOLCHAIN,
    logger,
  };

  // Load a fresh copy of the flow each time. A module imported twice by the same
  // URL is cached, so each run gets its own file name.
  const runFlowOnce = async (): Promise<void> => {
    const copy = path.join(HERE, `flow.run-${Date.now()}.ts`);
    fs.copyFileSync(path.join(HERE, 'flow.ts'), copy);
    try {
      const mod = (await import(pathToFileURL(copy).href)) as { default: (s: Session) => Promise<void> };
      await mod.default(session);
      logger.info('FLOW_OK');
    } catch (error) {
      logger.error(`FLOW_FAILED ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    } finally {
      fs.rmSync(copy, { force: true });
    }
  };

  if (process.env.INKAN_SESSION !== '1') {
    await runFlowOnce();
  } else {
    const trigger = path.join(HERE, '.run-flow');
    const stop = path.join(HERE, '.stop');
    fs.rmSync(trigger, { force: true });
    fs.rmSync(stop, { force: true });
    logger.info('SESSION_READY: create scripts/.run-flow to run scripts/flow.ts, scripts/.stop to end');
    while (!fs.existsSync(stop)) {
      if (fs.existsSync(trigger)) {
        fs.rmSync(trigger, { force: true });
        await runFlowOnce();
        logger.info('SESSION_READY');
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }

  await ctx.wallet.stop().catch(() => undefined);
};

await main().catch((error: unknown) => {
  logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exitCode = 1;
});

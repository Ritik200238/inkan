import path from 'node:path';
import { fileURLToPath } from 'node:url';

import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');
const here = path.dirname(fileURLToPath(import.meta.url));

// The compiled Inkan contract lives in its own package with its own
// node_modules. Its generated JavaScript imports the Compact runtime, and a page
// that loaded the runtime from there and Midnight.js's copy from here would hold
// two copies of the same WebAssembly classes, each refusing the other's objects
// ("expected instance of StateValue"). Putting this app's node_modules first in
// the module search path makes every Midnight package, and every subpath of one,
// resolve to a single copy.
const APP_MODULES = path.join(here, 'node_modules');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // midnight-js 5 ships ES2022 private brand checks (`#bytes in value`), which the
  // parser in Next 14's webpack cannot read. SWC compiles them down here.
  transpilePackages: [
    '@midnight-ntwrk/midnight-js-types',
    '@midnight-ntwrk/midnight-js-contracts',
    '@midnight-ntwrk/midnight-js-protocol',
    '@midnight-ntwrk/midnight-js-utils',
    '@midnight-ntwrk/midnight-js-dapp-connector-proof-provider',
    '@midnight-ntwrk/midnight-js-fetch-zk-config-provider',
    '@midnight-ntwrk/midnight-js-indexer-public-data-provider',
    '@midnight-ntwrk/midnight-js-level-private-state-provider',
    '@midnight-ntwrk/compact-js',
    '@midnight-ntwrk/platform-js',
  ],
  webpack: (config, { isServer }) => {
    config.module.rules.push({
      test: /\.md$/,
      type: 'asset/source',
    });

    // Midnight's ledger and runtime are wasm-bindgen modules that their JS awaits
    // at module scope. Webpack's own WebAssembly parser cannot read them, so they
    // go through scripts/webpack/wasm-loader.cjs, which instantiates them in the
    // browser, and the binary itself is served as a plain asset.
    config.experiments = {
      ...config.experiments,
      topLevelAwait: true,
      layers: true,
    };
    // Every browser a Midnight wallet runs in has async functions; saying so stops
    // webpack wrapping top-level await in code for engines that do not.
    config.output.environment = { ...config.output.environment, asyncFunction: true };
    config.module.rules.push(
      {
        test: /\.wasm$/,
        resourceQuery: /wasm-asset/,
        type: 'asset/resource',
        generator: { filename: 'static/wasm/[name].[contenthash][ext]' },
      },
      {
        test: /\.wasm$/,
        resourceQuery: { not: [/wasm-asset/] },
        type: 'javascript/auto',
        use: [{ loader: path.join(here, 'scripts/webpack/wasm-loader.cjs') }],
      },
    );

    config.resolve.alias = {
      ...config.resolve.alias,
      '@inkan/contract': path.join(here, 'contracts/midnight/inkan/src'),
      '@inkan/contract-build': path.join(here, 'contracts/midnight/inkan/build/contract'),
      // compact-runtime 0.21.0 lists `default` before `types` in its exports map,
      // which webpack rejects ("Default condition should be last one"). Pointing the
      // bare specifier at its one entry file skips the map; the file is the same.
      '@midnight-ntwrk/compact-runtime$': path.join(APP_MODULES, '@midnight-ntwrk/compact-runtime/dist/index.js'),
      // The same package at 0.16.0, which compact-js and midnight-js-protocol still
      // import under this alias for ledger 8 eras, has the same map.
      'compact-runtime-ledger8$': path.join(APP_MODULES, 'compact-runtime-ledger8/dist/index.js'),
    };
    config.resolve.modules = [APP_MODULES, ...(config.resolve.modules ?? ['node_modules'])];
    // The contract package is native ESM TypeScript: its files import each other
    // as `./util.js`, which on disk is `./util.ts`.
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, '.js': ['.ts', '.tsx', '.js'] };

    if (!isServer) {
      // Midnight.js reaches for a few Node built-ins on code paths a browser
      // never takes. None has a browser meaning, so none is polyfilled.
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
        os: false,
        net: false,
        tls: false,
        child_process: false,
      };
    }

    config.optimization.minimize = false;

    return config;
  },
};

export default withNextIntl(nextConfig);

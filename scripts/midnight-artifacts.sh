#!/usr/bin/env bash
# Compile Inkan and tJPY and put their ZK artifacts where the interface serves them.
#
# SPDX-License-Identifier: Apache-2.0
#
# The page runs each circuit itself and hands the proof server the circuit's
# prover key, verifier key and ZKIR, which it fetches from its own origin
# (docs/guides/browser-dapp.mdx, "How the page and the wallet share the work").
# Midnight.js 5 also refuses any artifact that does not match the compiler's
# manifest, so `compiler/` ships beside `keys/` and `zkir/`.
#
# The keys are not in git: they are reproducible from the source and run to tens
# of megabytes. Vercel runs this before `next build` (vercel.json); locally, run
# it once after changing a contract.
#
# A build that skipped the compile would still produce a page that loads, and
# every proof it tried would fail, so this stops rather than carrying on.

set -euo pipefail

TOOLCHAIN="0.36.1"
DEVTOOLS="0.5.1"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
PKG="$HERE/contracts/midnight/inkan"

if ! command -v compact >/dev/null 2>&1; then
  echo "Installing Compact developer tools ${DEVTOOLS}"
  curl --proto '=https' --tlsv1.2 -LsSf \
    "https://github.com/midnightntwrk/compact/releases/download/compact-v${DEVTOOLS}/compact-installer.sh" | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

# Pinned, never bare `compact update`: the contracts declare the language
# version this toolchain provides.
compact update "$TOOLCHAIN" >/dev/null
echo "Compact toolchain: $(compact compile --version)"

# build <source> <zk dir> <js dir> <public dir> <expected circuits>
build() {
  local src="$1" zk="$2" js="$3" out="$4" expected="$5"
  echo "Compiling ${src} with proving keys"
  (cd "$PKG" && compact compile "src/${src}" "${zk}")

  local count
  count=$(find "$PKG/${zk}/keys" -name '*.prover' | wc -l)
  if [ "$count" -ne "$expected" ]; then
    echo "${src}: expected ${expected} proving keys, found ${count}; refusing to ship an interface that cannot prove." >&2
    exit 1
  fi

  # The contract's JavaScript is the same with or without keys. The package and
  # its tests import it from the fast-compile directory, so the interface does too.
  rm -rf "$PKG/${js}"
  mkdir -p "$PKG/${js}"
  cp -R "$PKG/${zk}/contract" "$PKG/${zk}/compiler" "$PKG/${js}/"

  rm -rf "$HERE/public/zk/${out}"
  mkdir -p "$HERE/public/zk/${out}"
  cp -R "$PKG/${zk}/keys" "$PKG/${zk}/zkir" "$PKG/${zk}/compiler" "$HERE/public/zk/${out}/"
  echo "ZK artifacts in public/zk/${out}: $(du -sh "$HERE/public/zk/${out}" | cut -f1)"
}

# Inkan: createInvoice, payInvoiceShielded, cancelInvoice, setAuditAuthorization,
# revokeAuditAuthorization. tJPY: mint.
build inkan.compact build-zk build inkan 5
build test-yen.compact build-yen-zk build-yen tjpy 1

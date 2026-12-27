#!/bin/sh
# Builds src/assets/software/tyr.wasm, the match on the Software page, from tyr-rs. Needs rustup.
# Changing the revision also means changing REVISION in src/components/software/LiveMatch.astro.
set -e
cd "$(dirname "$0")"
revision=654aab6

if [ ! -d tyr-rs ]; then
  git clone https://github.com/Immortals-Robotics/tyr-rs.git
  git -C tyr-rs checkout --quiet "$revision"
  # What tyr-rs needs to build for a target without an operating system.
  git -C tyr-rs apply ../tyr-rs.patch
fi
target=wasm32-unknown-unknown
rustup target add $target
# The page shows which line drew something and links to it, so paths start at the root of tyr-rs.
# Cargo names files in this folder by their relative path, and the rest by their full one.
export RUSTFLAGS="--remap-path-prefix=tyr-rs/= --remap-path-prefix=$PWD/tyr-rs/= --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/registry/src/= -C target-feature=+simd128"
cargo build --release --target $target
if grep -aq "tyr-rs/crates/" target/$target/release/tyr_web.wasm; then
  echo "The paths of the source files do not start at the root of tyr-rs" >&2
  exit 1
fi
cp target/$target/release/tyr_web.wasm ../../src/assets/software/tyr.wasm

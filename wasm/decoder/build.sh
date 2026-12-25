#!/bin/sh
# Rebuilds public/wasm/qc-decoder.wasm. Needs a Rust toolchain with the wasm32-unknown-unknown target.
set -e
cd "$(dirname "$0")"
RUSTFLAGS="-C target-feature=+simd128" ${CARGO:-cargo} build --release --target wasm32-unknown-unknown
mkdir -p ../../public/wasm
cp target/wasm32-unknown-unknown/release/qc_decoder.wasm ../../public/wasm/qc-decoder.wasm

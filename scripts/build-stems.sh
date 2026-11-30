#!/usr/bin/env bash
# Compila native/quartz-stems (transiciones stem-aware) para Android y deja la
# biblioteca donde Gradle la empaqueta. Sólo hace falta tras cambiar el Rust.
#
#   scripts/build-stems.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
NDK="$(ls -d "$SDK"/ndk/* | sort -V | tail -1)"
BIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$BIN/aarch64-linux-android24-clang"
# Páginas de 16 KB: obligatorio en Android recientes.
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"
export CC_aarch64_linux_android="$BIN/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="$BIN/llvm-ar"
nice -n 10 cargo build --manifest-path native/quartz-stems/Cargo.toml --release --lib --features mobile --jobs 2 --target aarch64-linux-android
OUT=modules/quartz-stems/android/src/main/jniLibs/arm64-v8a
mkdir -p "$OUT"
cp native/quartz-stems/target/aarch64-linux-android/release/libquartz_stems.so "$OUT/"
ls -la "$OUT/libquartz_stems.so"

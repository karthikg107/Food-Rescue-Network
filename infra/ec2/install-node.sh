#!/usr/bin/env bash
# Install the same Node major version used by CI. Verify the official checksum.
set -euo pipefail
node_major=22
if command -v node >/dev/null && [[ "$(node -p 'process.versions.node.split(".")[0]')" == "$node_major" ]]; then
  exit 0
fi
case "$(uname -m)" in
  x86_64) node_arch=x64 ;;
  aarch64) node_arch=arm64 ;;
  *) echo 'Unsupported Node.js architecture.' >&2; exit 1 ;;
esac
node_temp="$(mktemp -d)"
trap 'rm -rf "$node_temp"' EXIT
node_base="https://nodejs.org/dist/latest-v${node_major}.x"
curl --fail --silent --show-error --retry 3 "$node_base/SHASUMS256.txt" -o "$node_temp/SHASUMS256.txt"
node_file="$(awk -v arch="$node_arch" '$2 ~ ("^node-v[0-9.]+-linux-" arch "\\.tar\\.xz$") {print $2; exit}' "$node_temp/SHASUMS256.txt")"
[[ -n "$node_file" ]] || { echo 'Node.js release archive was not found.' >&2; exit 1; }
curl --fail --silent --show-error --retry 3 "$node_base/$node_file" -o "$node_temp/$node_file"
(
  cd "$node_temp"
  awk -v file="$node_file" '$2 == file' SHASUMS256.txt | sha256sum --check --strict -
)
install -d /usr/local/lib/nodejs
tar -xJf "$node_temp/$node_file" -C /usr/local/lib/nodejs
for node_bin in node npm npx; do
  ln -sfn "/usr/local/lib/nodejs/${node_file%.tar.xz}/bin/$node_bin" "/usr/local/bin/$node_bin"
done

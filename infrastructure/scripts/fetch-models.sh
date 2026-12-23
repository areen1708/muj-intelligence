#!/usr/bin/env bash
# Downloads the all-MiniLM-L6-v2 ONNX export (~83 MB) published by the Chroma project. Runs on CPU.
set -euo pipefail
cd "$(dirname "$0")/../.."
DEST=models/all-MiniLM-L6-v2
[ -f "$DEST/model.onnx" ] && { echo "Embedding model already present"; exit 0; }
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
curl -fL --retry 4 -o "$TMP/m.tgz" https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz
echo "913d7300ceae3b2dbc2c50d1de4baacab4be7b9380491c27fab7418616a16ec3  $TMP/m.tgz" | shasum -a 256 -c -
tar xzf "$TMP/m.tgz" -C "$TMP"; mkdir -p "$DEST"
cp "$TMP"/onnx/{model.onnx,tokenizer.json,config.json} "$DEST/"
echo "Installed embedding model in $DEST"

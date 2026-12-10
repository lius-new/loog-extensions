# Changelog

## 0.1.11

- Removed the upper bound from the supported Loog version range; the extension itself did not change.

## 0.1.10

- Files outside every open folder, such as the source of a dependency, are read through the language server that named them. No new server is started for them.

## 0.1.9

- Declared Markdown hover support so hover text keeps code blocks and structure.

## 0.1.8

- Rebuilt with the shared language client updated for provider-owned workspaces.

## 0.1.7

- Rebuilt with the expanded shared language client configuration.

## 0.1.6

- Rebuilt with the expanded shared language client configuration.

## 0.1.5

- Rebuilt with the expanded shared language client configuration.

## 0.1.4

- Added a Loog WASM client for Python language services.

## 0.1.3

- Changed the extension category from Languages to Language Services.

## 0.1.2

- The manifest names what the extension is for: `contributes.language_service.servers` replaces `contributes.language_servers`. The server is unchanged; this needs a Loog that reads the new name.

## 0.1.1

- The extension builds itself; nothing in what it contains changed.

## 0.1.0

- Repackaged from the pinned upstream release listed in PROVENANCE.md.

# The index

`index.json` lists every published extension and, for each version, the package per
platform. It is published as an asset of the `registry` release, next to
`index.json.sig`, and replaced on every publication.

```json
{
  "schema": 1,
  "generated": "2026-11-01T00:00:00.000Z",
  "expires": "2026-12-01T00:00:00.000Z",
  "sequence": 3,
  "keyId": "index-2026-1",
  "extensions": [
    {
      "id": "loog.lang.rust",
      "name": "Rust Language",
      "publisher": "Loog",
      "description": "Syntax highlighting for Rust.",
      "categories": ["Syntax Highlighting"],
      "keywords": ["rust", "syntax", "tree-sitter"],
      "license": "MIT",
      "highlight": [{ "name": "rust", "fileTypes": ["rs"] }],
      "versions": [
        {
          "version": "0.1.0",
          "engines": { "loog": ">=0.1.8" },
          "capabilities": [],
          "requires": [],
          "recommends": ["loog.lsp.rust-analyzer"],
          "artifacts": [
            { "platform": "any", "url": "https://github.com/…/loog.lang.rust-1.0.0-any.loogext", "sha256": "…", "size": 123456 }
          ]
        }
      ]
    }
  ]
}
```

- `highlight[].fileTypes` lets Loog decide which extension a file needs without
  downloading anything. An entry has `highlight` exactly when the extension contributes
  `highlight`; that field, not the id, is how Loog knows an extension is for
  highlighting. A language service extension has `language_service`
  (`{ "languages": ["rust"] }`) instead, and a theme extension has neither.
- `icon`, `readme` and `changelog` are optional and let Loog show an extension's
  details before it is installed. `icon` is `{ "format": "svg" | "png", "data": … }`
  (SVG as text, PNG as base64) of at most 32 KiB; `readme` and `changelog` are the
  Markdown text, at most 64 KiB each. They are taken from the newest staged package
  and refreshed with every publication. An icon or README over its limit fails the
  build; a changelog over it keeps its newest part, cut at a paragraph, with a note.
- Versions are newest first. A published version never changes; to fix one, release
  a new version. `index` refuses to rebuild a version with other contents.
- A version is for `any` platform or for named ones. Loog installs the package for its
  own platform, else `any`.
- `engines.loog` is a version range; Loog picks the newest version that is compatible.
- Component versions carry their manifest `api` (currently
  `loog:extension@0.1.0`). The new host excludes language-service versions without
  this contract, so it never installs historical pure server declarations as a
  working language client. Served languages are collected from provider selectors.
- `sequence` only grows. Loog ignores an index whose sequence is lower than one it has
  seen, so an old index cannot be put back. After `expires` Loog treats the index as
  stale and offers nothing new, while already installed extensions keep working.

## Schema 2: the index built from registry entries

`registry build` writes `"schema": 2` (see [registry design](registry-design.md)). It
differs from schema 1 as follows; everything else above applies.

- `publisher` is required and `license` is optional free text. `repository` and
  `homepage` are optional links.
- `readme` and `changelog` are not in the index. Each extension has a `details`
  reference, `{ "url", "sha256", "size" }`, to a file holding its README, changelog and
  contributions summary; Loog checks the hash before using it. `icon` stays in the index.
- Each version has `published`, the time it was first listed, and may have `yanked`, a
  reason; Loog stops offering a yanked version.
- A version has no `source` receipt: the packages are not built here.

## The signature

`index.json.sig` names the key and carries an Ed25519 signature of the exact bytes of
`index.json`:

```json
{ "keyId": "index-2026-1", "algorithm": "ed25519", "signature": "<base64>" }
```

Loog verifies it before parsing the index, with the public key it carries for that
`keyId`. Each package's integrity is the SHA-256 in the signed index.

## What Loog keeps

Loog stores the extensions Loog bundles in `extensions.lock` (written by `lock`) with
a snapshot of the signed index it was locked against. The snapshot is the index used
when the live one cannot be fetched.

## Publication provenance

Automatically published version entries include an optional `source` object with
`revision` (the complete extension-repository commit SHA) and `fingerprint` (SHA-256
of the extension's non-Markdown input file names and content hashes). This lets the
publisher reject changed packaging inputs under an existing version. Consumers
that do not use this publication receipt may ignore it. Historical versions need
not have it; PR/main Git comparisons protect their subsequent changes.

## Interrupted publication

The automatic publisher first uploads and verifies immutable `index-<sequence>.json`
and `index-<sequence>.json.sig` assets on the registry release, then replaces the
current `index.json` and `index.json.sig` aliases. Loog continues to read the current
aliases. If replacing them is interrupted, the publisher can verify the immutable
generation and repair the pair without rebuilding packages or reusing a sequence.
An incomplete generation reserves its sequence; the next new generation advances
beyond it. These extra assets are publication recovery data, not a new client API.

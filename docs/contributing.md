# Contributing

## What belongs here

This repository is the registry: the entries that list extensions, and the tools that
check, sign and publish the index. Extension sources do not live here. Each extension is
its own project, with its own build, version and release, and shares no source with the
others; see [the registry design](registry-design.md).

Plugins own their UI, shared keys and business/state rules. Loog supplies generic
capabilities and MUST NOT gain an adapter or named container for each plugin.

## Listing an extension, or a new version

1. Build the packages in the extension's own project. The result, for every supported
   platform, is a package named `<id>-<version>-<platform>.loogext` that Loog can
   import ([Packages](package-format.md)). Pin what it downloads by hash, and commit
   the lock files.
2. Bump the version in the extension's manifest and add a line to its `CHANGELOG.md`.
   A listed version never changes.
3. Check the packages: `node scripts/loog-ext.mjs check <packages>`, and try them in
   Loog with `dev <packages> --to <dir>`.
4. Publish them as a release of the extension's repository, then open a pull request
   that adds the version to `entries/<id>.json`. The extensions in the official
   repositories do this in their release workflow (it needs the repository secret
   `REGISTRY_TOKEN`, which may open pull requests here). The check runs on the pull
   request; merging it publishes the index.

## Naming

`loog.lang.<name>`, `loog.lsp.<name>`, `loog.preview.<name>`, `loog.remote.<name>`,
`loog.runtime.<name>`, `loog.theme.<name>`, `loog.locale.<name>`, `loog.queries.<name>`.
Lowercase letters, digits and hyphens.

## Releasing the index

Merging a change to `entries/` publishes the signed index; nothing else is needed. See
[the registry design](registry-design.md).

The publisher produces the bundle lock and index snapshot as artifacts. Copy them
into Loog's repository before its next application release.

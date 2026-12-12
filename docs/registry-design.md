# Registry design: an index of entries, extensions in their own projects

Status: the entries, `registry check|build|publish` and the schema 2 index are
implemented here, and Loog reads the new index. It replaced the monorepo release flow:
`extensions.yml`, `publish.yml` and the `release` and `reindex` commands are removed,
every official extension has moved to its own repository (see the README), and `registry-publish.yml` publishes on every merged entry change and weekly. The signed `index.json` that Loog reads keeps its shape
([index-format.md](index-format.md)) except for the additions below; what changes mainly
is who writes it and how. No compatibility with the current index or its published
packages is kept.

## Principles

1. **Every extension Loog maintains is its own project.** The registry itself places
   no requirement on how other authors organize their sources. It owns its source, dependencies, build,
   version and release. Extensions never share source directories, workspace members
   or path dependencies with each other. Duplicated code between extensions is
   accepted; a clean boundary matters more than saving lines. This applies to the
   official extensions too, including what `language-clients/` and `remote/` used to
   hold: each extension carries its own copy.
2. **The only shared contract is the host interface.** The Loog SDK and its WIT
   interfaces are versioned by the host and pinned by each extension. A
   `COMPAT(...)` rule or SDK bump is applied per extension, never through a shared
   directory.
3. **The registry is data, not a service.** It is one repository of entry files.
   Changing an entry is a pull request. It never builds, fetches on a schedule,
   mirrors or hosts packages.
4. **Publishing is the author's business.** The author builds, tags, hosts the
   package wherever they like, and opens a pull request when there is something
   new to list. The registry has no opinion on where the file lives. A source
   repository is not required: an extension may be closed source or commercial, and
   one author may keep many extensions in one repository and register each by its own
   pull request. The registry vouches for the package's integrity and ownership, not
   for its source.

## What the registry repository contains

```text
entries/
  loog.lang.rust.json        one file per extension id
  acme.tool.example.json
scripts/                     entry validation and index generation, no package builds
loog-ext.toml                index key id, public keys, validity, maintainers
```

One file per extension keeps pull requests from conflicting. `index.json` and
`index.json.sig` are generated from these files on `main` and published as assets
as today; they are not committed.

## Entry format

An entry holds only what the registry has to decide or enforce. Everything Loog and
the website display is read from the package itself by the validator (see
[Display metadata](#display-metadata-and-details-files)), so it cannot disagree with
the package. The author never writes it twice.

```json
{
  "schema": 1,
  "id": "acme.tool.example",
  "publisher": "Acme",
  "owners": ["github:alice"],
  "repository": "https://github.com/alice/acme-example",
  "versions": [
    {
      "version": "0.2.0",
      "artifacts": [
        {
          "platform": "any",
          "url": "https://github.com/alice/acme-example/releases/download/v0.2.0/acme.tool.example-0.2.0-any.loogext",
          "sha256": "…",
          "size": 123456
        }
      ]
    }
  ]
}
```

- `id` equals the file name and the package manifest's id.
- `publisher` is the display name shown next to the extension. It is fixed at first
  registration together with `id` (see Ownership) and must equal the package
  manifest's publisher.
- `owners` are the identities allowed to change this entry (see Ownership).
- `repository` and `homepage` are both optional and informational. `repository` is
  where the source lives (it may point into a subdirectory when one repository holds
  several extensions); `homepage` is a project, support or purchase page. A package
  that is only a downloadable file omits both; the interface shows the links that
  exist.
- `versions` is newest first. `url` must be `https`, name an immutable file (a
  versioned release asset, not `latest` or a branch), and serve the exact bytes
  the `sha256` and `size` describe.
- A version may carry `"yanked": "reason"`. Loog stops offering a yanked version but
  keeps it working where installed.

## Display metadata and details files

Loog's extension page and the website show, per extension: icon, name, publisher,
description, categories, license, source link, a README tab, a Changelog tab, a
Contributions tab with its count, and when each version was published. None of it is
written in the entry. The validator extracts it from the package and the generator
splits it in two so the signed index stays small.

**In `index.json`** (what a list or search needs): `id`, `name`, `publisher`,
`description`, `categories`, `keywords`, `license`, `repository`, `homepage`, `icon`,
`highlight` / `language_service`, and per version `version`, `engines`,
`capabilities`, `requires`, `recommends`, `artifacts`, `yanked` and `published`. The
`icon` stays here, not in the details file, because lists, search results, install and
update prompts and website cards all show it without opening an extension's page. It
keeps its existing 32 KiB limit. The index also carries, per extension, a `details`
reference:

```json
"details": { "url": "…/details-acme.tool.example-<sha256-prefix>.json", "sha256": "…", "size": 20480 }
```

**In the details file** (what an extension's own page needs, fetched when it is opened):

```json
{
  "schema": 1,
  "id": "acme.tool.example",
  "readme": "<Markdown of the newest version>",
  "changelog": "<Markdown>",
  "contributions": [
    { "kind": "themes", "id": "loog.theme.aura.light", "detail": "themes/light.json" },
    { "kind": "themes", "id": "loog.theme.aura.ember", "detail": "themes/ember.json" },
    { "kind": "themes", "id": "loog.theme.aura.contrast", "detail": "themes/contrast.json" }
  ]
}
```

- `contributions` summarizes the newest version's manifest: one row per contribution
  with its `kind` (the manifest's own name for the contribution point, such as
  `commands`, `themes`, `locales` or `language_service`), its `id` and an optional
  `detail` text. The Contributions tab's count is its length, at most 512 rows of
  200 characters. It lets a page show what an extension adds before it is installed.
  The registry defines no kind of its own.
- `readme` and `changelog` keep the size limits in [index-format.md](index-format.md).
- The details file is named by the content hash, so the signed index's `sha256` and
  the file name always agree and a stale file cannot be served for a new index. Details
  files are assets of the same release as the index. A file may be removed once no
  retained index generation refers to it.
- `published` is the time the version was first listed in an index. It is set by the
  generator, never by the author: a version already present in the previous index
  keeps its `published`; a new one gets the signing time.
- Loog verifies a details file's hash against the signed index before using it. If the
  file cannot be fetched, the page shows the list fields and omits the tabs that need it.

Both Loog and the website read only the generated index and details files. Neither
reads entry files or packages.

## Validation of a pull request

CI downloads each artifact the pull request adds or changes and checks, without
building anything:

1. The entry matches the schema, and the file name equals `id`.
2. Each URL is `https`, downloads anonymously within a size limit, and its bytes match
   `size` and `sha256`. A URL that needs a login or a purchase token cannot be
   validated or installed; a paid extension distributes the package openly and checks
   its license itself.
3. The package unpacks, its manifest id and version equal the entry's, and Loog's own
   loader accepts it (the `loog-ext-validate` validator).
4. All platforms of one version carry the same manifest version.
5. The version is new for this id, or only gains `yanked`. A listed version's
   `url`, `sha256` and `size` never change; to fix a version, publish a new one.
6. The author is allowed to touch this entry (Ownership).
7. The extracted metadata stays within the existing limits (icon, README, changelog),
   and the manifest's publisher equals the entry's.

CI then shows what it extracted in the run's summary: the list fields, the
contributions summary, and the README and changelog, as Loog would show them. Reviewers
see the result of merging, not only the entry's diff. (A summary, not a comment: a
pull request from a fork has no permission to comment.) `registry check --comment <file>`
also writes it as Markdown.

The validator does not judge licensing. `license` is optional free text that is shown
as written (`MIT`, `Proprietary`, a link to terms); it is not parsed as SPDX, not
compared with anything, and a missing one is not an error. Whether an extension may be
used, and how it enforces its terms, is the extension's responsibility, not the
host's or the registry's. This changes the package format, whose `license` is now a
required SPDX expression.

A failed check stays visible on the pull request. Nothing is signed until the pull
request is merged.

## Ownership

The one rule the registry enforces beyond validity: **an id belongs to whoever first
registered it.** Their forge identity is written into `owners`. A pull request that
edits an existing entry must be opened by one of its owners; adding or removing an
owner is also a pull request by an owner. Anyone can propose a new id; nobody else can
change or replace the url of an existing one.

`publisher` is bound the same way: it is chosen by the first registrant and cannot
change afterwards. The publisher name `Loog` and the `loog.` id prefix are both
reserved for entries owned by the Loog maintainers, so nobody can appear as Loog by
writing it in a manifest. Entries
may be removed or yanked by registry maintainers for security or policy reasons; the
reason is recorded in the commit.

## Signing and publication

Only the registry's `main` branch publishes, in one serialized workflow that:

1. regenerates `index.json` and the details files from the entry files, taking the
   metadata from the validated packages;
2. increments `sequence`, sets `generated` and `expires`, and signs with the registry
   key, which exists as a secret only in this repository;
3. uploads the signed, immutable `index-<sequence>` pair, then replaces the current
   `index.json` and `index.json.sig` as described in "Interrupted publication".

A scheduled run re-signs the unchanged data before `expires`, so the index does not go
stale when nobody has registered anything. This is the registry's only scheduled job.
Extension repositories never receive the signing key and never need a token for the
registry: they publish by pull request like any other contributor.

Pull request builds never sign. Package integrity is the SHA-256 in the signed index; Loog
rejects a download that does not match, wherever the file is hosted.

## What this removes from the current repository

- The per-extension build matrix, `publish.yml`, `release intake`, `release publish`
  and `reindex` (all removed): extensions build and host their own packages.
- `extensions.lock`'s assumption that bundled extensions live in this repository;
  `lock` instead resolves each bundled id from the signed index.
- The `deferred` list and fingerprint-against-git checks. Immutability is enforced on
  the entry (item 5 above) instead of the source tree.
- `language-clients/`, `remote/` and root-level `package.json` dependencies as shared
  inputs. Each extension keeps its own copy and lock files.

## Migration

1. Define the entry schema and the validator in the registry repository. Reuse the
   existing package loader; do not duplicate it.
2. Start the registry empty. There is no history to import and no old index to stay
   compatible with: Loog has no installed base to protect, so each extension is
   released again from its own repository and registered at its first version. The
   registry key may be new as well; Loog's trusted key and `loog-ext.toml` change with it.
3. Move one extension that already stands alone (for example `loog.preview.docx`) into
   its own repository, release it there, and register it by pull request. This proves
   the whole path.
4. Move the others one at a time. Copy what used to be shared into each extension;
   do not leave a shared package behind to avoid duplication.
5. When every extension is out, delete the monorepo build and release workflows, the
   extension folders and the code only they used. Done: every official extension is
   registered from its own repository, and this repository holds only entries and tools.

## Open decisions

- Whether `owners` accepts only GitHub identities at first, or other forges as well.
- The size limit for a downloaded artifact during validation. Today an entry's `size`
  is capped at 256 MiB and checked after the download; the download itself is not
  stopped early.
- Ahead-of-time compiled code. Official language clients used to be published with
  platform-specific AOT code that the index key authenticated, which changed the
  package and its hash. The AOT tooling was removed with the monorepo flow: a registry
  that never touches packages cannot add it, and hosts run the plain WASM. If it
  returns, it is a separate decision about who may vouch for compiled code.
- How bundled extensions are chosen in `loog-ext.toml`, given that bundling is a
  Loog release decision and not a registry one.

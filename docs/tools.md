# The tools

`node scripts/loog-ext.mjs <command>`. They work on finished packages: how an
extension builds them is its own project's business. Nothing in `dist/` or `.work/` is
committed.

| Command | What it does |
| --- | --- |
| `check <package or folder…>` | Checks finished packages without publishing: each is unpacked, its manifest and files are checked, and with `loog-ext-validate` Loog's own loaders import it. |
| `dev <package or folder…> [--to dir]` | Unpacks the package for this machine (or the one that runs anywhere) into a folder Loog reads (`LOOG_EXTENSIONS_DIR`). |
| `registry check [--base ref] [--actor login] [--comment file]` | Judges the entries a pull request changed against `--base` (default `origin/main`): their form, who may change them, and each new version's packages (downloaded, matched to their hash, imported). Prints what Loog will show and exits non-zero on any problem. See [registry design](registry-design.md). |
| `registry build [--fresh] [--previous index.json]` | Builds `dist/index/index.json` and the details files from `entries/`, reading only new versions' packages. Signs it when `LOOG_INDEX_KEY` is set. Without `--previous` it continues the published index; `--fresh` starts at sequence 1. |
| `registry preflight` | Checks that the signing key (`LOOG_INDEX_KEY`) is the one Loog trusts. |
| `registry publish` | Builds, signs and uploads the index and its details files to the registry release. Requires `gh` authentication and `LOOG_INDEX_KEY`. |
| `lock [--out dir]` | Writes `extensions.lock` and an index snapshot for Loog's repository. Needs a signed index. |
| `keygen --out file` | Makes the index signing key; prints the public key for Loog. |

A folder given to a command stands for the `.loogext` files in it.

Platforms are written `<os>-<arch>` (`windows-x86_64`, `linux-aarch64`,
`macos-aarch64`, …); a package with no program in it is `any`.

## Configuration

`loog-ext.toml`:

- `repository`: where releases are published and downloaded from.
- `bundled`: the extensions Loog ships in its installer. `lock` pins exactly these.
- `index.key-id`: names the public key Loog uses to check the signature.
- `index.validity-days`: how long a signed index stays valid.
- `registry.maintainers`: `github:<login>` names that can change any entry and hold the
  `loog.` ids and the publisher name Loog.

Environment: `LOOG_INDEX_KEY` (the private key), `LOOG_EXTENSIONS_DIR` (where `dev`
copies to), `LOOG_EXT_VALIDATE` (the validator binary), `LOOG_EXT_ROOT` (run the tools
against another checkout).

## loog-ext-validate

Built in Loog's repository from the loader and query compilers the application uses;
this repository only runs it:

```text
loog-ext-validate <extension-folder> [--samples samples.json]
```

It exits with 0 when Loog can import the folder. Samples are optional: with a
`samples.json` (`[{"grammar": "rust", "sample": "<file>"}]`) it also requires each
sample to be colored; publishing does not ask for them. List its builds, with their
SHA-256, in `tools/validator.lock`.

The resource workspace ABI requires the matching SDK and validator. Until new
validator binaries are published, the lock deliberately has no platform entries;
CI builds the validator from `tools/loog-source.toml`. Local development can set
`LOOG_EXT_VALIDATE` to a validator built from that same checkout. Do not reuse an
older binary left in `tools/bin` for workspace components.

## Signing

The index is signed with Ed25519 over the exact bytes of `index.json`; the signature
file names the key (`keyId`). The private key lives in the `LOOG_INDEX_KEY` secret of
the publish workflow and nowhere else, and is not the key that signs Loog itself. Loog
carries the public keys. To rotate, publish with a new key id once Loog knows both.

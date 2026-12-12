# loog-extensions

The registry of [Loog](https://github.com/lius-new/loog)'s extensions. It holds no
extension sources and builds no packages: each extension is its own project, hosts its
own releases, and is listed here by one file in `entries/`. The tools here check a pull
request that changes an entry, then sign and publish the index that Loog fetches.
Loog ships almost no extensions itself; it reads that signed index and installs what a
person asks for, and what a file needs.

## Where the extensions are

| Repository | Extensions |
| --- | --- |
| [loog-languages](https://github.com/lius-new/loog-languages) | `loog.lang.<name>`: syntax highlighting, a Tree-sitter grammar compiled to WebAssembly |
| [loog-language-servers](https://github.com/lius-new/loog-language-servers) | `loog.lsp.<name>`: language services, a typed client and the server payload |
| [loog-lsp-rust-analyzer](https://github.com/lius-new/loog-lsp-rust-analyzer) | `loog.lsp.rust-analyzer` |
| [loog-previews](https://github.com/lius-new/loog-previews) | `loog.preview.<name>`: file previews |
| [loog-remote](https://github.com/lius-new/loog-remote) | `loog.remote.<name>`: Docker, SSH and WSL |
| [loog-runtimes](https://github.com/lius-new/loog-runtimes) | `loog.runtime.<name>`: interpreters other extensions run on, such as Node.js |
| [loog-theme-aura](https://github.com/lius-new/loog-theme-aura) | `loog.theme.aura` |
| [loog-locale-zh-cn](https://github.com/lius-new/loog-locale-zh-cn) | `loog.locale.zh-cn` |

Highlighting and the language service are separate extensions, so each can be chosen,
updated and disabled on its own. A highlight extension names the language service
extensions it works well with in `recommends`.

## How a release gets listed

An extension's own repository builds its packages and publishes them as a GitHub
release, then opens a pull request here that adds the version to
`entries/<id>.json`. `.github/workflows/registry.yml` checks that pull request: its
form, who may change the entry, and each new version's packages (downloaded, matched to
their hash, imported). Once it is merged, `.github/workflows/registry-publish.yml` signs
and publishes the index, and re-signs it weekly. See
[the registry design](docs/registry-design.md).

## Using the tools

```sh
npm ci --ignore-scripts          # a few small dependencies for the tools
node scripts/loog-ext.mjs help   # the commands
node scripts/loog-ext.mjs check path/to/packages   # would the registry accept them?
```

To try a package in a local Loog without publishing anything, unpack it into a folder
Loog reads:

```sh
node scripts/loog-ext.mjs dev path/to/packages --to ~/loog-extensions-dev
LOOG_EXTENSIONS_DIR=~/loog-extensions-dev loog
```

## Layout

```text
entries/                one file per extension id: its owners and every released version
.github/workflows/      the pull request check, the publisher, and the tool tests
tools/validator.lock    where to download loog-ext-validate
loog-ext.toml           the repository, the extensions Loog bundles, and index settings
scripts/                the loog-ext command line (Node, no build step) and its tests
docs/                   package format, index format, the tools, the registry design
```

## More

- [The tools](docs/tools.md)
- [Packages](docs/package-format.md) and [the index](docs/index-format.md)
- [The registry](docs/registry-design.md)
- [Contributing](docs/contributing.md)

Licensed under MIT or Apache-2.0, at your option. The grammars, queries and programs
inside a built package keep their own licenses; each package carries them.

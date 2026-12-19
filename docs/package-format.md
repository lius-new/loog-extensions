# Packages

A package is a `.loogext` file: a gzip-compressed tar archive with one root folder
named after the extension id, holding `manifest.json` and the extension's files.
File names are `<id>-<version>-<platform>.loogext`.

- Only files and folders; no links, devices or duplicate paths; at most 16,384 entries.
- At most 256 MiB compressed and 512 MiB of expanded file data. These limits
  match the current Loog importer; large servers keep their required type stubs.
- Entries are sorted and carry fixed times, so packing the same files gives the same
  bytes and the same SHA-256.
- Grammars are WebAssembly only. A native library is refused in language, theme and
  queries extensions; Loog would run it without a sandbox.

## The manifest

`manifest.json` follows the rules Loog applies when it loads an extension, plus what a
published one must have (`loog-ext check` reports each problem):

| Field | Notes |
| --- | --- |
| `schema` | `1` |
| `id` | `vendor.name…`, lowercase; the folder is named after it |
| `version` | `major.minor.patch` |
| `name`, `publisher`, `description`, `license` | One line each (60, 60, 200, 100 characters); `license` is optional free text, never checked |
| `categories` | At most three of Themes, Syntax Highlighting, Language Services, Snippets, Language Packs, Linters, Formatters, Editing, Source control, Productivity, Other |
| `repository` | Optional; an `https://` address |
| `icon`, `readme`, `changelog` | A PNG or SVG (up to 256 KiB), and two Markdown files (up to 512 KiB) |
| `engines.loog` | A version range, such as `>=0.1.8` |
| `requires` | `["loog.runtime.node@^0.1.0"]`: extensions that must be installed with this one |
| `recommends` | Extension ids to suggest; a highlight extension recommends only language service extensions (`loog.lsp.*`) and highlight extensions (`loog.lang.*`), such as the languages it embeds |
| `capabilities` | A language service server declares `process.execute-local` |
| `executables` | Paths the application marks executable after unpacking |
| `contributes` | `highlight`, `highlight_queries`, `language_service`, `themes`, `snippets`, `locales`, `commands`, `previews`, `settings` |

Categories describe a specific function. Use `Syntax Highlighting` for grammar
packs and highlight queries, and `Language Services` for completion, hover,
navigation and language server integrations. Use `Linters`, `Formatters` and
`Snippets` for those functions. An extension can list multiple categories when
it provides multiple functions. `Languages` is no longer accepted.

Each contribution point is named by what it is for, and Loog refuses a manifest with
any other name (`languages` and `language_servers` are not accepted):

| Point | What it is for |
| --- | --- |
| `highlight` | Syntax colouring: grammar packs |
| `highlight_queries` | Extra colouring rules for a grammar |
| `language_service` | Typed `providers` implemented by the extension component |
| `themes` | Colour themes |
| `locales` | Display languages: `{ id, tag, label, path }`, where `path` is a JSON file of English text to its replacement |
| `previews` | Extension-owned editor surfaces for selected file extensions |

Names must follow the scheme: `loog.lang.*` contributes highlight, `loog.lsp.*`
declares language service providers, `loog.theme.*` a theme, `loog.locale.*` a display
language, `loog.queries.*` highlight queries, `loog.runtime.*` a runtime. The index says what an extension is for by the
field it has (`highlight`, `language_service`), never by its id.

### Highlight

`contributes.highlight` points at a `tree-sitter.json`: the standard Tree-sitter
description, with each grammar's WebAssembly module (`tree-sitter-<name>.wasm`) and its
`highlights` and `injections` queries inside the package.

### Language service components

`contributes.language_service.name` is what the service is called wherever Loog lists
it, such as `Rust Analyzer`: one line of 1 to 40 characters. The package `name` says what is
installed; this says what answers for a language. The index carries it as
`language_service.name`.

`contributes.language_service.providers` lists typed providers:

```json
{
  "id": "loog.lsp.rust-analyzer.completion",
  "kind": "completion",
  "selector": { "languages": ["rust"] }
}
```

The manifest also declares `api: "loog:extension@0.1.0"`, its `component`,
activation events and capabilities. Private client code owns process launch,
root selection, protocol language IDs and initialization. Programs are package
executables or come from declared runtime dependencies; launch still requires
workspace trust. General SDK APIs wrap Loog services and contain no language client.

All current language service recipes use typed providers. The retired `servers`
declaration is rejected by the host. Each manifest declares its minimum Loog
version.

## Platforms

A package for a server or runtime holds that platform's program. Highlight, themes and
highlight queries are the same everywhere and are built once, as `any`. A version is either `any`
or a set of named platforms, never both.

### File previews

A `loog.preview.*` package registers lowercase suffixes in
`contributes.previews`. Each entry declares a `protocol` of `1` or `2`, a package
or declared runtime `program`, optional fixed `args` and an optional `label` of 1 to 32
characters. Loog uses the label in its "Open as ..." menu item, which shows the file as text or
as this preview; without one it says "Preview". A manifest with a label needs Loog 0.2.305 or
later. The package requests `process.execute-tool`. The renderer receives file bytes and view events from
Loog and supplies its framebuffer. Protocol 2 also lets the renderer contribute
native status bar nodes and handle events from its own buttons. The PDF recipe
provides a reference implementation in `loog.preview.pdf` of
[loog-previews](https://github.com/lius-new/loog-previews).

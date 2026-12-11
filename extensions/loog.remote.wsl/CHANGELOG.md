# Changelog

## 0.1.3

- Folders opened in a distribution now appear in Loog's recent list, beside local
  folders. Choosing one connects to the distribution and opens the folder; removing it
  forgets the folder here too.
- Requires Loog 0.3.310 or newer for the recent list interface.

## 0.1.2

- Corrected the minimum Loog version to 0.2.301, the first release with
  retained command palette entries. The manifest has no upper version limit.

## 0.1.1

- Requires Loog 0.2.310 or newer for the retained command palette entries and
  workspace interfaces used by this release.
- Reduced memory: the plugin no longer starts with the application. It starts on its
  first command, when a saved distribution is chosen in the palette, or when a remote
  workspace is restored. The palette lists the saved distributions from the rows the plugin
  last asked the application to keep (`loog:palette/retained`). The bundled Linux
  agents are stored compressed and inflated while they are sent, and large Agent
  replies are read without an intermediate copy.

## 0.1.0

- Added plugin-owned WSL workspace connections from the command palette, with the
  installed distributions listed by state and version, saved distributions, a
  status bar entry and retry after a failure. Shares its Agent with Remote SSH.
  Requires the matching development Loog palette interface.
- A new distribution asks which folder to open from a path field and file tree;
  `Open Folder…` changes it later. Requires the matching development Loog palette
  interface.
- The distribution needs only a POSIX shell: the static Rust agent (Linux x86_64 and
  aarch64) replaces the Python agent, so Python is no longer required.

# Repository instructions

This repository is the registry: the entries that list Loog's extensions and the
tools that check, sign and publish the index. Extensions live in their own
repositories; do not add extension sources here.

Prefer focused checks for the changed tools. Do not run full regression suites on
each iteration; explain the need before expanding coverage.

Follow the [compatibility code policy](CONTRIBUTING.md#compatibility-code).
Every new or modified compatibility branch or adapter needs a local
`COMPAT(<stable-reason>)` comment covering the supported legacy behavior,
retention reason, replacement, and removal condition. Explicitly state when
no removal version is scheduled; do not invent a deprecation plan. Reassess
existing compatibility paths when touching them, and update compatibility-only
tests, documentation, and markers when removing them. Apply this during code
reviews as well as implementation.

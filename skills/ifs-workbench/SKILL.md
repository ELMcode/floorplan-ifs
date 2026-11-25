---
name: ifs-workbench
description: Query a local Floorplan for IFS Cloud workspace for Core/Cust dependencies, PL/SQL call targets, source findings and release-upgrade evidence.
---

# Query the IFS workbench

Use the IFS index for IFS Cloud source trees. Run commands from the installed fork root, two directories above this file's folder. Keep caches, review copies and graph exports outside every configured source tree. A cache is optional.

Queries run locally, but their output can contain confidential identifiers, signatures or source excerpts. Use private results only in an assistant environment authorized for those sources. When the material must remain on the workstation, use the workbench browser or its approved local inference service.

- For a running workbench, take its loopback port from the launcher. Start with `node ifs/query.mjs status --port PORT` to check releases and freshness. Use the release index from that result.
- For an offline query, replace `--port PORT` with `--config FILE`. To reuse a saved index, run `init --config FILE --cache-dir DIRECTORY` once and supply the same options to later queries. Check `status` after source changes.
- Use `find NAME` to locate the declaration and layer. When several declarations match, use the returned reference with `callers --ref REF`, `callees --ref REF` or `impact --ref REF`. Use `--execution effective` to follow verified Cust dispatch. Indexed `trace PACKAGE.METHOD` supports this choice as well.
- Filter `findings` by `--rule`, `--severity`, `--file` or `--layer`. For upgrades, `changes` compares releases. `replay` forecasts from baseline Cust and target Core, then correlates with delivered Cust changes. State the release, layer and source-line evidence. Distinguish unresolved references, inferred targets and observed delivery edits.

The [workbench guide](../../docs/ifs-workbench.md) covers index setup, replay preparation and native engine validation. The [graph exchange guide](../../docs/ifs-graph-exchange.md) covers previously exported Dependency Map JSON.

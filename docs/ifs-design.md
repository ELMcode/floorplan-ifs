# Floorplan for IFS Cloud

## Baseline and reference

The fork starts from the MIT-licensed Floorplan release `floorplan--v0.11.0` (94f81b4). Its upstream history, agent workflows, offline viewer and ELK layout are the starting point. Floorplan runs without npm dependencies. Its scan targets application languages, imports and HTTP routes, and its viewer receives a complete graph. A full IFS index would overload that interaction model.

IFS Dependency Map v0.5.1 (af7436b) uses a Rust indexing core, Tauri and TypeScript. Its README describes component, file and object navigation, layer-aware resolution, upgrade findings, a PL/SQL execution trace and a compact index for coding assistants. Reported figures for 25R1 are about half a minute for the CLI index and about 90 MB on disk. These are publisher figures for a different workload. The inspected repository does not ship a license. This fork uses it as a technical reference and incorporates no source code, binary or assets from it.

IFS Developer Studio 18 and Update Analyzer are installed on the validation machine. Static extraction is independently implemented from the official IFS documentation, local Marble grammar and file observation. It needs no IDE or Oracle connection.

## Architecture

A local Node.js service reads Core and optional Cust roots for each release. It keeps a version-scoped graph with separate evidence for each physical file and joins the versions using component, artifact kind, logical name and layer. Store raw fingerprints for file evolution. Store declaration signatures and implementation fingerprints for review of overrides. Never serialize complete sources. Use the existing Floorplan viewer to lay out bounded graph slices and retain its navigation conventions. Serve evidence and results on demand from the same local HTTP origin.

Extending the generic Floorplan scanner would bind IFS semantics and confidential source handling to its agent-oriented workflow. A separate desktop stack would require a second runtime and duplicate map interactions. The separate IFS entry point and shared viewer let the generic scanner, viewer and plugins continue to track upstream.

## Implementation and validation

1. Build the read-only scanner and parser. Verify layered lookup, references, evidence, ambiguous and unresolved names and Oracle quoting with synthetic tests.
2. Build searches, bounded graph traversal and release comparison. Verify a changed Core signature, migrated Cust, newly missing targets, cycles and unchanged files across versions.
3. Add the loopback service, interactive IFS index and shared Floorplan maps. Verify the browser, HTTP boundaries, source navigation and reload on synthetic inputs first.
4. Run the complete upstream suite and index all four authorized trees. Record phase times, memory, counts and reference spot checks. Package the Git repository with local feature branches and validated changes integrated into main.

## References

- [Floorplan releases](https://github.com/haydenschmitty/floorplan/releases)
- [IFS Dependency Map](https://github.com/phbronson999/ifs-dependency-map)
- [IFS Cloud 25R2 tailoring overview](https://docs.ifs.com/techdocs/25r2/040_tailoring/100_tailoring_overview/)
- [IFS Cloud 25R2 web customization](https://docs.ifs.com/techdocs/25r2/060_development/022_user_interface/030_aurena_dev//120_handling_customizations/020_create_new_customizations/)

# IFS consultant feature coverage

The IFS workbench shares the Floorplan viewer, graph query API, ELK layout, theme, glossary, tour, flow player and answer board. The original Floorplan codebase and blueprint workflows remain available from the original plugin. The IFS entry point uses separate local source indexes and adds IFS-specific evidence and review tools. [Floorplan workbench guide](ifs-workbench.md)

| Workflow | IFS workbench |
| --- | --- |
| Component map | Core/Cust component metrics and dependencies, including deploy.ini STATIC and DYNAMIC links. |
| Files and objects | Artifact and declaration search, Core/Cust and Touched by Cust filters, pan/zoom graphs and source-line evidence. An Object can be a page, command, entity, projection operation, service routine, generated getter, attribute or relation. |
| Bindings and operations | Client and fragment references, entitysets, singletons, action/function calls, convention-based PL/SVC implementation, package and local routine calls, and SQL relations. |
| Effective layers | Cust overrides link to confidently identified Core counterparts, including definitions in included fragments. Ambiguous overloads and unverified generated definitions retain uncertainty. |
| Dependency review | Fragment cycles, duplicate definitions, missing layer annotations, unresolved targets, missing component connections and DYNAMIC dependencies without a proven guard. Rules provide severity and source evidence where available. |
| Oracle review | Unqualified columns that gain a known second relation following a Cust change, incompatible derived attribute types or lengths, and generated getter provenance. Physical tables and generated views have different modeled columns. Database links can lead to legacy installation scripts that name the table they create. |
| PL/SQL trace | Select branches, nested cases, conditional compilation, loops and handlers. Filter effects and drill into known called routines. Dim steps after a terminal action in the selected scenario. |
| Upgrade comparison | Compare two release pairs, compare previous Core with target Core, inspect inherited declarations and Oracle entity attribute evolution, and check anchors from overtake search/replace macros. |
| Upgrade replay | Pair baseline Cust with target Core for a blind forecast. Then correlate with delivered Cust edits using stable artifact identities and Core or dependency evidence. The UI shows forecasts, delivered changes, and before/after locations. |
| Saved indexes | Optional parsed-record cache per source tree and saved whole-graph cache. Open the saved graph, check source metadata, and refresh changed inputs. |
| CLI and agent workflows | The loopback CLI provides find, callers, callees, impact, unit, trace, findings, status, changes and replay. The map uses Floorplan Ask, context chips and answer boards with local evidence and opt-in local inference. Existing generic Codex and Claude integrations remain available for suitable nonconfidential projects. |
| Screens and API | Browse Marble pages, entitysets, singletons, actions and functions. Follow their declarations and dependencies and inspect the declared service contract. |
| Recent work and plan review | Review recent Cust changes from the selected baseline, pin notes, dismiss or restore findings, make a blueprint with dependencies and acceptance tests, and export offline diagrams. |
| Local distribution | Run in the default browser using the Node.js launcher. The Windows x64 portable package bundles a supported Node.js runtime. |

The workbench infers relationships from source and flags ambiguity where it cannot select a unique target. Oracle dynamic SQL, generated runtime execution, complex overloads, and Core/Cust merges that depend on the generator can be inconclusive. The same limitation affects judgments about why a delivery changed a Cust file. Real authorization rules for an OData endpoint and Oracle compilation remain environment-dependent. Packaging uses a portable archive and a launcher. The workbench does not ship an MSI or replace IFS Developer Studio and Update Analyzer.

The reference behavior was researched using public material for IFS Dependency Map 0.5.1. No code, assets or binaries from that repository are included. [IFS Dependency Map](https://github.com/phbronson999/ifs-dependency-map) · [IFS Cloud layering and update analysis](https://docs.ifs.com/techdocs/25r1/060_development/050_development_tools/110_update_analyzer/010_analyzing_impact/060_layer_impacts/)

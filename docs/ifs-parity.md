# IFS Dependency Map comparison

The comparison targets IFS Dependency Map **v0.5.1** (`af7436b88ae3842891b6f46d0063d2da9bf08847`). The latest published release, the upstream default branch and the local reference checkout pointed to this revision when checked. The public fixture audit below uses the graph embedded in the published demo as its expected result. Command and interface coverage comes from the reference README, CLI entry points, tests and frontend source. [Upstream release](https://github.com/phbronson999/ifs-dependency-map/releases/tag/v0.5.1) · [Reference source at v0.5.1](https://github.com/phbronson999/ifs-dependency-map/tree/v0.5.1)

## Analysis and navigation

On entry to an indexed exploration or delivery workspace, the Workbench groups findings by severity. Each applicable finding offers source, impact map and paired evidence directly. Preparation starts on predicted upgrade risks and links to source findings. On the public SHPORD example, opening the affected source, map or paired evidence took one click each from the indexed landing page.

The fork also flags literal NULL equality and inequality in PL/SQL conditions. A separately labelled set of 50 lines included 24 defective sites, all of which the fork flagged. No other line drew this rule. In a second 28-line set labelled before running the frozen parser, the fork flagged all 15 defective lines and none of the 13 controls. The published Dependency Map 0.5.1 query executable reported zero findings on both synthetic corpora. These results measure this rule; the original fixture coverage and relationship differences are detailed below. Both files from the second set are retained under `tests/fixtures/ifs-null`.

| Reference workflow | Workbench coverage and differences |
| --- | --- |
| Source selection and progress | The launcher accepts Core, Cust or both by configuration or flags. Browser setup offers separate exploration, pre-upgrade and delivery workflows with native Windows folder selection. The browser reports indexing and refresh progress and can cancel an active scan. The reference selects folders inside its desktop window. |
| Components, files and objects | The component directory searches every technical name and deployment description. Four groups show pure Cust, customized Core, Core referenced from Cust, and remaining Core. A component opens its files or graph neighborhood. File and declaration search, layer and Touched by Cust filters and occurrence links support drill-down. The continuous canvas groups the full filtered component and its external neighbors into bands. Jump, search, directional focus and highlight appearance remain available across the full scope. |
| Bindings and layered resolution | Links include client/fragment bindings, entitysets, projection operations, PL/SVC implementations, package and local calls, generated getters, attributes, and SQL relations. Source-layer analysis preserves Core resolution. Effective Cust resolution follows verified overrides and preserves overload ambiguity. |
| Findings | Each finding links to its inspector entry with exact source evidence, rule-specific review guidance and illustrative patterns where the artifact supports a concrete example. Findings can be dismissed and restored locally. **Compare evidence** opens the finding and a distinct related excerpt where available. Release and upgrade diffs offer unified and side-by-side layouts. |
| Oracle checks | Ambiguous unqualified SQL columns, derived attribute datatype/length mismatches, generated getter provenance, and authored/generated physical relation lineage. Findings describe source evidence. Oracle execution, unresolved metadata, dynamic SQL, and generator outcomes require independent validation. |
| PL/SQL trace | Branches, nested cases, conditional compilation, loops, handlers, step filters, and terminal-path dimming use the same trace result in the CLI and workbench. The workbench provides inline callee expansion, trace tabs, and a choice between source-layer and proven effective Cust targets. Both applications support draggable trace columns. Floorplan also provides keyboard placement and a pinned Cust/Core comparison. |
| Upgrade review | Compare two Core releases with the same Cust tree or two independent Core/Cust pairs. Inspect override and overtake bases, routine signatures, entity attributes, changed dependencies and search/replace anchors at source locations. The workbench also supports blind forecast replay against old Cust, followed by correlation with delivered Cust changes. |
| Saved index and source navigation | Local snapshots load ahead of metadata checks. Use Workspace to refresh, reveal the index folder or open a version 1 Dependency Map JSON. The imported graph exposes searchable nodes, direct neighbors, findings and stored evidence. Original indexed workspaces additionally link to verified local sources and VS Code. |
| Distribution and validation | The workbench runs in a local browser and has a Windows x64 portable ZIP, a per-user MSI, and a standalone query executable for assistants. The reference distributes Windows Setup and MSI packages with a WebView desktop shell. Workbench validation can invoke an installed, matching IFS Development Kit engine on an isolated local copy with bounded context. |

The workbench also provides Screens & API browsing, recent Cust changes, local review notes, Floorplan tours, design blueprints, scoped offline diagram exports, and reviewed clipboard context for coding tools. [Workbench guide](ifs-workbench.md)

## Windows desktop walkthrough

The installed v0.5.1 Windows application indexed its own public Core, Cust and previous Core fixtures through its three folder pickers. The native index reported 54 files, 28 units, 105 objects and 148 links. Its default findings sidebar showed 6 errors, 9 warnings and 5 information items in the Cust-related scope. The upgrade-only filter showed 6 items. The counts depend on the selected scope and differ from the single-release audit below.

| Action exercised in the desktop application | Result checked in Floorplan |
| --- | --- |
| Select SHPORD under Components, switch Cust scope, highlight the full chain and inspect its deployment declarations. | The component directory shows four components referenced by Cust code. SHPORD lists all six deployment declarations with matching layer, type, file and line. MPCCOM is declared in both layers and has no direct authored SHPORD reference in Uses. Declaration evidence and authored code references have separate tabs. |
| Open the component file map, inspect external neighbors and switch to objects for a selected file. | The inspector links to a native Floorplan graph of the component's physical files. SHPORD shows 29 owned files and 13 direct external neighbors. File filters can select types, relationships, layer, path or Cust-touched scope. A Cust-only search for ShopOrder produced 8 files with neighbors disabled. Selecting a node opens its indexed artifact. |
| Select the column ambiguity in the upgrade findings sidebar. | The desktop app highlights the files and offers before/after Core evidence and the involved customization. The scoped Workbench Findings tab opens the same fixture issue. Compare evidence, release diffs and upgrade replay provide the related source views. |
| Select the Cust override of Check_Insert___ in Objects, switch to Trace and expand the super call. | The desktop trace displays the Core implementation, nested calls, and a conditional branch. The workbench provides its own trace inspector with inline callee expansion, branch selection and line-linked steps. |

On file and object maps, **IFS layers** groups the current Floorplan graph by application layer, including shared fragments. A verified Cust override and its Core base appear together. **Jump to layer** moves to a readable card in the selected band. Selecting a card lets the user highlight its direct or transitive incoming and outgoing links without losing the surrounding map. The public SHPORD Cust client shows 3 related files and 4 links for direct outgoing references, expanding to 25 related files and 59 links on its full visible chain.

The continuous component map displays the full filtered scope. The optional paged map shows up to 40 owned files and 24 external neighbors at a time. **Follow file links** searches the full release index independently of the current page and its filters. Follow a connection, change direction, retrace a step or open the exact chosen path in Floorplan. The finding inspector places a focused graph beside anchored source evidence. Its impact map can reopen the originating finding. The trace inspector supports a pinned two-routine comparison and a shortcut to an unambiguous executable Core base. Both applications offer highlight appearance controls, band widths and draggable trace columns. Floorplan retains the pinned routine comparison when switching out of its column workspace.

## Command-line coverage

Use `node ifs/query.mjs`. Commands accept offline roots through `--core`, `--cust` or both, or a local workbench `--config`. Query commands also support `--port` with the running workbench. [Reference scanner CLI](https://github.com/phbronson999/ifs-dependency-map/blob/v0.5.1/ifs-depmap/crates/ifsdep-core/src/bin/ifsdep.rs) · [Reference AI query CLI](https://github.com/phbronson999/ifs-dependency-map/blob/v0.5.1/ifs-depmap/crates/ifsdep-core/src/bin/ifsdep-ai.rs)

| Reference command | Workbench command and bounds |
| --- | --- |
| `ifsdep --core … --cust … --strict` | `audit --core … --cust … --strict`. Reports JSON counts and paginated findings. Exit 1 identifies an error matching the selected filters, including errors outside the returned page. |
| `ifsdep --prev-core …` | `audit … --previous-core …` includes upgrade findings on the target, with paths and lines for the old and new declarations where available. `changes` provides a dedicated comparison and `replay` adds the baseline-Cust forecast. |
| `ifsdep --trace FILE LINE` | `trace --source FILE --line LINE` opens one source file without building an index. `trace Package_API.Method` resolves indexed call targets. |
| `ifsdep --json FILE` | Use `node ifs/graph.mjs export --config FILE --out NEW.json` to export a release. Open the JSON in the browser or query it with the graph CLI. Exports preserve portable source labels and Floorplan edge types. [Graph exchange guide](ifs-graph-exchange.md) |
| `ifsdep-ai init` | `init --core … --cust … --cache-dir DIR` saves the Workbench snapshot in an explicit directory outside all input roots. Use the same root options and cache for later queries. The plugin ships a dedicated [IFS query skill](../skills/ifs-workbench/SKILL.md) for authorized agent sessions. The reference uses its own `.idx` format and environment or parent-directory discovery. |
| `ifsdep-ai find`, `unit` | `find NAME` searches artifacts and declarations. `unit NAME` returns layered artifacts, their members, links and findings. |
| `ifsdep-ai callers`, `callees`, `impact` | `callers NAME`, `callees NAME`, `impact NAME` accept `--depth`, `--limit`, `--layer`, and `--execution effective`. For multiple declarations, choose a returned `--ref`. |
| `ifsdep-ai trace` | `trace NAME`, `trace --ref REF` or `trace --id ID --line LINE`. `--select` accepts a JSON object of scenario choices. `--execution effective` follows proven Cust dispatch. |
| `ifsdep-ai findings`, `status` | `findings` accepts `--file`, `--unit`, `--rule`, `--severity`, `--layer` and `--limit`. `status` reports the saved snapshot's input freshness before relying on its evidence. |

The published Windows `ifsdep-ai.exe` was also exercised directly against the public Core/Cust fixtures after checking its release SHA-256. Its `init` reported 54 files, 28 units, 105 objects, 148 links and 19 findings. All eight query commands ran against that index. The detailed relationship audit below uses the published graph so both declaration identity and source location can be checked repeatedly.

## Reproduce the public fixture audit

From the fork root, pass a separate checkout of the reference tagged `v0.5.1` to the audit tool. It compares the published demo with the Core and Cust fixtures in place. The two-release CLI example also reads the previous Core. The fixture code and graph stay in that checkout.

```powershell
$reference = '..\..\work\reference-ifs-dependency-map'
git -C $reference rev-parse HEAD
node tools/ifs-reference-audit.mjs $reference
$fixtures = Join-Path $reference 'ifs-depmap/fixtures'
node ifs/query.mjs audit --core "$fixtures/core" --cust "$fixtures/cust" --previous-core "$fixtures/prev-core" --limit 3
node ifs/query.mjs audit --core "$fixtures/core" --cust "$fixtures/cust" --strict --limit 1
$LASTEXITCODE
node --test tests/ifs-query-offline.test.mjs tests/ifs-trace-api.test.mjs
```

| Public fixture comparison | Result |
| --- | --- |
| Indexed source files | 54/54 |
| Reference findings at the exact file and line | 19/19. The workbench also emits 13 generic `UNRESOLVED` findings. |
| Direct typed object relationships and exact source declaration identities | 94/94 for each. |
| Object target artifact and declaration among defined targets | 81/86 exact for each. Five link to a verified active declaration with the reference declaration as its base. The other 8/8 targets have definition-less typed matches. |
| Object occurrences at the published file and line, independent of target declaration | 92/94 (`exactOccurrenceLocations`). The two different anchors describe the same authored call. |
| Object occurrence and target together | 79/86 defined targets also match the occurrence (`exactDefinedTargetOccurrences`). Including the 8 typed targets without published definitions gives 87/94 (`exactLocations`). Including the five verified alternatives gives 92/94 (`exactEvidenceAnchors`). |
| Direct typed relation-source edges and exact occurrence locations | 16/16 for each. All 14 defined targets match the exact declaration and two have definition-less typed matches. |
| Strict offline audit | Exit 1 on the public fixture with `--limit 1`. The single-release counts are 7 errors, 24 warnings and 1 info finding across both layers. |
| Cust-only offline audit | Indexed all 19 Cust fixture files with `--cust` alone. Restore and layer isolation are checked with a synthetic snapshot and a loopback workbench. |

### Five target differences with matching source lines

The table names files relative to the public fixture. The JSON report includes the full layer and path. Each row represents one published graph edge. Two pairs of rows share the same override.

| Relationship | Authored occurrence in Cust | Floorplan effective target | Published target and evidence |
| --- | --- | --- | --- |
| `Get_Ti_Vendor___` calls `Get` | `ShopOrder-Cust.plsql:65` calls `Shop_Order_API.Get(order_no_)`. | `ShopOrder-Cust.entity:3` names the Cust model. | `ShopOrder.entity:15` names the Core model. The two model declarations share a layer link and the inferred signature `ORDER_NO_ IN TEXT RETURN PUBLIC_REC`. |
| `ShopOrderGroup` binds to `ShopOrder` | `ShopOrder-Cust.client:9` declares the group `for ShopOrder`. Line 4 names the projection. | `ShopOrderHandling-Cust.projection:11` declares the entity beneath `@Override` on line 10. | `ShopOrderHandling.projection:22` declares the overridden Core entity. |
| `TiShopOrderVendor` binds to `ShopOrder` | `ShopOrderHandling-Cust.projection:26` declares `using ShopOrder`. | `ShopOrderHandling-Cust.projection:11` is the local entity override. | `ShopOrderHandling.projection:22` is its same-unit Core base. |
| `TiTracebackLineSet` refers to `TiTracebackLine` | `TiTracebackHandling-Cust.projection:10` declares the entityset `for TiTracebackLine`. | `TiTracebackHandling-Cust.projection:17` declares the local entity beneath `@Override` on line 16. | `TiTraceback-Cust.fragment:10` declares the base entity. The projection includes this Cust fragment on line 7. |
| `Recalculate` binds to its owning `TiTracebackLine` | `TiTracebackHandling-Cust.projection:21` declares the action inside the entity. | `TiTracebackHandling-Cust.projection:17` opens the containing entity. | `TiTraceback-Cust.fragment:10` declares the base entity reached through the same include on line 7. |

The reference builder emits one generic `Get` per logical unit and assigns it to the first model after sorting Core ahead of Cust. Its ordinary Marble binding lookup accepts unmodified declarations. Floorplan resolves the generated call in the caller's layer and the four Marble relationships to declarations in the effective projection. The audit accepts an explicit override only with a unique override edge to the published declaration and a layer or include path to its file. For the generated method it checks the direct Core model layer and matching signature. These are source-based checks. The fixture contains the model inputs for the generated getter. [Generated getters in the reference builder](https://github.com/phbronson999/ifs-dependency-map/blob/v0.5.1/ifs-depmap/crates/ifsdep-core/src/build.rs#L295-L338) · [Marble resolution in the reference builder](https://github.com/phbronson999/ifs-dependency-map/blob/v0.5.1/ifs-depmap/crates/ifsdep-core/src/build.rs#L565-L594)

### Two source-line differences with matching targets

`Get` and `Get_Primary_Vendor` both depend on the same authored call to `Supplier_Part_API.Get_Primary_Vendor_No` at `ShopOrder-Cust.entity:15`. The published demo anchors both edges at the attribute name `PrimaryVendor` on line 18. Both tools resolve the call to the function at `SupplierPart.plsql:10`. The two graph-edge differences therefore describe one authored call site. [Cust entity source](https://github.com/phbronson999/ifs-dependency-map/blob/v0.5.1/ifs-depmap/fixtures/cust/shpord/model/shpord/ShopOrder-Cust.entity#L12-L21) · [Core function](https://github.com/phbronson999/ifs-dependency-map/blob/v0.5.1/ifs-depmap/fixtures/core/shpord/source/shpord/database/SupplierPart.plsql#L10) · [Published demo](https://phbronson999.github.io/ifs-dependency-map/)

These fixtures cover specific examples. They leave runtime, other release trees, and generator-dependent members outside the comparison. A source graph can leave a particular dynamic call, generated member, overload, or reason for a delivered Cust change indeterminate. The reference documents gaps around state events, generated virtual tables and certain connection guards. [Reference scope and limitations](https://github.com/phbronson999/ifs-dependency-map/tree/v0.5.1#not-done-yet) · [IFS Cloud layering and update analysis](https://docs.ifs.com/techdocs/25r1/060_development/050_development_tools/110_update_analyzer/010_analyzing_impact/060_layer_impacts/)

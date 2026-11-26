# Floorplan for IFS Cloud

The IFS workbench reads a Core tree, a Cust workspace, or both. To compare releases, configure two entries in chronological order. It runs in a local browser with the ELK layout engine and Floorplan navigation. Use Node.js 22 or later. Compatibility tests also run on Node.js 18.20.8. There are no npm packages to install.

## Start the workbench

The Windows launcher opens the guided workspace picker. **Explore sources** accepts Core, Cust or both. **Prepare an upgrade** takes the previous Core, the current Cust and the target Core. The workbench indexes the same Cust against both Core releases and opens the predicted risks immediately. **Verify a delivery** takes a fourth folder containing the adapted Cust and opens Upgrade replay. Release labels default to Core version metadata where available. All three workflows read their source folders in place.

For the same assessment on the command line use `node ifs/workbench.mjs --previous-core PREVIOUS --cust CURRENT_CUST --core TARGET`. Add `--previous-cust ORIGINAL_CUST` and pass the delivered Cust to `--cust` for delivery review. In a two-Core configuration with only the previous Cust specified, the workbench projects it onto the target Core. Identical Cust paths are preparation and cannot provide independent delivery evidence. The server and offline query CLI use the same distinction.

**Components → Open file map** opens the [continuous component canvas](ifs-continuous-canvas.md). The paged map remains available for native Floorplan file walks and exports.

When the adapted sources arrive, open **Compare → Add delivered Cust…** in an existing preparation workspace. Enter the separate delivered folder. Floorplan keeps the two Core selections and the original Cust, refreshes the index and opens the delivery review. This changes the running session. To reuse the four folders after exit, supply them in a local workspace configuration.

From the repository root, use an existing IFS checkout.

```powershell
npm.cmd run ifs -- --core 'C:\path\to\core\checkout' --cust 'C:\path\to\custom\workspace' --label '25.2.6'
```

To inspect a Cust workspace on its own, use `--cust DIRECTORY` or a configuration entry containing `label` and `cust`. Findings and references in that mode are scoped to the indexed workspace. Add the matching Core checkout to resolve inherited declarations and run Core upgrade analysis.

For an upgrade, save a JSON file outside both checkouts. Relative paths resolve from the directory containing the configuration file. The first entry is the baseline and the second is the target.

```json
{
  "releases": [
    { "label": "Previous", "core": "D:/ifs/previous/core", "cust": "D:/ifs/previous/cust" },
    { "label": "Current", "core": "D:/ifs/current/core", "cust": "D:/ifs/current/cust" }
  ]
}
```

```powershell
npm.cmd run ifs -- --config '..\ifs-workspace.local.json'
```

Open the printed `http://127.0.0.1:<port>/` address. The release picker controls Explore and Findings. The Compare view uses both configured releases. Use Ctrl+C in the terminal to stop the service. Restart the service after editing the configuration file.

Pass `--cache-dir <directory>` to reuse parsed results and restore a saved graph across sessions. Choose a private directory outside every configured IFS input tree. The cache contains artifact names, declaration signatures, source locations, dependency references and fingerprints. It uses file size, modification time and change time for invalidation. The parser version participates in the cache key. Source evidence always checks the content fingerprint. Start without the cache option for a full independent parse.

`--setup --open` opens the workspace picker in the default browser. Use `--setup-ui` to open the printed setup address yourself. Plain `--setup` retains the terminal prompts and the Windows folder picker via `?`. The Windows portable distribution includes Node.js. It reads a local `ifs-workspace.local.json` alongside the launcher when present and opens guided setup otherwise.

For a two-Core comparison with the same Cust tree on both sides, add `--previous-core DIRECTORY` to a single-release command. Add `--previous-cust DIRECTORY` when a separate baseline Cust tree is available.

## Inspect and compare

Use **Workspace** to check source freshness, reindex, open a saved Dependency Map JSON or reveal the configured index folder. During a scan, **Cancel scan** stops at the next available checkpoint. Choose **Workspace → Reindex** to restart.

- **Explore** searches artifact names and paths across the active release. Enable **Symbols** to include matching declarations. Select an artifact to inspect incoming and outgoing links, declarations and findings. Line references open a bounded source excerpt. VS Code links are available where its URL handler is installed.
- **Components** lists every indexed component. Search by technical name or deployment description. Choose a component to inspect its deployment declarations, direct incoming and outgoing code references, artifact types or findings. A declaration links to its exact Core or Cust source line. **Open file map** shows the component's files and direct external neighbors. Use **File filters** for types, links, layer and search, or page through large components. **IFS workbench** returns to the component inspector.
- The file inspector has one reading pane. **Dependencies** and **Used by** group references by physical file. Expand a group to see its individual source lines. **Declarations**, **Findings** and **Tools** each have their own tab. Use the back link, Escape or browser Back to return to the previous file or result list. Browser Forward reopens the next file.
- **Impact graph** starts with one artifact. Choose incoming, outgoing or both directions, a depth and a relationship type. Switch on **IFS layers** to arrange the visible client, projection, service, PL/SQL, data and supporting artifacts into bands. A verified Cust/Core pair shares a column. **Jump to layer** moves to a readable card. Choose **Fit entire map** to return to the overview.
- Select a file or object to highlight **Direct links** or the **Full chain** in the current map. For a connection outside the displayed page, use **Follow file links**. Choose **Uses** or **Used by**, filter by name or path, and select the next file. Breadcrumbs retrace the steps. **Map this path** opens the exact sequence with source-line evidence, including steps followed in reverse.
- **Findings** starts with Cust and its directly affected artifacts. Select a finding to see a focused graph beside an excerpt with the reported line marked. The inspector distinguishes graph relationships, inferred links and independent evidence locations. **Compare evidence** shows two related excerpts where available. Compare and Upgrade replay can open the same inspector with release-specific source diffs. **Open impact graph** expands the neighborhood and **Back to finding** restores the evidence. Notes and decisions persist outside the inputs if the optional cache directory is configured.
- **Compare** shows added, removed, modified and confidently paired moved artifacts. It highlights lost dependencies, Core declarations with changed signatures or missing members still referenced through a resolved package, changed overridden views, changed overtaken implementations and new Core attributes that collide with Cust. Open **Diff** for a bounded source comparison and select **Side by side** under **Layout** to align the old and new lines. A contract alert includes evidence from both Core versions. A change in a captured signature calls for a compatibility review.
- **Dependency paths** finds the shortest directed path between two resolved artifacts. Pick the endpoints by name or from an artifact's detail pane. Open the path in Floorplan for a guided flow through the links.
- **Objects** follows individual declarations, including client commands, actions, implementation methods, calls, tables, views and generated getters. Use **Resolution** to follow proven Cust dispatch or inspect the original source-layer references. **Screens & API** browses Marble pages and projection contracts. **PL/SQL trace** follows indexed call targets, opens generated declarations as source evidence, and shows relation effects from literal dynamic SQL. SQL constructed from runtime values remains an explicitly unresolved step.
- **Upgrade replay** constructs a forecast from old Cust and target Core before reading the delivered changes for correlation. It flags inherited contracts and implementations, component findings and misplaced search anchors. Review the observed Cust changes with or without forecast alerts and open both sides of a diff.

Under **Observed Cust changes**, **Equivalent instructions** identifies a supported comparison where comments or formatting changed. **Empty layer removed** identifies a storage artifact containing only the Cust layer declaration. **Forecast on a related artifact** opens a separate prediction on a uniquely resolved companion when the recorded ownership and removal conditions hold. The forecast total counts independent predictions.
- **Blueprint** prepares a deployment or development change, records prerequisites and acceptance tests, checks cycles, and renders an offline Floorplan plan. To start with a known artifact, use **Add to blueprint** in its detail pane.

Finding guidance and examples support manual review. Use the linked declaration, supporting evidence and target release to validate any change. [Component deployment profiles](https://docs.ifs.com/techdocs/25r2/060_development/027_base_server_dev/007_concepts/150_deploy_ini/) · [Dynamic dependencies](https://docs.ifs.com/techdocs/25R2/060_development/050_development_tools/002_developer_studio/030_reference/950_dcd_and_conditional_compilation/) · [Customization best practices](https://docs.ifs.com/techdocs/25r2/040_tailoring/400_customization/010_customization_best_practices/) · [Oracle ambiguity rules](https://docs.oracle.com/en/error-help/db/ora-00918/)

The CLI returns structured JSON through the running workbench with `--port`, or directly from local roots with `--config`, `--core` or `--cust`. Use `init --cache-dir DIR` to save an index and `audit --strict` for an error exit status on matching findings. For a single PL/SQL file, use `trace --source FILE --line LINE`. The indexed trace picker accepts package and routine names. Its **Call targets** selector switches between proven effective Cust dispatch and physical source-layer targets. [CLI and feature comparison](ifs-parity.md)

In **PL/SQL trace**, open a routine and choose **Pin for comparison**. Open a second routine and choose **Compare with pinned**. You can switch indexed releases between selections. Each side shows its release, layer, source path and declaration line, and keeps its own branch and effect selections. When a Cust routine has an exact executable Core base, **Compare with Core base** opens the pair directly. A resolved `super` step offers the same comparison. Use **Close comparison** to return to a single trace, or browser Back and Forward to revisit a comparison while its tabs remain open. Reindexing clears trace selections.

Choose **Arrange in columns** from a single trace or a comparison. At a call site, **Open in column** places the callee beside its caller. **Called by** opens the caller's source at that line. Search **Add a routine column** to include another routine, or select an open trace tab to bring its column into view. Drag a column header horizontally or vertically. You can also select its header for move buttons or use the arrow keys while the header has focus. **Align columns** straightens the layout in its current order. **Return to comparison** restores the original pair with its branch selections. On a narrow screen, scroll horizontally within the trace workspace.

```powershell
node ifs/query.mjs --port 47917 find CustomerOrder.ReleaseOrderCommand
node ifs/query.mjs --port 47917 callees CustomerOrder.ReleaseOrderCommand --depth 4
node ifs/query.mjs --port 47917 trace Customer_Order_API.Get --layer Core
node ifs/query.mjs --port 47917 findings --layer touched
```

## Local AI

The generic Floorplan plugin retains its original Ask workflow for projects the user can submit to their chosen provider. The IFS workbench enables its own **Ask local AI** panel only when an inference port is supplied. Start a trusted local llama.cpp server with a GGUF model already on your machine.

```powershell
llama-server -m 'D:\models\model.gguf' --alias ifs-local --host 127.0.0.1 --port 8088
npm.cmd run ifs -- --config '..\ifs-workspace.local.json' --local-ai-port 8088
```

The optional integration posts the question and a bounded list of indexed facts to the loopback model. Source bodies, filesystem paths and credentials stay in the workbench. The workbench uses no external inference endpoint or remote fallback. Verify that the inference service you choose runs locally. Evidence labels such as `[E2]` link back to the original line in the workbench. Floorplan's map Ask also presents indexed facts directly if no local model is configured. [llama.cpp server documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

## Installed IFS engine diagnostics

Install the official **IFS Cloud Development Kit** extension for VS Code or a compatible editor. From its command palette, run **IFS: Select Code Generator Target Version** and select a target offered by IFS. Open **IFS engines** in the workbench to check the status of each release, and choose **Refresh local engines** after an installation. That refresh reads the installed Kit cache without rebuilding the source index.

**Automatic** reads the release from Core’s `fndbas/source/version.txt`. For component-only trees it uses a recognizable release label or Core folder name. For example, `25.2.7` prefers an installed `25R2-SU7` build and falls back to `25R2-GA`. An explicit `studio.target` pins the target. Within a target, automatic selection uses the highest available local build version, unless `studio.jar` pins the generator. The dialog identifies the release evidence, target, build and installation source.

Use **Validation engine for this session** to select another compatible installed build. The selection applies to that release until the workbench process exits or you switch to **Automatic**. Refreshing the inventory preserves the selection. If the selected file changes or disappears, pick a build again. **Installed engines and IFS download catalogue** lists local copies separately from the Kit's saved catalogue. **Download from IFS** opens the official generator URL on your click. The Kit also supports installing through its command palette. The workbench itself reads local metadata during discovery and refresh. [IFS Cloud Development Kit instructions](https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit)

The workbench discovers the Kit’s signature verifier and Java 11 or later. Set `JAVA_HOME` for a separate Java installation or add its `bin` directory to `PATH`. To retain multiple licensed generators for the same target, list your local archives under `studio.builds` with the build versions supplied by IFS. The installed Kit's `metadata.json` provides build labels for managed copies. Each verification checks the JAR signature and the engine's own target response.

```json
{
  "releases": [
    {
      "label": "25.2.6",
      "core": "D:/ifs/core",
      "cust": "D:/ifs/cust",
      "studio": {
        "target": "25R2-GA",
        "java": "C:/path/to/jdk/bin/java.exe",
        "builds": [
          { "target": "25R2-GA", "build": "25.2.0.0938.LSP.20260707", "jar": "D:/ifs-tools/archive/25R2-GA/ifs-dev-buildtasks.jar" }
        ]
      }
    }
  ]
}
```

Select a source artifact, open **Tools**, then choose **Run IFS validation**. The workbench validates the generator signature with the verifier installed by the Kit and checks the target reported by the server before opening the document. It stages the selected file, reachable model context and available component descriptors in a temporary local directory. Diagnostics link back to the indexed source. The session uses standard input and output, no database settings, and cleans up its staged files. The portable ZIP includes the workbench and Node runtime. Obtain IFS engines through the official Kit under the applicable IFS license.

### Review an older target in Developer Studio

On the tested installation, Developer Studio 18's launcher help listed project opening and a Java language server. Its generated synthetic 23R2 project's `ant -projecthelp -verbose` listed compilation and distribution targets. Neither listed an unattended IFS Static Code Analysis action. Starting the base Studio module `ifs-dev-buildtasks-ifsapp.jar` (build `25.2.0830`) as a standalone language server in that isolated project exited with code 1 and reported a missing main manifest attribute. The installed Kit catalogue had no 23R2 engine. For this installation the verified route is the IDE's **Static Code Analysis…** action in a matching offline project. [IFS Static Code Analyzer](https://docs.ifs.com/techdocs/26r2/060_development/050_development_tools/002_developer_studio/030_reference/800_static_code_analyzer/) · [IFS Developer Studio target versions](https://docs.ifs.com/techdocs/26r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/)

Use **Tools → Download Studio review copy** in an artifact when your installed Developer Studio offers the target. This works independently of the VS Code generator catalogue. The November 2026 catalogue started at 25R1. IFS also documents older IDE targets including 23R2-GA and 22R2-GA. The **IFS engines** dialog shows the requested target for each release. Check its availability in the project wizard on the reviewing machine.

On Windows, **Tools → Prepare copy and open Studio** prepares the same bounded files in a new local review folder outside the indexed repositories, then opens a generic guide in a separate Studio profile. Floorplan displays the exact review folder and selected source so you can copy the paths into your approved offline Studio session. The launch passes only the guide to Studio. It leaves project creation, target confirmation and Static Code Analysis to the operator. The profile uses separate settings and cache directories with startup plugin update checks disabled. Use your organization's offline isolation before opening any staged source. [NetBeans launcher options](https://github.com/apache/netbeans#some-useful-launcher-options) · [NetBeans Plugin Manager settings](https://netbeans.apache.org//wiki/main/wiki/FaqPluginManagerCustomization/)

Repeated clicks on the same review share the copy while it is being prepared. Other reviews use fresh folders, and an already running guide can stay open. Close the offline review project before deleting its staged folder. The open action retains that folder for you to use after Floorplan exits. On a detected launcher failure, Floorplan still shows the staged folder for manual review.

1. Extract the ZIP in a separate local folder. It contains source from the selected artifact and its available dependencies and should be handled with the same confidentiality as the workspace.
2. Follow the included README to open the staged sources in an isolated IFS project. Confirm the exact target before reviewing the file. Some Developer Studio editions require a configured connection to finish the new-project wizard. Reuse an appropriately configured isolated review project if your installation requires it.
3. In the editor or Projects pane, choose **Static Code Analysis…** on the file. Inspect the findings in **Output**. The IDE performs this check locally. The export itself records no validation result.

For an **IFS Customization Project**, prepare a separate local copy of the full matching IFS Core release. In the wizard, use the ZIP's extracted project directory for the Cust workspace and select the complete release checkout for **Core Files**. The archive's bounded Core files retain the evidence used by Floorplan. Developer Studio can require release files outside that selection. [IFS customization project setup](https://docs.ifs.com/techdocs/ale/en/020_build_studio/030_customer_solution_development/020_developing-with-devstudio/)

For a PL/SQL implementation, the native analyzer can require its companion model and the component's `deploy.ini`. The workbench looks for both within the indexed component and reports missing or ambiguous context in the download instructions. Developer Studio 18 was tested with separate 22R2-GA and 23R2-GA projects. Each opened an extracted workbench ZIP containing synthetic PL/SQL, its entity model and a component descriptor. The native analyzer returned the Priority 2 CompareWithNull diagnostic at line 5 for both targets with the project database disconnected.

The copied context is bounded to 32 files and 3 MiB in total. Consult the manifest for the exact inputs and any context limit. Findings that depend on a component outside this copy require a fuller isolated project. [Studio target versions](https://docs.ifs.com/techdocs/25r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/) · [Studio Static Code Analyzer](https://docs.ifs.com/techdocs/26r2/060_development/050_development_tools/002_developer_studio/030_reference/800_static_code_analyzer/)

The result applies to the selected source and the staged context. An empty list means the engine published no diagnostics for this check. Complete model generation, a build of the deployed configuration, Oracle compilation and dynamic SQL execution require their respective environments. [IFS Cloud Development Kit](https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit) · [IFS development tools licence](https://developer.ifs.com/assets/pages/development_license_agreement.pdf) · [Developer Studio target versions](https://docs.ifs.com/techdocs/25r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/)

## Interpretation

In **Upgrade replay**, open **Delivery Continuity readiness** for targets from 25R2 onward. The report first identifies retained, moved, changed or absent Cust CDB files. For changed or absent scripts it checks indexed baseline and target Core and Cust sources for matching statements, related SQL and same-table column or key declarations. Statement comparison preserves literals, predicates and hints. Source links show whether a target occurrence was already present at the same baseline path. The report gives supported schema evidence including modeled columns and primary keys, declared SQL types, and captured differences. Review historical DML execution, deployment order, procedural context, substitution values and generated database behavior separately. Check whether the customer enables Delivery Continuity before applying its rules. [Delivery Continuity FAQ](https://docs.ifs.com/techdocs/25R2/060_development/027_base_server_dev/225_reduced_downtime_delivery/900_faq/) · [Migrating from CDB files](https://docs.ifs.com/techdocs/26R1/060_development/027_base_server_dev/225_reduced_downtime_delivery/020_code_changes/020_uptime_changes/010_migrating_cdbs/)

From **Observed Cust changes**, select **Check CDB operations** to open the matching script directly. Expand its source evidence to compare target and prior locations. If the panel samples a large result, it prioritizes operations with newly located statements and schema declarations.

The model represents physical Core and Cust artifacts, with generated names and conventional links marked as inferred. It resolves recognized Marble declarations, fragment chains, component connections, projection implementations, XML entity references, explicit package calls, common Oracle relation references and Script-A-Rest service calls in `.mkd` files. It keeps deploy.ini STATIC and DYNAMIC values as evidence. Names are resolved from the visible layers with an explicit component preferred where provided. Multiple matching artifacts are reported as ambiguous.

Dynamic SQL, full Oracle name resolution, generated inheritance, overlay merge semantics, PL/SQL control flow, macro expansion, deploy-time dependency guards and build/runtime compilation require additional context. The workbench does not execute source, generate IFS code, connect to Oracle or replace Developer Studio. A displayed dependency path is a static path between indexed artifacts. The diff shows a local window around the selected declaration or first changed line.

## Develop and validate

```powershell
npm.cmd test
node tools/checksums.mjs --check .
node tools/ifs-benchmark.mjs --config '..\ifs-workspace.local.json'
node tools/ifs-reference-audit.mjs 'path\to\ifs-dependency-map'
```

Use the same external `--cache-dir` on two benchmark invocations to measure the first cache build and warm reuse. The benchmark emits aggregate timings and counts. The checksums list covers the plugin and the workbench.

The repository preserves the upstream Floorplan tag and Git history. `upstream` is the reference for future fetches. Develop on `feat/<name>` or `fix/<name>` and integrate validated changes on local `main`. See the upstream development guide for the original scanner and agent workflows. [Developing Floorplan](development.md)

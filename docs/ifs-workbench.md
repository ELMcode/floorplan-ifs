# Floorplan for IFS Cloud

The IFS workbench reads a Core tree, a Cust workspace, or both. To compare releases, configure two entries in chronological order. It runs in a local browser with the ELK layout engine and Floorplan navigation. Use Node.js 22 or later. Compatibility tests also run on Node.js 18.20.8. There are no npm packages to install.

## Start the workbench

The Windows launcher opens the guided workspace picker. **Explore sources** accepts Core, Cust or both. **Prepare an upgrade** takes the previous Core, the current Cust and the target Core. The workbench indexes the same Cust against both Core releases and opens the predicted risks immediately. **Verify a delivery** takes a fourth folder containing the adapted Cust and opens Upgrade replay. Release labels default to Core version metadata where available. All three workflows read their source folders in place.

For the same assessment on the command line use `node ifs/workbench.mjs --previous-core PREVIOUS --cust CURRENT_CUST --core TARGET`. Add `--previous-cust ORIGINAL_CUST` and pass the delivered Cust to `--cust` for delivery review. In a two-Core configuration with only the previous Cust specified, the workbench projects it onto the target Core. Identical Cust paths are preparation and cannot provide independent delivery evidence. The server and offline query CLI use the same distinction.

**Components → Open file map** opens the [continuous component canvas](ifs-continuous-canvas.md). The paged map remains available for native Floorplan file walks and exports.

On the component map, select a component and choose **Open file map**, or double-click its card. Select a file and choose **Open file impact map** to follow its dependencies. **View source** reads a line-numbered excerpt from the indexed file. **Open in VS Code** hands the verified file and line to the local editor. Return to the preceding map to restore the selection and filters.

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

Open **Source index** in the navigation to check source freshness, reindex or reveal the configured index folder. **Open saved graph** beside the component map opens a saved Dependency Map JSON. During a scan, **Cancel scan** stops at the next available checkpoint. Choose **Source index → Reindex** to restart.

- **Explore** searches artifact names and paths across the active release. Enable **Symbols** to include matching declarations. Select an artifact to inspect incoming and outgoing links, declarations and findings. Line references open a bounded source excerpt. VS Code links are available where its URL handler is installed.
- **Components** lists every indexed component. Search by technical name or deployment description. Choose a component to inspect its deployment declarations, direct incoming and outgoing code references, artifact types or findings. A declaration links to its exact Core or Cust source line. **Open file map** shows the component's files and direct external neighbors. Use **File filters** for types, links, layer and search, or page through large components. **IFS workbench** returns to the component inspector.
- The file inspector has one reading pane. **Dependencies** and **Used by** group references by physical file. Expand a group to see its individual source lines. **Declarations**, **Findings** and **Tools** each have their own tab. Use the back link, Escape or browser Back to return to the previous file or result list. Browser Forward reopens the next file.
- **Impact graph** starts with one artifact. Choose incoming, outgoing or both directions, a depth and a relationship type. Switch on **IFS layers** to arrange the visible client, projection, service, PL/SQL, data and supporting artifacts into bands. A verified Cust/Core pair shares a column. **Jump to layer** moves to a readable card. Choose **Fit entire map** to return to the overview.
- Select a file or object to highlight **Direct links** or the **Full chain** in the current map. For a connection outside the displayed page, use **Follow file links**. Choose **Uses** or **Used by**, filter by name or path, and select the next file. Breadcrumbs retrace the steps. **Map this path** opens the exact sequence with source-line evidence, including steps followed in reverse.
- On the standard Floorplan map, **Used by** lists incoming peers and **Depends on** lists outgoing peers. Each peer appears once per direction. The colored labels show the relationship types and their occurrence counts. **Show more** reveals the next group on the map. **Browse full index** includes connections outside the current map or page. Offline HTML includes the connections saved with that map.
- Component and file cards report physical files, source lines and `.projection` files. Core and Cust versions count as separate files. The number of HTTP operations exposed by a deployed projection requires deployment metadata. Object cards identify the source file. The object map overview counts each source file and its lines once even when several objects share it.
- **Findings** starts with Cust and its directly affected artifacts. Select a finding to see a focused graph beside an excerpt with the reported line marked. The inspector distinguishes graph relationships, inferred links and independent evidence locations. **Compare evidence** shows two related excerpts where available. Compare and Upgrade replay can open the same inspector with release-specific source diffs. **Open impact graph** expands the neighborhood and **Back to finding** restores the evidence. Notes and decisions persist outside the inputs if the optional cache directory is configured.
- **Compare** shows added, removed, modified and confidently paired moved artifacts. It highlights lost dependencies, Core declarations with changed signatures or missing members still referenced through a resolved package, changed overridden views, changed overtaken implementations and new Core attributes that collide with Cust. Open **Diff** for a bounded source comparison and select **Side by side** under **Layout** to align the old and new lines. A contract alert includes evidence from both Core versions. A change in a captured signature calls for a compatibility review.
- **Dependency paths** finds the shortest directed path between two resolved artifacts. Choose **Browse** at either endpoint to page through the selected release. Narrow the list by component, layer or text. You can also set an endpoint from an artifact's detail pane. Open the path in Floorplan for a guided flow through the links.
- **Objects** follows individual declarations, including client commands, actions, implementation methods, calls, tables, views and generated getters. Use **Resolution** to follow proven Cust dispatch or inspect the original source-layer references. **Screens & API** browses Marble pages and projection contracts. **PL/SQL trace** follows indexed call targets, opens generated declarations as source evidence, and shows relation effects from literal dynamic SQL. SQL constructed from runtime values remains an explicitly unresolved step.
- **Upgrade replay** constructs a forecast from old Cust and target Core before reading the delivered changes for correlation. It flags inherited contracts and implementations, component findings and misplaced search anchors. Review the observed Cust changes with or without forecast alerts and open both sides of a diff.

Under **Observed Cust changes**, **Equivalent instructions** identifies a supported comparison where comments or formatting changed. **Empty layer removed** identifies a storage artifact containing only the Cust layer declaration. **Forecast on a related artifact** opens a separate prediction on a uniquely resolved companion when the recorded ownership and removal conditions hold. The forecast total counts independent predictions.
- **Blueprint** prepares a deployment or development change, records prerequisites and acceptance tests, checks cycles, and renders an offline Floorplan plan. To start with a known artifact, use **Add to blueprint** in its detail pane.

Choose a component from the active release, then search for a Core or Cust file. For work that has not been implemented, keep a planned path or create a new component. **Artifact impact** reopens the linked file on its map. Attach a PL/SQL unit test, service test or Test-A-Rest Markdown test. Suggested tests explain the matching evidence. Record the outcome, time and observations from your own run. A changed, missing or out-of-date source flags the evidence for review when you reopen or export the plan.

Give the change an optional project reference such as a CRIM or ticket ID. **Save or open an editable draft** downloads a local JSON file, including unfinished steps. Open the file to resume the plan across sessions. **Undo** restores the form that was open before importing. The HTML blueprint map is the shareable, read-only view of a reviewed plan.

Finding guidance and examples support manual review. Use the linked declaration, supporting evidence and target release to validate any change. [Component deployment profiles](https://docs.ifs.com/techdocs/25r2/060_development/027_base_server_dev/007_concepts/150_deploy_ini/) · [Dynamic dependencies](https://docs.ifs.com/techdocs/25R2/060_development/050_development_tools/002_developer_studio/030_reference/950_dcd_and_conditional_compilation/) · [Customization best practices](https://docs.ifs.com/techdocs/25r2/040_tailoring/400_customization/010_customization_best_practices/) · [Oracle ambiguity rules](https://docs.oracle.com/en/error-help/db/ora-00918/)

The CLI returns structured JSON through the running workbench with `--port`, or directly from local roots with `--config`, `--core` or `--cust`. Use `init --cache-dir DIR` to save an index and `audit --strict` for an error exit status on matching findings. For a single PL/SQL file, use `trace --source FILE --line LINE`. In **Dependency paths**, choose **Browse** under **Starting artifact** and **Destination artifact**. In **PL/SQL trace**, choose **Browse routines**. These pickers list indexed items before you type and support component and layer filters. **Try example** runs the corresponding view with an evidenced dependency or routine from the selected release when available. Its **Call targets** selector switches between proven effective Cust dispatch and physical source-layer targets. [CLI and feature comparison](ifs-parity.md)

In **PL/SQL trace**, open a routine and choose **Pin for comparison**. Open a second routine and choose **Compare with pinned**. You can switch indexed releases between selections. Each side shows its release, layer, source path and declaration line, and keeps its own branch and effect selections. When a Cust routine has an exact executable Core base, **Compare with Core base** opens the pair directly. A resolved `super` step offers the same comparison. Use **Close comparison** to return to a single trace, or browser Back and Forward to revisit a comparison while its tabs remain open. Reindexing clears trace selections.

Choose **Arrange in columns** from a single trace or a comparison. At a call site, **Open in column** places the callee beside its caller. **Called by** opens the caller's source at that line. Search **Add a routine column** to include another routine, or select an open trace tab to bring its column into view. Drag a column header horizontally or vertically. You can also select its header for move buttons or use the arrow keys while the header has focus. **Align columns** straightens the layout in its current order. **Return to comparison** restores the original pair with its branch selections. On a narrow screen, scroll horizontally within the trace workspace.

```powershell
node ifs/query.mjs --port 47917 find CustomerOrder.ReleaseOrderCommand
node ifs/query.mjs --port 47917 callees CustomerOrder.ReleaseOrderCommand --depth 4
node ifs/query.mjs --port 47917 trace Customer_Order_API.Get --layer Core
node ifs/query.mjs --port 47917 findings --layer touched
```

## Ask & AI

Open **Ask** from an IFS map, or from the ticket, component, artifact or object you are inspecting in the Workbench. The same side panel opens beside your selection. For example, select a ticket in **Change history**, open **Ask about this ticket**, then ask which files its change affected. Follow a citation to its exact source line and return to the conversation.

The selection gives the assistant a starting point. It can look up other files, symbols and callers anywhere in the selected release, including other components and layers. A quoted phrase requests a literal source search. The panel reports search coverage and limits. A ticket can reference several changes. A matching comment establishes what is written in source, and additional evidence is needed to establish runtime behavior.

**Ask & AI** controls the provider for the Workbench and its maps for this server session. With no model connected, Ask returns indexed facts and source locations. The original Floorplan viewer remains available for standalone maps.

| Provider | Setup |
| --- | --- |
| Local server | Start a trusted local inference service. Enter its loopback port, list its models and select one. |
| Codex CLI | Install and sign in to Codex on this computer. Select Codex in the workbench. Leave the model blank for the CLI default, or enter a supported model. |
| Claude Code CLI | Install and sign in to Claude Code on this computer. Select Claude Code and use its default or an explicit model. |
| Custom server | Enter an OpenAI-compatible API base URL such as `http://inference-host:8080/v1` or your HTTPS gateway. Optionally enter a Bearer API key. Discover models or enter the model ID directly if the server only supports chat completions. |

Local startup from the command line remains available.

```powershell
llama-server -m 'D:\models\model.gguf' --alias ifs-local --host 127.0.0.1 --port 8088
npm.cmd run ifs -- --config '..\ifs-workspace.local.json' --local-ai-port 8088
```

### How an investigation runs

Floorplan searches the local index. The chosen provider can request up to two additional searches before answering. The local and custom HTTP modes call the selected model server's OpenAI-compatible chat completions endpoint. The server only needs to generate text. Floorplan interprets its search requests, reads the index and returns evidence. The Codex and Claude Code options run the installed CLI noninteractively with its existing sign-in. Each invocation uses an isolated directory. This workflow supports investigation and follow-up questions. Editing a working copy belongs in the developer's own coding session.

Local inference can use short source excerpts and change-comment text. For custom servers and CLIs, Floorplan sends questions, recent conversation and indexed facts such as release names, identifiers, basenames, signatures and line numbers. Files and comment bodies stay on the Workbench host. Information typed into a question can itself be confidential. Choose a destination authorized for the workspace. Use HTTPS when sending a prompt or credential to a remote server. The provider settings and custom key live in server memory for this session. Workspace administrators can require inference on this computer with the top-level JSON property `"aiLocalOnly": true` or the `--local-ai-only` startup option.

Evidence IDs apply to one answer. Select a citation to inspect its indexed line. If the model omits citations or returns unsupported claims detected by the verifier, the panel can show the evidence directly. Read the cited source to judge the interpretation. The search is bounded, and coverage flags indicate incomplete searches or skipped files.

### Continue in Codex or Claude Code

Expand **Continue in Codex or Claude** to prepare and review a compact text summary. Copy it into your own coding session to continue from the release, selection, four most recent questions and cited source locations. Review any text you entered before sharing the summary. The clipboard changes only when you select **Copy reviewed context**. You control the repository, permissions and provider in the receiving session.

For workspaces that allow external assistants, an optional read-only MCP bridge lets a client request fresh evidence. Start the Workbench on a known port and register the local script in the client you intend to use. Replace the example script path and port with yours. Run each command only for the client you want to configure.

```powershell
codex mcp add floorplan-ifs -- node "C:\Tools\Floorplan-IFS\ifs\assistant-mcp.mjs" --port 47917
claude mcp add --transport stdio --scope local floorplan-ifs -- node "C:\Tools\Floorplan-IFS\ifs\assistant-mcp.mjs" --port 47917
```

The bridge connects to the running Workbench on loopback. Ask the client to call `ifs_releases`, then `ifs_investigate` with the selected release, generation and ticket or symbol. It returns indexed metadata and file locations. Local-only workspaces block bridge access. Restart the bridge after restarting the Workbench. [Floorplan privacy](privacy-and-security.md) · [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

## Local change history

Open **Change history** for the selected release. The default layer is Cust when available. Choose Core or All layers to include standard sources. The **View change history** link in a component opens the view with that component selected.

- **Tickets** and **Comment authors** share an automatic scan of indexed source for the selected release, layer and component. The tables show layers, components, distinct files and comment counts. Coverage reports files checked, changed or unavailable files, and files larger than 2 MiB. The eight most recent scopes retain their scan progress until reindexing. You can pause the scan between batches and resume it when needed. Ticket identifiers are grouped without regard to case. Author names and dates retain their spelling from the comments.
- **Cust** compares each file with its indexed Core counterpart in the same release, matching component, artifact type and logical name. If several Core files match, the relative path can identify a unique counterpart. The scan removes one Cust occurrence for each identical Core comment, in Cust line order. It compares the full comment text, ignoring outer whitespace and comment delimiters. Edited comments and additional copies remain visible at their Cust lines. Files with no indexed Core counterpart contribute all recognized comments, including in a Cust-only workspace. When the match remains ambiguous, or the Core file changed, could not be read or exceeds 2 MiB, the scan skips that comparison and reports it in coverage.
- **Core** shows comments in Core files. **All layers** shows every recognized occurrence in both trees, including shared comments in each file. These results describe the indexed source. The author and date fields reproduce claims written in the comment.
- Select a listed ticket or author to find exact matches, or enter text in **Find a comment**. A single search checks the entire selected scope automatically. **Searching** reports interim coverage, and **Scan complete** shows the final count and any skipped files. The results are displayed 25 at a time. Each match links to its original line. When viewing a Cust file, select **Include comments also found in the matching Core file** to inspect its full comment history.
- **Git commits** shows a browsable author table for the latest 100 commits reachable from local HEAD per self-contained repository at a configured root. Select an author to see commits and changed folders. Expand **Changed paths** for up to 25 files per commit. Indexed paths open file history or current source. Component filters use changed paths in the current index. Select All components to include deleted, renamed or unindexed paths. The view reports when the read limit prevents path coverage. Merge commits can lack a path list.
- **File history** lets you browse an artifact, including one inside a nested repository. **Tools → File history and change comments** opens the same file view. It shows recognized comments and up to 25 commits for the current path. The lookup stops at the configured root and does not follow renames or linked Git worktrees. Git operations read local metadata only.

## Installed IFS engine diagnostics

Open **IFS engines** and choose a workspace. **Workspace release** shows the release detected from its sources. **Active validation engine** identifies the target, exact build and local installation used for native checks. The IFS Cloud Development Kit is the official VS Code extension that supplies the downloadable generator catalogue and the signature verifier. After installing the extension, **Refresh local engines** rereads the installed Kit cache.

**Automatic** reads the release from Core’s `fndbas/source/version.txt`. For component-only trees it uses a recognizable release label or Core folder name. For example, `25.2.7` prefers an installed `25R2-SU7` build and falls back to `25R2-GA`. An explicit `studio.target` pins the target. Within a target, automatic selection uses the highest available local build version, unless `studio.jar` pins the generator. The dialog identifies the release evidence, target, build and installation source.

Use the **Recommended engine** action to select a compatible local copy or install the named build directly from IFS. The build card shows download and verification progress. The workbench checks the signature, manifest build and runtime target, then registers the engine in the current user's local application-data directory. **Installed builds and manual catalogue → Installed engine for this session** selects another compatible build or restores **Automatic**. Each choice applies to that release for the running session. **Download .jar manually** saves a file for users who manage their own workspace archives. The Kit's **IFS: Select Code Generator Target Version** command updates its catalogue. [IFS Cloud Development Kit instructions](https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit)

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

The review copy includes original, minimal `nbproject` metadata with the requested target, project type and layers. Extract the ZIP and choose **File → Open Project** in a network-isolated Studio session. Select the folder containing `nbproject/`, open the selected artifact, and run **Static Code Analysis…** from its editor menu. The generated project has no connection definition or credentials. Its README names the source file, requested target and any missing inputs.

On Windows, **Prepare copy and open Studio** stages the review outside all indexed roots and opens a source-free guide in a fresh Studio profile. When Studio is already isolated from the network, select the checkbox in Tools and choose **Open review project in offline Studio**. Floorplan uses the launcher's `--open` arguments to open the staged project and selected file together. For a permanently isolated review machine, `"studio": { "offlineDesktop": true }` enables this route directly. Studio's startup options alone do not enforce network isolation. Local staging retains the folder if the launcher is unavailable. Close the review project before deleting its copy. [NetBeans launcher options](https://github.com/apache/netbeans#some-useful-launcher-options)

For a Cust artifact, the project retains Cust sources in `workspace/` and bounded Core evidence in `core/`. If only Core provides the component's `deploy.ini`, the project also puts a copy at its expected workspace location and records it in the manifest. Local staging points Core Files at the staged Core subset. For checks that need more context, use Project Properties to set Core Files to a separate, complete, matching Core copy. [IFS customization projects](https://docs.ifs.com/techdocs/ale/en/020_build_studio/030_customer_solution_development/020_developing-with-devstudio/)

**Verified legacy behavior.** Developer Studio 18 base build `25.2.0830` opened synthetic Core and Cust review projects targeting `23R2-GA` without a project wizard or a database definition. Native Static Code Analysis reported Priority 2 `CompareWithNull` at line 5 of each selected PL/SQL file. In the Cust control, providing only the Core companion model produced a missing-model message. Adding an authored same-layer Cust companion enabled the native diagnostic. Floorplan identifies missing same-layer context in the README. An earlier synthetic Core test also produced the diagnostic in a wizard-created `22R2-GA` project.

To bring results back, right-click the native **Static Code Analysis (File)** Output pane, choose **Save As**, then use **Tools → Import Studio output** on the reviewed artifact. Floorplan reads the English Studio 18 text locally in your browser, requires a completed analysis and a unique section for the selected filename, and links reported rule priorities and line numbers. The export identifies files by name and omits their target version and source checksum. Verify the source snapshot and target in the Studio project before using an imported result.

The copied context is bounded to 32 files and 3 MiB in total. Consult the manifest for the exact inputs and any context limit. Findings that depend on a component outside this copy require a fuller isolated project. [Studio target versions](https://docs.ifs.com/techdocs/25r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/) · [Studio Static Code Analyzer](https://docs.ifs.com/techdocs/26r2/060_development/050_development_tools/002_developer_studio/030_reference/800_static_code_analyzer/)

The result applies to the selected source and the staged context. An empty list means the engine published no diagnostics for this check. Complete model generation, a build of the deployed configuration, Oracle compilation and dynamic SQL execution require their respective environments. [IFS Cloud Development Kit](https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit) · [IFS development tools licence](https://developer.ifs.com/assets/pages/development_license_agreement.pdf) · [Developer Studio target versions](https://docs.ifs.com/techdocs/25r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/)

## Interpretation

In **Upgrade replay**, open **Delivery Continuity readiness** for targets from 25R2 onward. The report first identifies retained, moved, changed or absent Cust CDB files. For changed or absent scripts it checks indexed baseline and target Core and Cust sources for matching statements, related SQL and same-table column or key declarations. Statement comparison preserves literals, predicates and hints. Source links show whether a target occurrence was already present at the same baseline path. The report gives supported schema evidence including modeled columns and primary keys, declared SQL types, and captured differences. Review historical DML execution, deployment order, procedural context, substitution values and generated database behavior separately. Check whether the customer enables Delivery Continuity before applying its rules. [Delivery Continuity FAQ](https://docs.ifs.com/techdocs/25R2/060_development/027_base_server_dev/225_reduced_downtime_delivery/900_faq/) · [Migrating from CDB files](https://docs.ifs.com/techdocs/26R1/060_development/027_base_server_dev/225_reduced_downtime_delivery/020_code_changes/020_uptime_changes/010_migrating_cdbs/)

From **Observed Cust changes**, select **Check CDB operations** to open the matching script directly. Expand its source evidence to compare target and prior locations. If the panel samples a large result, it prioritizes operations with newly located statements and schema declarations.

The model represents physical Core and Cust artifacts, with generated names and conventional links marked as inferred. It resolves recognized Marble declarations, fragment chains, component connections, projection implementations, XML entity references, explicit package calls, common Oracle relation references and Script-A-Rest service calls in `.mkd` files. It keeps deploy.ini STATIC and DYNAMIC values as evidence. Names are resolved from the visible layers with an explicit component preferred where provided. Multiple matching artifacts are reported as ambiguous. PL/SQL findings include literal NULL equality in branch and loop conditions. In an artifact's Tools tab, **Check the deployed Oracle object** compares your investigation with a timestamped dictionary result from a read-only Oracle session. [Database evidence and official IFS upgrade tools](ifs-deployed-evidence.md)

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

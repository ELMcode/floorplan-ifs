# Floorplan for IFS Cloud

The IFS workbench reads one Core tree with an optional Cust tree, or two Core/Cust pairs in chronological order. It runs in a local browser with the ELK layout engine and Floorplan navigation. Use Node.js 22 or later. Compatibility tests also run on Node.js 18.20.8. There are no npm packages to install.

## Start the workbench

From the repository root, use an existing IFS checkout.

```powershell
npm.cmd run ifs -- --core 'C:\path\to\core\checkout' --cust 'C:\path\to\custom\workspace' --label '25.2.6'
```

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

`--setup --open` prompts for paths and opens the configured workbench in your default browser. The Windows portable distribution includes the Node runtime. It can read a local `ifs-workspace.local.json` alongside the launcher, or use interactive setup when that file is absent.

For a two-Core comparison with the same Cust tree on both sides, add `--previous-core DIRECTORY` to a single-release command. Add `--previous-cust DIRECTORY` when a separate baseline Cust tree is available.

## Inspect and compare

- **Explore** searches artifact names and paths across the active release. Enable **Symbols** to include matching declarations. Select an artifact to inspect incoming and outgoing links, declarations and findings. Line references open a bounded source excerpt. VS Code links are available where its URL handler is installed.
- **Component map** groups relationships by component. The unfiltered overview prioritizes components with Cust artifacts and shows the strongest connections within that view. Select a component in Explore, then open the map to see its closest neighbours.
- **Impact graph** starts with one artifact. Choose incoming, outgoing or both directions, a depth and a relationship type. The detail pane lists the full immediate relationships with pagination. Large graph slices are bounded for interaction.
- **Findings** starts with Cust and its directly affected artifacts. Adjust the layer and finding type for inheritance, fragment collisions, deployment connections, and Oracle model findings. Review line evidence, pin a note, and dismiss or restore a finding. Notes and decisions persist outside the inputs if the optional cache directory is configured.
- **Compare** shows added, removed, modified and confidently paired moved artifacts. It highlights lost dependencies, Core declarations with changed signatures or missing members still referenced through a resolved package, changed overridden views, changed overtaken implementations and new Core attributes that collide with Cust. Open **Diff** for a bounded source comparison. A contract alert includes evidence from both Core versions. A change in a captured signature calls for a compatibility review.
- **Dependency paths** finds the shortest directed path between two resolved artifacts. Pick the endpoints by name or from an artifact's detail pane. Open the path in Floorplan for a guided flow through the links.
- **Objects** follows individual declarations, including client commands, actions, implementation methods, calls, tables, views and generated getters. Use **Resolution** to follow proven Cust dispatch or inspect the original source-layer references. **Screens & API** browses Marble pages and projection contracts. **PL/SQL trace** follows indexed call targets, opens generated declarations as source evidence, and shows relation effects from literal dynamic SQL. SQL constructed from runtime values remains an explicitly unresolved step.
- **Upgrade replay** constructs a forecast from old Cust and target Core before reading the delivered changes for correlation. It flags inherited contracts and implementations, component findings and misplaced search anchors. Review the observed Cust changes with or without forecast alerts and open both sides of a diff.
- **Blueprint** prepares a deployment or development change, records prerequisites and acceptance tests, checks cycles, and renders an offline Floorplan plan. To start with a known artifact, use **Add to blueprint** in its detail pane.

The CLI uses the bound loopback port. Each command returns structured JSON for a local script or a coding assistant.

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

The workbench discovers the matching local generator, its IFS signature verifier, and Java 11 or later. For a separate Java installation, set `JAVA_HOME` or add its `bin` directory to `PATH`. Use the optional `studio` object when a target or path needs to be specified explicitly. A decimal release label defaults to the GA engine for its train. A label such as `25.2.7` can explicitly select the matching `25R2-SU7` engine.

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
        "jar": "C:/path/to/25R2-GA/ifs-dev-buildtasks.jar"
      }
    }
  ]
}
```

Select a source artifact, then choose **Run IFS validation**. The workbench validates the generator signature with the verifier installed by the Kit and checks the target reported by the server before opening the document. It stages the selected file, reachable model context and available component descriptors in a temporary local directory. Diagnostics link back to the indexed source. The session uses standard input and output, no database settings, and cleans up its staged files. The portable ZIP includes the workbench and Node runtime. Obtain IFS engines through the official Kit under the applicable IFS license.

### Review an older target in Developer Studio

Use **Download Studio review copy** in an artifact's details when your installed Developer Studio offers the target. This works independently of the VS Code generator catalogue. The November 2026 catalogue started at 25R1. IFS also documents older IDE targets including 23R2-GA and 22R2-GA. The **IFS engines** dialog shows the requested target for each release. Check its availability in the project wizard on the reviewing machine.

1. Extract the ZIP in a separate local folder. It contains source from the selected artifact and its available dependencies and should be handled with the same confidentiality as the workspace.
2. Follow the included README to open the staged sources in an isolated IFS project. Confirm the exact target before reviewing the file. Some Developer Studio editions require a configured connection to finish the new-project wizard. Reuse an appropriately configured isolated review project if your installation requires it.
3. In the editor or Projects pane, choose **Static Code Analysis…** on the file. Inspect the findings in **Output**. The IDE performs this check locally. The export itself records no validation result.

For an **IFS Customization Project**, prepare a separate local copy of the full matching IFS Core release. In the wizard, use the ZIP's extracted project directory for the Cust workspace and select the complete release checkout for **Core Files**. The archive's bounded Core files retain the evidence used by Floorplan. Developer Studio can require release files outside that selection. [IFS customization project setup](https://docs.ifs.com/techdocs/ale/en/020_build_studio/030_customer_solution_development/020_developing-with-devstudio/)

For a PL/SQL implementation, the native analyzer can require its companion model and the component's `deploy.ini`. The workbench looks for both within the indexed component and reports missing or ambiguous context in the download instructions. Developer Studio 18 was tested with separate 22R2-GA and 23R2-GA projects. Each opened an extracted workbench ZIP containing synthetic PL/SQL, its entity model and a component descriptor. The native analyzer returned the Priority 2 CompareWithNull diagnostic at line 5 for both targets with the project database disconnected.

The copied context is bounded to 32 files and 3 MiB in total. Consult the manifest for the exact inputs and any context limit. Findings that depend on a component outside this copy require a fuller isolated project. [Studio target versions](https://docs.ifs.com/techdocs/25r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/) · [Studio Static Code Analyzer](https://docs.ifs.com/techdocs/26r2/060_development/050_development_tools/002_developer_studio/030_reference/800_static_code_analyzer/)

The result applies to the selected source and the staged context. An empty list means the engine published no diagnostics for this check. Complete model generation, a build of the deployed configuration, Oracle compilation and dynamic SQL execution require their respective environments. [IFS Cloud Development Kit](https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit) · [IFS development tools licence](https://developer.ifs.com/assets/pages/development_license_agreement.pdf) · [Developer Studio target versions](https://docs.ifs.com/techdocs/25r2/060_development/050_development_tools/002_developer_studio/020_project_setup/070_target_version/)

## Interpretation

In **Upgrade replay**, select **Delivery Continuity readiness** to inspect baseline Cust CDB files with content for a recognized target from 25R2 onwards. Use this report when the customer enables Delivery Continuity. It records the delivered file status separately from the upgrade forecast. Review historical DDL against the desired schema and check whether historical DML has already executed. An unreadable or changed source requires manual inspection. [Delivery Continuity FAQ](https://docs.ifs.com/techdocs/25R2/060_development/027_base_server_dev/225_reduced_downtime_delivery/900_faq/) · [Migrating from CDB files](https://docs.ifs.com/techdocs/26R1/060_development/027_base_server_dev/225_reduced_downtime_delivery/020_code_changes/020_uptime_changes/010_migrating_cdbs/)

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

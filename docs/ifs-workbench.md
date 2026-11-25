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
- **Compare** shows added, removed, modified and confidently paired moved artifacts. It highlights newly lost dependencies, changes to captured override signatures, disappeared base members, changed overtaken implementations and new Core attributes that collide with Cust. Open **Diff** for a bounded source comparison. A risk points to source evidence and can require Developer Studio verification.
- **Dependency paths** finds the shortest directed path between two resolved artifacts. Pick the endpoints by name or from an artifact's detail pane. Open the path in Floorplan for a guided flow through the links.
- **Objects** follows individual declarations, including client commands, actions, implementation methods, calls and generated getters. **Screens & API** browses Marble pages and projection contracts. **PL/SQL trace** lets you select a control-flow scenario and follow a known called routine.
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

## Interpretation

The model represents physical Core and Cust artifacts, with generated names and conventional links marked as inferred. It resolves recognized Marble declarations, fragment chains, component connections, projection implementations, XML entity references, explicit package calls, common Oracle relation references and Script-A-Rest service calls in `.mkd` files. It keeps deploy.ini STATIC and DYNAMIC values as evidence. Names are resolved from the visible layers with an explicit component preferred where provided. Multiple matching artifacts are reported as ambiguous.

Dynamic SQL, full Oracle name resolution, generated inheritance, overlay merge semantics, PL/SQL control flow, macro expansion, deploy-time dependency guards and build/runtime compilation require additional context. The workbench does not execute source, generate IFS code, connect to Oracle or replace Developer Studio. A displayed dependency path is a static path between indexed artifacts. The diff shows a local window around the selected declaration or first changed line.

## Develop and validate

```powershell
npm.cmd test
node tools/checksums.mjs --check .
node tools/ifs-benchmark.mjs --config '..\ifs-workspace.local.json'
```

Use the same external `--cache-dir` on two benchmark invocations to measure the first cache build and warm reuse. The benchmark emits aggregate timings and counts. The checksums list covers the plugin and the workbench.

The repository preserves the upstream Floorplan tag and Git history. `upstream` is the reference for future fetches. Develop on `feat/<name>` or `fix/<name>` and integrate validated changes on local `main`. See the upstream development guide for the original scanner and agent workflows. [Developing Floorplan](development.md)

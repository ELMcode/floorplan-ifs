# IFS Dependency Map graph exchange

Review graph JSON from IFS Dependency Map v0.5.1 in Floorplan, or export an indexed Floorplan release in the same version 1 graph format. Both operations run locally.

## Open a graph

In Floorplan, choose **Workspace → Open saved graph** and select the JSON from your machine. The browser reads the file directly. Use **Graph nodes** to search components, files, units, objects and SQL relations. Select a node to follow incoming and outgoing links. Use **Findings** to review severity, Cust involvement, evidence and any diff included in the graph.

Search supports qualified routine names such as `Shop_Order_API.Release__` and `ShopOrder.Release__`. A graph contains recorded dependencies and locations. Source navigation in this viewer stays within the imported graph.

The standalone viewer works without a running workbench. Start it on loopback and open the printed address, or add `--open` to use the default browser.

```text
node ifs/graph.mjs view graph.json
node ifs/graph.mjs import graph.json
node ifs/graph.mjs find graph.json Shop_Order_API.Release__ --section objects
node ifs/graph.mjs node graph.json o12 --direction incoming
node ifs/graph.mjs findings graph.json --severity error --cust
node ifs/graph.mjs findings graph.json f0
```

The `import` command validates the file and prints its inventory. The query commands read the selected file on each run. Use the references returned by `find` and `findings`. The import limit is 384 MiB. Each viewer keeps the complete graph in memory while it is open.

## Export a graph

Run the command from the Floorplan folder and write the JSON to an existing local directory outside all IFS source trees.

```text
node ifs/graph.mjs export --config releases.local.json --out ./review/ifs-graph.json
node ifs/graph.mjs export --core ./core-copy --cust ./cust-copy --out ./review/ifs-graph.json
node ifs/graph.mjs export --cust ./cust-copy --out ./review/ifs-graph.json
```

From a configuration of two releases, export defaults to the newer release and includes its upgrade findings. Use `--release 0` for the older release. With direct roots, pass `--previous-core` and optionally `--previous-cust` to include a comparison. You can also pass an existing external index cache with `--cache-dir`. Use a new output filename for each export.

An export includes the indexed files, layer and unit membership, declarations, SQL relations, dependency occurrences, component connections, and findings. Floorplan maps its edge types to version 1 types and keeps the original type in `floorplan_kind`. Deployment connections are represented in component records. Exported source file paths are relative labels such as `Core/component/path`. Upgrade findings can include bounded source excerpts, so handle the JSON with the same confidentiality as the indexed sources.

Compatibility was checked against the graph embedded in the published v0.5.1 demo. It imported with 54 files, 28 units, 105 objects, 28 SQL relations, 148 edges, eight components and 19 findings. A graph exported from those public source fixtures also passed import, including comparison findings from the previous Core fixtures. Source analyses can produce different counts across the two tools. [IFS Dependency Map v0.5.1](https://github.com/phbronson999/ifs-dependency-map/tree/v0.5.1)

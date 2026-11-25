# IFS workbench validation

## Windows reference run

The workbench indexed local IFS Cloud 23.2.7 and 25.2.6, each with Core and Cust. The workstation used Windows 11, Node.js 25.9.0, an Intel Core Ultra 5 125U and 15.5 GiB of RAM. Durations are wall-clock readings from one run per mode. The cold run includes writing the optional cache. The warm run revalidates file metadata, reloads parsed records and rebuilds the graph.

| Release | Core artifacts | Cust artifacts | Components | Declarations | Resolved links | Cold | Warm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 23.2.7 | 75,928 | 764 | 240 | 920,500 | 508,852 | 96.3 s | 14.1 s |
| 25.2.6 | 87,634 | 745 | 299 | 1,066,973 | 563,851 | 67.6 s | 13.9 s |

The runs scanned 200,324 files and indexed 165,071 supported artifacts. The index skipped zero supported files for read errors. The warm run reused all parsed artifacts. The compressed cache occupied approximately 85.1 MiB. RSS sampled at phase boundaries reached approximately 2.1 GiB on the cold run and 1.3 GiB on the warm run. Timings vary with filesystem cache, antivirus and parallel system load.

Release comparison took 313 ms on the final warm run. It reported 46,388 non-identical file pairs or additions/removals and 65 candidate risks, including 40 changed overtaken bodies, 16 changed override signatures and 9 newly lost dependencies. These are static review candidates. The comparison model and checks are described in the user guide. [User guide](ifs-workbench.md)

Thirty repeated lookups of the same standard model in the target release, including artifact detail and two-hop impact, yielded 49.94 ms median and 62.01 ms at the 95th percentile on the warm run. A source spot check on both releases confirmed client-to-projection, projection-to-entity, projection-to-service and service-to-package relationships. The incoming/outgoing totals matched and no Core artifact pointed to a Cust artifact.

The project uses the performance figures published by IFS Dependency Map as context. The reference uses a Rust scanner and has different coverage, and the figures were not produced on these checkouts. No head-to-head runtime claim is made. [Reference benchmark notes](https://github.com/phbronson999/ifs-dependency-map#use-with-an-ai-assistant)

## Coverage

The complete suite passed 499 tests on Node.js 25.9.0. All 11 IFS tests also passed on Node.js 18.20.8.

The Node tests cover the original Floorplan scan/build/query/agent flows and the IFS layer model, fragment naming and scope, cache reuse and invalidation, comparison, source alignment, line evidence, local HTTP boundaries and the loopback AI contract.

Browser checks used synthetic projects. They exercised release selection, filtered artifact results, inspection, source excerpts, exact diff lines, a directed path, an ELK impact map, a reindex from cache and navigation back to the workbench. The workbench and graph issued only loopback requests. The local AI contract was exercised with a mock completion service. Oracle and a live inference model were outside this validation.

## Reproduce

```powershell
npm.cmd test
node tools/checksums.mjs --check .
node tools/ifs-benchmark.mjs --config '..\ifs-workspace.local.json' --cache-dir 'D:\private\ifs-cache'
```

To reproduce both measurement modes, run the benchmark twice with the same initially empty external cache directory. The command prints aggregate machine timings and index totals and leaves source excerpts out of the output.

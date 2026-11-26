# Check an Oracle deployment

Open a package, view or table artifact, then **Tools → Check the deployed Oracle object**. Choose the owner and object. The package name may be inferred from IFS naming conventions. Confirm the generated name and environment before using its evidence.

1. Choose **Copy SELECT**, then run that single statement in your existing read-only Oracle session. In SQL Developer, open the full `METADATA_JSON` cell value. With SQLcl, increase the client display limit for long CLOB values if needed.
2. Paste the JSON value and choose **Read result locally**. Inspect the time in UTC, status of each visible object, compiler diagnostics and direct dependencies. The browser checks that the result names the expected owner, object and family. It holds the result in the current inspector. It does not send the report to the Workbench server, write it into the source graph or read database credentials.

The query reads precisely one object name from `SYS.ALL_OBJECTS`, `SYS.ALL_ERRORS` and `SYS.ALL_DEPENDENCIES`. It requests compiler severity, number and position, with up to 20 displayed diagnostics and 50 displayed dependencies. An extra row signals truncation. No source text, error message text, business records or link addresses are selected. A restricted account may see a package specification and body without seeing its dependencies. An empty list describes that account's observation. A compiled line refers to the database body or specification and can differ from the line in a layered source file.

This check complements static links. It describes a deployment at one time, and neither the database nor its JSON result attests that the open checkout matches that deployment. Oracle's dictionary tracks certain compiled dependencies. SQL assembled at runtime can remain unresolved in both the dictionary and source analysis. [Oracle dependency management](https://docs.oracle.com/en/database/oracle/oracle-database/26/adfns/schema-object-dependency.html)

## Choose the IFS tool for the question

| Consultant question | Evidence to use |
| --- | --- |
| Which local customizations should I review before updating Core? | Use the three-folder Workbench preparation, inspect source occurrences and compare with the official Update Analyzer layer impacts. |
| What did IFS identify for my specific Build Place release update? | In Release Update Studio, download the Customization Impact Analysis Report (JSON, PDF or Excel). IFS documents the JSON handoff to Developer Studio for its hosted report and source diff. Compare the identified artifacts with the Workbench findings. |
| Does the target deployment accept my build, page configurations, lobby changes or permission changes? | Use the matching native generator and IFS environment validation. Configuration Analyzer, Lobby Analyzer and Page Rebase Designer address deployed configurations outside the Core/Cust source tree. |
| Which projection does a web page actually invoke? | Inspect Developer Tools or API Explorer in the signed-in IFS browser and match the projection name to **Screens & API**. Use **Tools → Compare projection with OData metadata** to check directly declared entity sets and types against a saved service contract. [Projection metadata guide](ifs-projection-metadata.md) |

The Workbench uses the normal signed-in IFS browser for tenant and Build Place access. Embedded sign-in would add credential handling without establishing release identity or proving effective permissions. The local graph and the environment-specific checks each retain their own evidence and scope. [Layer impacts](https://docs.ifs.com/techdocs/25r1/060_development/050_development_tools/110_update_analyzer/010_analyzing_impact/060_layer_impacts/) · [Release Update Studio reports](https://docs.ifs.com/techdocs/ale/en/020_build_studio/080_release_update_studio/010_impact_anlaysis/) · [Configuration Analyzer](https://docs.ifs.com/techdocs/25R1/060_development/050_development_tools/130_configuration_analyzer/) · [Locate a web projection](https://docs.ifs.com/appservicesdocs/030_portal_studio/125_providers/05_projections_in_ifs_cloud/)


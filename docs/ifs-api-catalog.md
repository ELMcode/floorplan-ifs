# Screens & API

Use **Browse** to switch between projections, entity models, outbound models, client pages and individual projection declarations. Filter by component and layer. Projection rows show the category, API class, deprecation flag and Business Object declared in the selected source file. Blank cells mark omitted fields. Core and Cust rows report their own declarations.

| Interface | Source evidence | Environment evidence |
| --- | --- | --- |
| OData projections | `.projection` declarations, clients, fragments and server implementations | API Explorer lists services and describes their contracts. Export OpenAPI v2/v3 JSON or OData metadata for the deployed service. |
| Entity Services | `.entity` model candidates | API Explorer shows available and active services. Entity Service generation, configuration and grants depend on the release and environment. |
| Outbound contracts | `.outbound` models and method declarations | IFS Connect shows routing rules, addresses and application messages. SOAP, files and other transports can route into or out of IFS through Connect. |
| Internal PL/SQL | Packages and methods in **Objects** or **PL/SQL trace** | Use the relevant source and authorized environment tools to verify the database implementation. |

## From a browser request to source

In your signed-in IFS browser, use **Page Info** to identify the projection or copy a request URL from **DevTools → Network**. In **Screens & API → Find source from an IFS request URL**, paste the HTTPS URL for a projection or Entity Service and select **Find indexed source**. Floorplan searches the selected release by exact service name across layers. For a request inside a service, Floorplan derives the service root and drops the operation path, query and fragment. The catalog sends only the service name to the local source search.

The lookup and supported artifact inspectors provide links to **OpenAPI v3 JSON**, **OpenAPI v2 JSON** and **OData metadata XML**. These open from your browser session on the environment you supplied. The app neither sends API operations nor retrieves browser credentials. **Tools → Compare projection with OData metadata** compares a saved EDMX export with top-level entity sets in verified projection source. [OData comparison guide](ifs-projection-metadata.md)

The catalog describes the indexed repositories. The deployed tenant determines what is reachable, including activation, permissions, configured projections, generated services, Connect routes and endpoints supplied by separate products. IFS also documents that Business Object projections are omitted from API Explorer. [IFS API Explorer](https://docs.ifs.com/techdocs/25r2/040_tailoring/300_extensibility/020_api_explorer/) · [API Usage Policy](https://docs.ifs.com/policy/APIUsageCloud.pdf)

## Browser tools

IFS supplies Page Info and documented browser DevTools workflows. Align Buddy adds OData traffic analysis and HAR import. IFS Aurena Insight shows field-to-SQL mappings and OData/DB timings. Wise Panel focuses on field, list and LOV mappings. IFS Codex offers live method and entity inspection. Use these tools in the browser where you already authenticated, and bring a service URL into Floorplan to map deployed behavior to source. [IFS debugging](https://docs.ifs.com/techdocs/25R2/060_development/022_user_interface/030_aurena_dev/100_how_to_develop_aurena_pages/050_debugging/) · [Align Buddy](https://www.alignconsulting.no/align-produkter/align-buddy-for-ifs-cloud-developer-consultant-toolkit/) · [IFS Aurena Insight](https://chromewebstore.google.com/detail/ifs-aurena-insight/bplknlhkgiifolhkkakimondjknbffnp) · [Wise Panel](https://chromewebstore.google.com/detail/ifs-cloud-wise-panel/ogihcelmcjfgocjkhgfajbhcjihablip) · [IFS Codex](https://chromewebstore.google.com/detail/ifs-codex/dgfkknencldmfpoklddnmglkfkjbpjgl)

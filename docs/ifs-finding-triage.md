# Review findings from the first screen

Opening an indexed single release or a delivered customization shows **Findings**. Three severity counts sit above the results. Select **Errors**, **Warnings** or **Info** to narrow the list. **All** restores the priority order, with errors first and informational findings last. Counts use the current search, component, finding type, layer and dismissal filters. A severity selection keeps the other counts visible. Within warnings, specific code and contract diagnostics precede generic unresolved or ambiguous reference warnings. The warning breakdown includes both groups. Under Filters, select **Unresolved or ambiguous reference warnings** to review that group together, or select a single rule.

When the release contains a Cust layer, the opening scope is **Touched by Cust**. Its findings can belong to Cust files or to affected Core files. Open the layer menu and choose **All layers** to review the whole indexed scope. A Core-only release opens on **All layers**.

## Follow the evidence

- Select a finding title to open its inspector. Read the context, review guidance, evidence and related artifacts there.
- Select the line number to open the indexed source at the reported location.
- Select **Map** to see the finding in its impact graph. Use the graph's finding link to return to the case.
- When the finding identifies two evidence locations, **Compare evidence** opens both excerpts. To compare a file across releases, open **Compare releases** and select **Diff**.

With three folders (previous Core, previous Cust and target Core), the application opens **Compare releases** on the upgrade preparation risks. The severity buttons above the comparison open the corresponding source findings. The risk count belongs to the release comparison and uses separate evidence. Existing links to a named view or directly to a file still open their requested destination.

## Public example

The public fixture includes a finding about the unqualified column PRIORITY, reported at line 39. In the desktop browser, starting from a newly opened delivery workspace, reaching its source, impact graph or paired excerpts takes one click each. On the earlier fork, the same paths took two, three and three clicks respectively. These counts measure navigation, excluding reading, scrolling and indexing.

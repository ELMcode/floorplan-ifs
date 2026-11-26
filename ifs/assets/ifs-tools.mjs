const portal = 'https://developer.ifs.com/';
const docs = 'https://docs.ifs.com/techdocs/25r2/';
const tools = [
  ['Plan an upgrade', [
    ['Release Update Studio', 'Request the official impact assessment for your branch in Build Place. Download the customization JSON to review its findings here.', 'Build Place instructions',
      'https://docs.ifs.com/techdocs/ale/en/020_build_studio/080_release_update_studio/010_impact_anlaysis/'],
    ['API Diff Reports', 'Choose the release transitions you are assessing. Import the workbooks here to find relevant changes in the indexed Cust.', 'Get IFS workbooks', portal + 'stories/api_diff'],
    ['25R2 Readiness Tool', 'Run the readiness test in Developer Studio and export its CSV to review EBR findings by file and line here.', 'Readiness guide', portal + 'assets/docs/Readiness-and-Preparation-Tools.pdf'],
    ['Update Analyzer', 'For older upgrade workflows requiring the standalone Windows tool, check the instructions for your release.', 'Download options', portal + 'tools/updanalyzer']
  ]],
  ['Validate the implementation', [
    ['IFS Cloud Development Kit', 'Use a compatible catalog engine for local validation. Open IFS engines in the workbench to see detected builds and target versions.', 'Get the VS Code extension', 'https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit'],
    ['IFS Developer Studio', 'Use the release-specific project and native checks when an equivalent standalone engine is unavailable.', 'Download options', portal + 'tools/devstudio'],
    ['Script-A-Rest', 'The workbench indexes supported script references. Use the official runner to execute API tests against an authorized environment.', 'Download options', portal + 'tools/scriptarest']
  ]],
  ['Check the deployed environment', [
    ['Configuration Analyzer', 'Review deployed configurations after a delivery. Read an existing result here or run a fresh analysis in the authorized tenant.', 'Tenant workflow', docs + '060_development/050_development_tools/130_configuration_analyzer/'],
    ['Lobby Analyzer', 'Test deployed lobby datasources before and after the update. The tool checks the SQL assembled for each datasource.', 'Download options', portal + 'tools/lobbyanalyzer'],
    ['Page Rebase Designer', 'Open affected page configurations in your tenant to compare layout changes and rebase them on the new release.', 'Tenant workflow', docs + '040_tailoring/225_configuration/200_client_configurations/400_rebase_configurations/']
  ]]
];

export function toolsGuide() {
  const guide = document.createElement('div');
  for (const [phase, entries] of tools) {
    const heading = document.createElement('h3');
    heading.textContent = phase;
    guide.append(heading);
    for (const [name, description, action, href] of entries) {
      const row = document.createElement('section');
      row.className = 'evidence-tool';
      const title = document.createElement('strong');
      const copy = document.createElement('p');
      const link = document.createElement('a');
      title.textContent = name;
      copy.textContent = description;
      link.textContent = action + ' ↗';
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', name + ' · ' + action + ' (opens in a new tab)');
      row.append(title, copy, link);
      guide.append(row);
    }
  }
  return guide;
}

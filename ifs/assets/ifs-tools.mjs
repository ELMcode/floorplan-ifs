const portal = 'https://developer.ifs.com/';
const docsChooser = 'https://docs.ifs.com/';
// Each listed edition has published both tenant workflow pages linked below.
const workflowEditions = new Set(['24R1', '24R2', '25R1', '25R2', '26R1', '26R2']);
const readinessEditions = new Set(['25R2', '26R1', '26R2']);

export function guideRelease(release = {}) {
  const evidence = release.studioSelection;
  if (evidence?.basis === 'Core fndbas/source/version.txt') return parseEdition(evidence.value);
  const labeled = parseEdition(release.label);
  if (labeled.family || evidence?.basis !== 'Core folder name') return labeled;
  return parseEdition(evidence.value);
}

function parseEdition(label) {
  const value = label?.trim().toUpperCase() ?? '';
  const numeric = /^(\d{2})[._]([12])(?:[._](\d{1,3}))?$/.exec(value);
  const named = /^(\d{2})R([12])(?:(?:-|\s+)?(?:(GA|EA)|(?:SU|SERVICE\s+UPDATE)\s*(\d{1,3})))?$/.exec(value);
  const version = numeric ?? named;
  if (!version) return {};
  const family = version[1] + 'R' + version[2];
  const su = Number(numeric?.[3] ?? named?.[4] ?? 0);
  const apiBound = named?.[3] === 'EA' ? undefined : family + (su ? ' SU' + su : ' GA');
  return { family, apiBound, readiness: readinessEditions.has(family) };
}

function directory({ family, readiness }) {
  function workflow(topic) {
    if (workflowEditions.has(family)) return [family + ' tenant workflow', docsChooser + 'techdocs/' + family.toLowerCase() + '/' + topic];
    return ['Choose ' + (family || 'a release') + ' in IFS Technical Documentation', docsChooser];
  }
  return [
    ['Plan an upgrade', [
      ['Release Update Studio', 'Request the official impact assessment for your branch in Build Place. Download the customization JSON to review its findings here.', 'Build Place instructions',
        'https://docs.ifs.com/techdocs/ale/en/020_build_studio/080_release_update_studio/010_impact_anlaysis/'],
      ['API Diff Reports', 'Choose the release transitions you are assessing. Import the workbooks here to find relevant changes in the indexed Cust.', 'Get IFS workbooks', portal + 'stories/api_diff'],
      ...(readiness ? [['Readiness Tool for Delivery Continuity', 'For the framework introduced in 25R2, use the Developer Studio readiness test and export its CSV to review EBR findings by file and line.', 'Studio test and CSV guide', portal + 'assets/docs/Readiness-and-Preparation-Tools.pdf']] : []),
      ['Update Analyzer', 'For older upgrade workflows requiring the standalone Windows tool, check the instructions for your release.', 'Download options', portal + 'tools/updanalyzer']
    ]],
    ['Validate the implementation', [
      ['IFS Cloud Development Kit', 'Use a compatible catalog engine for local validation. Open IFS engines in the workbench to see detected builds and target versions.', 'Get the VS Code extension', 'https://marketplace.visualstudio.com/items?itemName=IFS.ifsclouddevelopmentkit'],
      ['IFS Developer Studio', 'Use the release-specific project and native checks when an equivalent standalone engine is unavailable.', 'Download options', portal + 'tools/devstudio'],
      ['Script-A-Rest', 'The workbench indexes supported script references. Use the official runner to execute API tests against an authorized environment.', 'Download options', portal + 'tools/scriptarest']
    ]],
    ['Check the deployed environment', [
      ['Configuration Analyzer', 'Review deployed configurations after a delivery. Read an existing result here or run a fresh analysis in the authorized tenant.', ...workflow('060_development/050_development_tools/130_configuration_analyzer/')],
      ['Lobby Analyzer', 'Test deployed lobby datasources before and after the update. The tool checks the SQL assembled for each datasource.', 'Download options', portal + 'tools/lobbyanalyzer'],
      ['Page Rebase Designer', 'Open affected page configurations in your tenant to compare layout changes and rebase them on the new release.', ...workflow('040_tailoring/225_configuration/200_client_configurations/400_rebase_configurations/')]
    ]]
  ];
}

export function toolsGuide(release = {}) {
  const guide = document.createElement('div');
  for (const [phase, entries] of directory(release)) {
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

'use strict';

const aiProviderNames = { local: 'Local server', codex: 'Codex CLI', claude: 'Claude Code CLI', custom: 'OpenAI-compatible endpoint' };

function aiDestination(provider) {
  if (!provider) return 'IFS index';
  if (provider.kind === 'local') return provider.model + ' at 127.0.0.1:' + provider.port;
  if (provider.kind === 'custom') return provider.model + ' at ' + provider.baseUrl;
  return aiProviderNames[provider.kind] + ' · ' + (provider.model || 'CLI default model');
}

function aiDisclosure(provider) {
  const cli = provider.kind === 'codex' || provider.kind === 'claude';
  const destination = (cli ? 'the service configured for ' : '') + aiDestination(provider);
  return 'Ask sends your question and matching indexed facts (names, signatures, relationships and source line references) to ' +
    destination + '.';
}

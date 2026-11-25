(() => {
  const map = window.Floorplan;
  const cfg = map.graph.ifs;
  map.addHeaderButton({ label: 'IFS workbench', title: 'Return to the IFS workbench', onClick: () => location.assign(cfg.home) });
  map.addHeaderButton({ label: 'Export', title: 'Download an offline copy of this graph', onClick() {
    const local = new URL(location.href); local.searchParams.set('export', '1'); local.hash = '';
    location.assign(local);
  } });
  map.addPanelSection('item', target => {
    const item = cfg.items[target];
    if (!item) return null;
    return { top: true, html: '<div class="sec"><div class="actions"><button class="btn soft" data-ifs-detail>Open in IFS workbench</button></div></div>',
      bind(el) { el.querySelector('button').onclick = () => location.assign(item); } };
  });
  map.setAskProvider(cfg.localAi ? 'Local model' : 'IFS index', async ({ question, context, progress, signal }) => {
    const index = map.query;
    const selected = typeof map.state.selected === 'string' ? [map.state.selected] : [];
    const items = [...new Set([...context, ...selected, ...index.find(question).map(i => i.id)])].filter(index.exists).slice(0, 12);
    const file = items.map(id => cfg.filesByNode[id]).find(id => id !== undefined);
    if (cfg.localAi && file !== undefined) {
      progress('Reading local index evidence');
      const current = await fetch('/api/state', { signal }).then(r => r.json());
      const options = new URLSearchParams({ id: file, release: cfg.release, generation: cfg.generation });
      const response = await fetch('/api/ask?' + options, { method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'x-ifs-token': current.token },
        body: JSON.stringify({ question: question.slice(0, 1200) }) });
      const model = await response.json();
      if (!response.ok) throw new Error(model.error ?? 'The local model is unavailable.');
      const evidence = model.evidence.slice(0, 12).map(e => '[' + e.ref + '] L' + e.line + ' · ' + e.text);
      return { title: 'IFS index answer', answer: model.answer + '\n\nEvidence\n' + evidence.map(line => '- ' + line).join('\n'),
        items: items.map(id => ({ id, note: index.brief(id).description })) };
    }
    const evidence = [];
    for (const id of items.slice(0, 5)) {
      const info = index.show(id);
      const incoming = info.usedBy ?? [];
      const outgoing = info.dependsOn ?? [];
      evidence.push('- ' + info.name + ' · ' + info.description);
      if (incoming.length) evidence.push('  Used by ' + incoming.map(x => x.name).slice(0, 4).join(', '));
      if (outgoing.length) evidence.push('  Uses ' + outgoing.map(x => x.name).slice(0, 4).join(', '));
    }
    return { title: 'Indexed evidence', answer: evidence.length ? evidence.join('\n') :
      'Select a card or ask using a component, artifact or declaration name from this view.',
    items: items.map(id => ({ id, note: index.brief(id).description })) };
  });
  map.refreshPanel();
})();

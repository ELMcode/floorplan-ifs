(() => {
  const map = window.Floorplan;
  const cfg = map.graph.ifs;
  document.getElementById('ask').hidden = true;
  document.getElementById('ask').style.display = 'none';
  map.addHeaderButton({ label: 'IFS workbench', title: 'Return to the IFS workbench', onClick: () => location.assign(cfg.home) });
  map.addPanelSection('item', target => {
    const item = cfg.items[target];
    if (!item) return null;
    return { top: true, html: '<div class="sec"><div class="actions"><button class="btn soft" data-ifs-detail>Open in IFS workbench</button></div></div>',
      bind(el) { el.querySelector('button').onclick = () => location.assign(item); } };
  });
  map.refreshPanel();
})();

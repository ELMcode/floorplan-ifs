(() => {
  const map = window.Floorplan;
  const storageKey = 'ifs.canvas.settings';
  function read() {
    try { return JSON.parse(localStorage.getItem(storageKey)) || {}; } catch { return {}; }
  }
  const saved = read();
  let color = /^#[a-f\d]{6}$/i.test(saved.color) ? saved.color : '#f5a524';
  let strength = Number(saved.strength);
  if (!Number.isFinite(strength) || strength < 10 || strength > 100) strength = 60;
  const apply = () => {
    document.documentElement.style.setProperty('--ifs-selection', color);
    document.documentElement.style.setProperty('--ifs-strength', strength + '%');
  };
  apply();
  const css = document.createElement('style');
  css.textContent = `
    .node.sel .card, .node.sel .card.external {
      background: color-mix(in srgb, var(--ifs-selection) calc(var(--ifs-strength) * .36), var(--surface));
      box-shadow: 0 0 0 2px var(--ifs-selection), 0 0 0 5px color-mix(in srgb, var(--ifs-selection) var(--ifs-strength), transparent);
    }
    .edge.hl .trace, .edge.hl .direction { color: color-mix(in srgb, var(--ifs-selection) var(--ifs-strength), var(--text)); }
    .ifs-appearance { display: flex; align-items: end; flex-wrap: wrap; gap: 12px; }
    .ifs-appearance label { display: grid; gap: 4px; color: var(--text-2); }
    .ifs-appearance input { min-height: 28px; }
  `;
  document.head.append(css);
  map.addPanelSection('item', () => ({
    html: '<div class="sec"><h4>Selection appearance</h4><div class="ifs-appearance">' +
      '<label>Color<input type="color" data-ifs-color></label><label>Highlight strength<input type="range" min="10" max="100" step="5" data-ifs-strength></label>' +
      '<output></output></div></div>',
    bind(panel) {
      const palette = panel.querySelector('[data-ifs-color]'), range = panel.querySelector('[data-ifs-strength]');
      const value = panel.querySelector('output');
      palette.value = color;
      range.value = strength;
      value.textContent = strength + '%';
      const update = () => {
        color = palette.value;
        strength = Number(range.value);
        value.textContent = strength + '%';
        apply();
        try { localStorage.setItem(storageKey, JSON.stringify({ ...read(), color, strength })); } catch {}
      };
      palette.addEventListener('input', update);
      range.addEventListener('input', update);
    },
  }));
  map.refreshPanel();
})();

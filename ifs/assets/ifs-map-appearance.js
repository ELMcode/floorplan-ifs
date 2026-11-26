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
  let stroke = Number(saved.stroke);
  if (!Number.isFinite(stroke) || stroke < 1 || stroke > 6) stroke = 2.5;
  const apply = () => {
    document.documentElement.style.setProperty('--ifs-selection', color);
    document.documentElement.style.setProperty('--ifs-strength', strength + '%');
    document.documentElement.style.setProperty('--ifs-stroke', stroke + 'px');
  };
  apply();
  const css = document.createElement('style');
  css.textContent = `
    .node.sel .card, .node.sel .card.external {
      background: color-mix(in srgb, var(--ifs-selection) calc(var(--ifs-strength) * .36), var(--surface));
      box-shadow: 0 0 0 2px var(--ifs-selection), 0 0 0 5px color-mix(in srgb, var(--ifs-selection) var(--ifs-strength), transparent);
    }
    .edge.hl .trace, .edge.hl .direction { color: color-mix(in srgb, var(--ifs-selection) var(--ifs-strength), var(--text)); }
    .edge.hl .trace, .edge.hl .flow { stroke-width: var(--ifs-stroke); }
    .ifs-appearance-group summary { cursor: pointer; font-weight: 600; padding: 6px 0; }
    .ifs-appearance-group p { color: var(--text-2); line-height: 1.5; margin: 8px 0 14px; }
    .ifs-appearance { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; }
    .ifs-appearance label { display: grid; gap: 4px; color: var(--text-2); }
    .ifs-appearance label:first-child { grid-column: 1 / -1; }
    .ifs-appearance input { min-height: 28px; accent-color: var(--text); }
  `;
  document.head.append(css);
  map.addPanelSection('item', () => ({
    html: '<div class="sec"><details class="ifs-appearance-group"><summary>Selection appearance</summary>' +
      '<p>Adjust how the selected card and its highlighted links appear. The labels beside each dependency explain its relationship type.</p><div class="ifs-appearance">' +
      '<label>Color<input type="color" data-ifs-color></label><label>Highlight strength<input type="range" min="10" max="100" step="5" data-ifs-strength></label>' +
      '<output data-strength-value></output><label>Highlighted link width<input type="range" min="1" max="6" step="0.5" data-ifs-stroke></label>' +
      '<output data-stroke-value></output></div></details></div>',
    bind(panel) {
      const palette = panel.querySelector('[data-ifs-color]'), range = panel.querySelector('[data-ifs-strength]');
      const slider = panel.querySelector('[data-ifs-stroke]'), value = panel.querySelector('[data-strength-value]');
      const strokeValue = panel.querySelector('[data-stroke-value]');
      palette.value = color;
      range.value = strength;
      slider.value = stroke;
      const announceValues = () => {
        value.textContent = strength + '%';
        range.setAttribute('aria-valuetext', value.textContent);
        strokeValue.textContent = stroke + ' px';
        slider.setAttribute('aria-valuetext', stroke + ' pixels');
      };
      announceValues();
      const update = () => {
        color = palette.value;
        strength = Number(range.value);
        stroke = Number(slider.value);
        announceValues();
        apply();
        try { localStorage.setItem(storageKey, JSON.stringify({ ...read(), color, strength, stroke })); } catch {}
      };
      palette.addEventListener('input', update);
      range.addEventListener('input', update);
      slider.addEventListener('input', update);
    },
  }));
  map.refreshPanel();
})();

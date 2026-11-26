import { saveDraft, readDraft, draftLimit } from './blueprint-model.mjs';
export { draftKinds } from './blueprint-model.mjs';

export function draftControls({ model, replace, el, button }) {
  const section = el('details', undefined, 'blueprint-draft');
  section.append(el('summary', 'Save or open an editable draft'),
    el('p', 'Keep a local JSON copy to resume this plan. Opening another draft replaces the current form. Undo restores it.'));
  const controls = el('div', undefined, 'controls');
  const feedback = el('p');
  feedback.setAttribute('role', 'status');
  const picker = el('input');
  picker.type = 'file';
  picker.accept = '.json,application/json';
  picker.hidden = true;
  controls.append(button('Save draft', () => {
    try {
      const link = document.createElement('a');
      const title = (model.reference || model.title || 'change-blueprint').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 80);
      link.download = 'ifs-' + title + '.json';
      link.href = URL.createObjectURL(new Blob([saveDraft(model)], { type: 'application/json' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      feedback.textContent = 'Draft prepared for download.';
    } catch (error) { feedback.textContent = error.message; }
  }), button('Open draft…', () => picker.click()));
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    if (!file) return;
    try {
      if (file.size > draftLimit) throw new Error('Choose a blueprint JSON file up to 512 KiB.');
      const next = readDraft(await file.text());
      if (section.isConnected) replace(next);
    } catch (error) { feedback.textContent = error.message; }
    finally { picker.value = ''; }
  });
  section.append(controls, picker, feedback);
  return section;
}

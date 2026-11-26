import { guideRelease, toolsGuide } from './ifs-tools.mjs';

const toolDirectory = document.getElementById('setup-tools');
function refreshTools() {
  if (!toolDirectory.open) return;
  const edition = guideRelease({ label: values.targetLabel });
  document.getElementById('setup-tool-list').replaceChildren(toolsGuide(edition));
}
toolDirectory.addEventListener('toggle', refreshTools);
const form = document.getElementById('setup-form');
const status = document.getElementById('setup-status');
const submit = document.getElementById('setup-submit');
const folders = document.getElementById('folders');
const labels = document.getElementById('labels');
const values = {};
let settings;
const fields = {
  explore: [['targetCore', 'Core'], ['currentCust', 'Cust']],
  prepare: [['beforeCore', 'Previous Core'], ['currentCust', 'Current Cust'], ['targetCore', 'Target Core']],
  verify: [['beforeCore', 'Previous Core'], ['currentCust', 'Original Cust'], ['targetCore', 'Target Core'], ['deliveredCust', 'Delivered Cust']],
};
async function post(route, value) {
  const response = await fetch(route, { method: 'POST', headers: { 'x-ifs-token': settings.token, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not open the workspace.');
  return result;
}
function field(name, caption, picker) {
  const row = document.createElement('div');
  const input = document.createElement('input');
  const label = document.createElement('label');
  label.textContent = caption;
  label.htmlFor = input.id = name;
  input.name = name;
  input.value = values[name] || '';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.required = picker && form.elements.mode.value !== 'explore';
  input.addEventListener('input', () => {
    values[name] = input.value;
    if (name === 'targetLabel') refreshTools();
  });
  row.append(label, input);
  if (picker && settings?.canBrowse) {
    const button = document.createElement('button');
    button.className = 'btn soft';
    button.type = 'button';
    button.textContent = 'Browse';
    button.setAttribute('aria-label', 'Browse for ' + caption);
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await post('/api/browse', {});
        if (result.path) input.value = values[name] = result.path;
      } catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    };
    row.append(button);
  }
  return row;
}
function display() {
  const mode = form.elements.mode.value;
  document.getElementById('setup-guide').textContent = {
    explore: 'Choose Core, Cust or both. The index reads the folders in place.',
    prepare: 'Choose three folders. Floorplan applies your current Cust to both Core versions to find upgrade risks.',
    verify: 'Choose the four folders. The replay first forecasts with the original Cust, then checks the delivered changes.',
  }[mode];
  folders.replaceChildren(...fields[mode].map(([name, caption]) => field(name, caption, true)));
  const names = mode === 'explore' ? [] : [field('beforeLabel', 'Previous release label', false)];
  labels.replaceChildren(...names, field('targetLabel', 'Target release label', false));
  submit.textContent = { explore: 'Open workspace', prepare: 'Assess upgrade risks', verify: 'Open delivery review' }[mode];
  status.textContent = '';
}
form.addEventListener('change', event => { if (event.target.name === 'mode') display(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = 'Checking source folders…';
  try { location.replace((await post('/api/setup', Object.fromEntries(new FormData(form)))).url); }
  catch (error) { status.textContent = error.message; submit.disabled = false; }
});
display();
fetch('/api/setup').then(response => response.json()).then(result => {
  settings = result;
  display();
  submit.disabled = false;
}).catch(() => { status.textContent = 'Workspace setup is unavailable. Refresh the page.'; });

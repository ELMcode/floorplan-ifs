import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptCode, scriptJson, withPolicy } from '../../assets/page-safety.mjs';

const assets = fileURLToPath(new URL('../../assets/', import.meta.url));
let template;
const read = name => fs.readFileSync(path.join(assets, name), 'utf8');
const dataUri = name => 'data:image/png;base64,' + fs.readFileSync(path.join(assets, name)).toString('base64');
const escapeHtml = value => value.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function loadTemplate() {
  const viewer = read('viewer.html');
  // The layout engine (elkjs 0.9.3) and fonts (Inter, JetBrains Mono) are bundled in assets/vendor/ and
  // inlined, so the map makes no outside requests and works offline.
  const vendor = path.join(assets, 'vendor');
  const elkTag = `<script>${scriptCode(fs.readFileSync(path.join(vendor, 'elk.bundled.js'), 'utf8'))}</script>`;
  const FONT_RANGES = {
    latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
    'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  };
  const fontCss = [['Inter', 'inter'], ['JetBrains Mono', 'jetbrains-mono']].flatMap(([family, file]) => Object.entries(FONT_RANGES).map(([subset, range]) =>
    `@font-face{font-family:"${family}";font-style:normal;font-display:swap;font-weight:100 900;unicode-range:${range};src:url(data:font/woff2;base64,${fs.readFileSync(path.join(vendor, 'fonts', `${file}-${subset}-wght-normal.woff2`)).toString('base64')}) format("woff2")}`)).join('\n');
  const graphQuery = read('graph-query.js');
  return viewer
    .replace('/*__THEME__*/', () => scriptCode(read('theme.js')))
    .replace('/*__DESIGN__*/', () => read('design.css'))
    .replace('/*__GRAPH_QUERY__*/', () => scriptCode(graphQuery))
    .replace('<!--__ELK_SCRIPT__-->', () => elkTag)
    .replace('/*__FONTS__*/', () => fontCss)
    .replace(/__FLOORPLAN_LOGO__/g, () => dataUri('logo.png'))
    .replace(/__FLOORPLAN_FAVICON__/g, () => dataUri('favicon.png'));
}

const scripts = new Map();

export function renderMap(graph, { extensions, styles = [], policy = 'local' } = {}) {
  template ??= loadTemplate();
  extensions ??= fs.readdirSync(path.join(assets, 'ui')).filter(n => n.endsWith('.js')).sort().map(n => 'ui/' + n);
  const ui = extensions.map(name => {
    const key = String(name);
    if (!scripts.has(key)) {
      const label = name instanceof URL ? path.basename(name.pathname) : name;
      const source = name instanceof URL ? fs.readFileSync(name, 'utf8') : read(name);
      scripts.set(key, '<script>/* ' + label + ' */\n' + scriptCode(source) + '</script>');
    }
    return scripts.get(key);
  }).join('\n');
  const html = template
    .replace('</head>', () => styles.map(file => '<style>' + fs.readFileSync(file, 'utf8') + '</style>').join('') + '</head>')
    .replace(/__FLOORPLAN_TITLE__/g, () => escapeHtml(graph.project.name + ' map'))
    .replace('<!--__UI_EXTENSIONS__-->', () => ui)
    .replace('/*__FLOORPLAN_DATA__*/null', () => scriptJson(graph));
  return policy ? withPolicy(html, policy) : html;
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm, access, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { findCli } from '../skills/floorplan/assets/cli-discovery.mjs';
import { askCli, codexHasGlobalInstructions, discoverAskClis } from '../ifs/lib/ask-cli.mjs';

const messages = [{ role: 'system', content: 'Answer from the evidence.' }, { role: 'user', content: 'synthetic E1' }];

async function fixture(t, body, kind) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'floorplan-cli-fixture-'));
  const script = path.join(root, 'fake.mjs'), report = path.join(root, 'report.json');
  const variable = 'FLOORPLAN_' + kind.toUpperCase();
  const previous = process.env[variable];
  const savedHome = process.env.CODEX_HOME, home = path.join(root, 'synthetic-home');
  if (kind === 'codex') { await mkdir(home); process.env.CODEX_HOME = home; }
  t.after(async () => {
    if (previous === undefined) delete process.env[variable]; else process.env[variable] = previous;
    if (kind === 'codex') {
      if (savedHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedHome;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await writeFile(script, [
    "import fs from 'node:fs';", 'let input = ""; for await (const chunk of process.stdin) input += chunk;',
    'const args = process.argv.slice(2), cwd = process.cwd();',
    'if(args[0]==="debug"){ console.log(JSON.stringify({models:[{slug:"test-model"}]})); process.exit(0); }',
    'fs.writeFileSync(' + JSON.stringify(report) + ', JSON.stringify({args, cwd, files:fs.readdirSync(cwd), input, env:Object.keys(process.env)}));',
    body,
  ].join('\n'));
  process.env[variable] = script;
  return { root, home, report, getReport: async () => JSON.parse(await readFile(report, 'utf8')) };
}

for (const kind of ['codex', 'claude']) {
  test(kind + ' sends only stdin from an empty isolated cwd, accepts the final answer, and cleans up', async t => {
    const program = kind === 'codex'
      ? 'for (const event of [{type:"item.completed", item:{type:"reasoning",text:"internal"}}, {type:"item.completed",item:{type:"agent_message",text:"answer [E1]"}},{type:"turn.completed"}]) console.log(JSON.stringify(event));'
      : 'console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result:"answer [E1]"}));';
    const f = await fixture(t, program, kind);
    assert.equal(discoverAskClis()[kind], true);
    assert.equal(await askCli({ kind, model: 'test-model' }, messages), 'answer [E1]');
    const { args, input, files, cwd, env } = await f.getReport();
    assert.match(input, /Answer from the evidence\./);
    assert.match(input, /synthetic E1/);
    assert.doesNotMatch(args.join(' '), /synthetic E1|Answer from the evidence/);
    assert.equal(args[args.indexOf('--model') + 1], 'test-model');
    assert.deepEqual(files, []);
    assert.equal(path.dirname(path.dirname(cwd)).toLowerCase(), path.dirname(f.root).toLowerCase());
    assert.ok(!env.some(key => /API_KEY|FLOORPLAN_|DATABASE_URL|NODE_OPTIONS|PROXY|OPENAI_BASE_URL/i.test(key)));
    await assert.rejects(access(cwd));
    if (kind === 'claude') {
      assert.equal(args[args.indexOf('--tools') + 1], '');
      assert.ok(['--safe-mode', '--strict-mcp-config', '--no-session-persistence'].every(arg => args.includes(arg)));
      assert.equal(args[args.indexOf('--disallowedTools') + 1], 'mcp__*');
    } else {
      assert.ok(['--ephemeral', '--ignore-user-config', '--strict-config', '--ignore-rules',
        'shell_tool', 'hooks', 'view_image', 'plugins', 'skip_host_skill_discovery',
        'permissions.floorplan.filesystem={":root"="deny"}', 'permissions.floorplan.network.enabled=false'].every(arg => args.includes(arg)));
    }
  });
}

test('missing explicit installation does not fall back to a different provider or installation', async t => {
  const f = await fixture(t, '', 'claude');
  process.env.FLOORPLAN_CLAUDE = path.join(f.root, 'missing.exe');
  assert.equal(discoverAskClis().claude, false);
  await assert.rejects(askCli({ kind: 'claude' }, messages), /Claude Code CLI was not found/);
});

test('sign-in failures and unrecognized flags do not expose CLI diagnostics', async t => {
  const f = await fixture(t, 'console.error("401 not authenticated: PRIVATE-SECRET /home/test"); process.exitCode=1;', 'codex');
  await assert.rejects(askCli({ kind: 'codex' }, messages), { message: 'Codex CLI could not answer. Sign in to the CLI and try again.' });
  await assert.rejects(access((await f.getReport()).cwd));
  await writeFile(process.env.FLOORPLAN_CODEX, 'console.error("unknown option: PRIVATE-SECRET"); process.exitCode=1;');
  await assert.rejects(askCli({ kind: 'codex' }, messages), { message: 'Codex CLI could not answer. Update the CLI to a version that supports isolated requests.' });
});

test('rejects incomplete output, excessive output and model argument injection', async t => {
  const f = await fixture(t, 'console.log(JSON.stringify({type:"item.completed", item:{type:"agent_message",text:"partial"}}));', 'codex');
  await assert.rejects(askCli({ kind: 'codex' }, messages), /could not answer/);
  await writeFile(process.env.FLOORPLAN_CODEX, 'process.stdout.write(process.argv[2] === "debug" ? \'{"models":[{"slug":"test-model"}]}\' : "a".repeat(300000));');
  await assert.rejects(askCli({ kind: 'codex' }, messages), /size limit/);
  await assert.rejects(askCli({kind: 'codex', model: '--unsafe'}, messages), /model ID/);
  await assert.rejects(access((await f.getReport()).cwd));
});

test('Codex global instructions require explicit consent before any CLI is started', async t => {
  const f = await fixture(t, 'console.log(\'{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\\n{"type":"turn.completed"}\');', 'codex');
  assert.equal(codexHasGlobalInstructions(), false);
  await writeFile(path.join(f.home, 'AGENTS.override.md'), 'SYNTHETIC');
  assert.equal(codexHasGlobalInstructions(), true);
  assert.equal(discoverAskClis().codexGlobalInstructions, true);
  await assert.rejects(askCli({kind: 'codex'}, messages), /allow them in AI provider settings/);
  await assert.rejects(access(f.report));
  assert.equal(await askCli({kind: 'codex', allowGlobalInstructions: true}, messages), 'ok');
});

test('cancel terminates the request and removes temporary files', async t => {
  const f = await fixture(t, 'fs.writeFileSync("temporary-result", "test"); setInterval(() => {}, 1000);', 'claude');
  const controller = new AbortController();
  const pending = askCli({ kind: 'claude' }, messages, controller.signal);
  const rejection = assert.rejects(pending, /canceled/);
  for (let i = 0; i < 200 && !(await readdir(f.root)).includes('report.json'); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  controller.abort();
  await rejection;
  await assert.rejects(access((await f.getReport()).cwd));
  await assert.rejects(askCli({ kind: 'claude' }, messages, controller.signal), /canceled/);
});

test('refuses a temporary directory nested inside a Git worktree', async t => {
  const f = await fixture(t, '', 'claude');
  await mkdir(path.join(f.root, '.git'));
  const tempKey = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const saved = process.env[tempKey];
  process.env[tempKey] = f.root;
  try { await assert.rejects(askCli({kind: 'claude'}, messages), /outside Git repositories/); }
  finally { if (saved === undefined) delete process.env[tempKey]; else process.env[tempKey] = saved; }
});

// Opt-in contract check against a vendor binary. No account is used: the test supplies a synthetic
// home, bundled model metadata and an HTTP receiver bound exclusively to loopback.
test('installed Codex sends no tools, local paths or user instructions to the model', {
  skip: !process.env.FLOORPLAN_TEST_CODEX_ISOLATION, timeout: 45000,
}, async t => {
  const installed = findCli('codex');
  assert.ok(installed, 'Install the Codex CLI to run the offline isolation check');
  const f = await fixture(t, '', 'codex');
  const home = f.home;
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CODEX_HOME: home, TEMP: f.root, TMP: f.root,
    APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  await writeFile(path.join(home, 'config.toml'), 'developer_instructions="PRIVATE-CONFIG-42"');
  const requests = [];
  const receiver = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, json: JSON.parse(Buffer.concat(chunks).toString()) });
    const events = [
      { type: 'response.created', response: { id: 'resp_1' } },
      { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: 'msg_1',
        content: [{ type: 'output_text', text: 'Offline answer [E1]' }] } },
      { type: 'response.completed', response: { id: 'resp_1', usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } } },
    ];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => new Promise(resolve => receiver.close(resolve)));
  const config = ['model_provider="probe"', 'model_providers.probe.name="probe"', 'model_providers.probe.wire_api="responses"',
    'model_providers.probe.base_url="http://127.0.0.1:' + receiver.address().port + '/v1"',
    'model_providers.probe.request_max_retries=0', 'model_providers.probe.stream_max_retries=0'];
  // The adapter constructs the production argv. Override only the transport and account environment.
  await writeFile(process.env.FLOORPLAN_CODEX, [
    "import { spawn } from 'node:child_process';",
    'const args = process.argv.slice(2); if (args[0] === "exec") args.splice(-1, 0, ...' + JSON.stringify(config.flatMap(value => ['-c', value])) + ');',
    'const child=spawn(' + JSON.stringify(installed.cmd) + ', [...' + JSON.stringify(installed.args) + ', ...args],',
    '{env:' + JSON.stringify(env) + ', windowsHide:true, stdio:"inherit"});',
    'child.once("exit", code => { process.exitCode = code ?? 1; });',
  ].join('\n'));
  assert.equal(await askCli({ kind: 'codex' }, messages, AbortSignal.timeout(30000)), 'Offline answer [E1]');
  assert.equal(requests.length, 1);
  const [{ url, json }] = requests;
  assert.equal(url, '/v1/responses');
  assert.deepEqual(json.tools || [], []);
  const input = JSON.stringify(json.input);
  assert.match(input, /synthetic E1/);
  assert.ok(!/PRIVATE-CONFIG-42|floorplan-ask-|synthetic-home/.test(input), 'Codex included local context');
  assert.ok(!json.input.some(item => item.type === 'additional_tools' && item.tools?.length), 'Codex included incremental tools');
  await writeFile(path.join(home, 'AGENTS.md'), 'SYNTHETIC-GLOBAL-42');
  await assert.rejects(askCli({kind: 'codex'}, messages), /allow them in AI provider settings/);
  assert.equal(requests.length, 1);
  assert.equal(await askCli({kind: 'codex', model: 'explicit-synthetic-model', allowGlobalInstructions: true},
    messages, AbortSignal.timeout(30000)), 'Offline answer [E1]');
  assert.equal(requests.length, 2);
  assert.ok(JSON.stringify(requests[1].json.input).includes('SYNTHETIC-GLOBAL-42'));
  assert.equal(requests[1].json.model, 'explicit-synthetic-model');
  assert.deepEqual(requests[1].json.tools || [], []);
  assert.ok(!requests[1].json.input.some(item => item.type === 'additional_tools' && item.tools?.length));
});

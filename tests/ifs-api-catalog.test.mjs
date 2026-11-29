import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArtifact } from '../ifs/lib/parse.mjs';
import { searchArtifacts } from '../ifs/lib/queries.mjs';
import { searchSymbols } from '../ifs/lib/symbols.mjs';
import { apiGuideLinks, parseServiceUrl, serviceContracts } from '../ifs/assets/api-guide.mjs';

function artifact(kind, name, source, id) {
  return { ...parseArtifact('demo/' + name + '.' + kind, kind, 'Core', Buffer.from(source)), id };
}

test('projection searches use source API metadata and match service names', () => {
  const orders = artifact('projection', 'Orders', [
    'projection Orders;', 'component DEMO;', 'layer Core;',
    'category Users,', '  ExternalB2B;', 'apiclass Premium;', 'deprecated true;',
    'businessobject OrdersBO {', '  synonyms = "Orders";', '}',
    'entityset Orders for Order;', 'entity Order {', '  apiclass Discouraged;', '}',
  ].join('\n'), 0);
  const stock = artifact('projection', 'Stock', [
    'projection Stock;', 'layer Core;', '-- category Integration;',
    'entity Stock {', '  category Integration;', '}',
  ].join('\n'), 1);
  assert.deepEqual(orders.api, { categories: ['Users', 'ExternalB2B'], apiClass: 'Premium', deprecated: true, businessObject: 'OrdersBO' });
  assert.equal(stock.api, undefined);
  const index = { ordered: [orders, stock], files: [orders, stock] };
  assert.deepEqual(searchArtifacts(index, { kind: 'projection', apiCategory: 'ExternalB2B', apiClass: 'Premium', apiDeprecated: '1',
    q: 'orders.svc' }).items.map(file => [file.name, file.api.apiClass]), [['Orders', 'Premium']]);
  assert.equal(searchArtifacts(index, { kind: 'projection', apiCategory: 'Integration' }).total, 0);
});

test('projection declaration search excludes the same function name from PL/SQL and fragments', () => {
  const files = [
    artifact('projection', 'Orders', 'projection Orders;\nfunction Resolve Text;', 0),
    artifact('plsql', 'Orders', 'FUNCTION Resolve RETURN VARCHAR2 IS BEGIN RETURN NULL; END Resolve;', 1),
    artifact('fragment', 'OrderFragment', 'fragment OrderFragment;\nfunction Resolve Text;', 2),
  ];
  const index = { files, ordered: files };
  assert.equal(searchSymbols(index, { kind: 'function', q: 'Resolve' }).total, 3);
  assert.deepEqual(searchSymbols(index, { kind: 'function', q: 'Resolve', artifactKind: 'projection' })
    .items.map(item => [item.name, item.artifactKind]), [['Resolve', 'projection']]);
});

test('outbound models keep declared source names and methods', () => {
  const model = artifact('outbound', 'PhysicalName', 'outbound DocumentMessages;\ncomponent BUSINESS;\nlayer Core;\nmethod SendDocument {\n}', 0);
  assert.equal(model.name, 'DocumentMessages');
  assert.equal(model.component, 'BUSINESS');
  assert.deepEqual(model.members.map(member => [member.kind, member.name, member.line]), [['method', 'SendDocument', 4]]);
});

test('an observed service URL links to contracts without request parameters or identifiers', () => {
  const projection = parseServiceUrl('https://cfg.example.com:8443/b2b/ifsapplications/projection/v1/Orders.svc/OrderSet(42)?token=secret#tab');
  assert.deepEqual(projection, { name: 'Orders', kind: 'projection',
    service: 'https://cfg.example.com:8443/b2b/ifsapplications/projection/v1/Orders.svc' });
  assert.deepEqual(serviceContracts(projection.service).map(([, href]) => new URL(href).pathname.split('/').at(-1)), [
    '$openapi', '$openapi', '$metadata',
  ]);
  assert.match(serviceContracts(projection.service)[1][1], /\?V2$/);
  const entity = parseServiceUrl('https://cfg.example.com/int/ifsapplications/entity/v1/OrderEntity.svc/$metadata');
  assert.equal(entity.kind, 'entity');
  assert.equal(entity.name, 'OrderEntity');
  for (const raw of ['javascript:alert(1)', 'https://user:password@cfg.example.com/main/ifsapplications/projection/v1/Orders.svc',
    'https://cfg.example.com/not-ifs/Orders.svc', 'https://cfg.example.com/main/ifsapplications/projection/v1/Orders.svcx',
    'https://cfg.example.com/main/ifsapplications/entity/v1/OrderEntity.svc', 'http://cfg.example.com/main/ifsapplications/projection/v1/Orders.svc']) {
    assert.equal(parseServiceUrl(raw), null);
  }
});

test('API guide links follow the indexed release and label the general reference fallback', () => {
  assert.match(apiGuideLinks({ label: '25.2.6' }).openapi, /\/25r2\//);
  const older = apiGuideLinks({ label: '23.2.7' });
  assert.match(older.technical, /\/23r2\//);
  assert.match(older.guideEdition, /reference/);
  assert.equal(apiGuideLinks({ label: 'Internal branch' }).technical, 'https://docs.ifs.com/');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArtifact } from '../ifs/lib/parse.mjs';

function scan(body) {
  return parseArtifact('sales/source/sales/Review-Cust.plsql', 'plsql', 'Cust', Buffer.from(body)).nullComparisons ?? [];
}

test('anchors literal NULL equality on either side in PL/SQL branch and loop conditions', () => {
  const source = ['IF x_ = NULL THEN', '  NULL;', 'ELSIF NULL <> x_ THEN', '  NULL;', 'END IF;',
    'WHILE enabled_ AND (x_ !=', '  NULL) LOOP', '  NULL;', 'END LOOP;'].join('\n');
  assert.deepEqual(scan(source), [1, 3, 6]);
});

test('valid null tests, assignments, conditional compilation and literals do not become findings', () => {
  const source = ["IF x_ IS NOT NULL AND y_ IS NULL THEN", "  UPDATE t SET col = NULL;",
    "  result_ := NULL;", "  text_ := q'[IF x_ = NULL THEN]';", 'END IF;',
    '-- IF NULL = x_ THEN', '/* IF x_ = NULL THEN */', '$IF flag = NULL $THEN', '$END',
    'IF Is_Ready(value_ => NULL) THEN', ' NULL;', 'END IF;', 'IF X$NULL = x_ THEN NULL; END IF;',
    'IF x_ = NULLABLE THEN NULL; END IF;'].join('\n');
  assert.deepEqual(scan(source), []);
});

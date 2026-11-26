import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseArtifact } from '../ifs/lib/parse.mjs';

function scan(body) {
  return parseArtifact('sales/source/sales/Review-Cust.plsql', 'plsql', 'Cust', Buffer.from(body)).nullComparisons ?? [];
}

test('preserves every line of the independently labelled Core and Cust cases', async () => {
  for (const [name, expected] of [
    ['HeldPredicates.plsql', [10, 13, 17, 18, 21, 24, 25, 28, 32]],
    ['HeldLoop-Cust.plsql', [7, 13, 14, 16, 17, 20]],
  ]) {
    const bytes = await readFile(new URL('./fixtures/ifs-null/' + name, import.meta.url));
    const record = parseArtifact('demo/source/demo/database/' + name, 'plsql', name.includes('-Cust') ? 'Cust' : 'Core', bytes);
    assert.deepEqual(record.nullComparisons, expected);
  }
});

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

test('distinguishes parenthesized literal operands from expressions and nullable arguments', () => {
  const branches = [
    'IF value_ = (NULL) THEN NULL; END IF;', 'IF ((NULL)) <> value_ THEN NULL; END IF;',
    'IF CASE WHEN flag_ THEN a_ ELSE b_ END = NULL THEN NULL; END IF;',
    'CASE WHEN value_ = NULL THEN NULL; END CASE;',
    'CONTINUE WHEN NULL <> value_;', 'EXIT WHEN value_ = NULL;',
    'IF NVL(value_, NULL) = other_ THEN NULL; END IF;',
    'IF (one_arg(NULL)) = other_ THEN NULL; END IF;',
    'IF value_ = CASE WHEN flag_ THEN NULL ELSE other_ END THEN NULL; END IF;',
    "IF value_ = NULL || 'suffix' THEN NULL; END IF;",
    "IF 'prefix' || NULL = other_ THEN NULL; END IF;",
  ];
  assert.deepEqual(scan(branches.join('\n')), [1,2,3,4,5,6]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { listTraceRoutines, projectTrace, traceRoutine } from '../ifs/lib/trace.mjs';

test('finds executable routines and chooses the innermost routine at a source line', () => {
  const source = [
    'CREATE OR REPLACE PACKAGE BODY Stock_Service_API AS',
    'PROCEDURE Record_Stock(part_ IN NUMBER);',
    '@Override',
    'PROCEDURE Record_Stock(part_ IN NUMBER) IS',
    "   fake_ VARCHAR2(200) := q'[FUNCTION Fake RETURN NUMBER IS BEGIN END;]';",
    '   PROCEDURE Write_Log IS',
    '   BEGIN',
    '     Change_Log_API.Add_Entry(part_);',
    '   END Write_Log;',
    'BEGIN',
    '   Write_Log;',
    'END Record_Stock;',
    'FUNCTION Read_Stock RETURN NUMBER IS',
    'BEGIN RETURN 1; END;',
    'END Stock_Service_API;',
  ].join('\r\n');

  assert.deepEqual(listTraceRoutines(source).map(({ name, line, endLine, annotation }) =>
    [name, line, endLine, annotation]), [
    ['Record_Stock', 4, 12, 'override'], ['Write_Log', 6, 9, undefined], ['Read_Stock', 13, 14, undefined],
  ]);
  assert.equal(traceRoutine(source, 8).routine.label, 'Stock_Service_API.Write_Log');
  assert.equal(traceRoutine(source, 2), null);
  assert.equal(traceRoutine(source, 4).steps[0].target, 'Stock_Service_API.Write_Log');
  assert.equal(traceRoutine(source, 4).steps[0].local, true);
  assert.equal(traceRoutine(source, 4).steps[0].line, 11);
  assert.equal(traceRoutine(source, null, { methodName: 'read_stock' }).routine.line, 13);
});

test('reports nested calls, SQL relations, writes and returned expressions in source order', () => {
  const trace = traceRoutine([
    'FUNCTION Update_Stock RETURN NUMBER IS',
    '  count_ NUMBER := Count_API.Initial_Value();',
    'BEGIN',
    '  Audit_API.Report(Details_API.Name());',
    '  WITH matching AS (SELECT qty FROM source_tab)',
    '  SELECT q.qty INTO count_ FROM matching q JOIN extra_tab e ON e.id = q.qty;',
    '  INSERT INTO target_tab SELECT qty FROM secondary_tab;',
    '  UPDATE target_tab SET qty = count_ WHERE id = 7;',
    '  DELETE FROM old_tab WHERE id = 7;',
    '  MERGE INTO delta_tab d USING remote.snapshot_tab s ON (d.id = s.id)',
    '    WHEN MATCHED THEN UPDATE SET d.qty = s.qty;',
    '  RETURN Count_API.Final_Value(count_);',
    'END Update_Stock;',
  ].join('\n'), 1, { packageName: 'Stock_API' });

  assert.deepEqual(trace.steps.map(({ kind, target, line }) => [kind, target, line]), [
    ['call', 'Count_API.Initial_Value', 2], ['call', 'Details_API.Name', 4], ['call', 'Audit_API.Report', 4],
    ['read', 'source_tab', 5], ['read', 'extra_tab', 6], ['write', 'target_tab', 7],
    ['read', 'secondary_tab', 7], ['write', 'target_tab', 8], ['write', 'old_tab', 9],
    ['write', 'delta_tab', 10], ['read', 'remote.snapshot_tab', 10],
    ['call', 'Count_API.Final_Value', 12], ['return', undefined, 12],
  ]);
  assert.equal(trace.steps.at(-1).expression, 'Count_API.Final_Value(count_)');
  assert.equal(trace.steps[9].operation, 'MERGE');
});

test('projects alternate IF and CASE paths and dims steps after a terminal branch', () => {
  const trace = traceRoutine(`PROCEDURE Apply IS
BEGIN
  IF Check_API.Is_Ready() THEN
    RETURN;
  ELSIF reviewed_ THEN
    Review_API.Apply();
  END IF;
  CASE action_
    WHEN 'A' THEN Add_API.Run;
    WHEN 'C' THEN Change_API.Run();
    ELSE Error_SYS.Record_General('Stock', 'INVALID: Action is invalid');
  END CASE;
  Log_API.Complete();
END Apply;`, 1);

  assert.deepEqual(trace.steps.map((step) => step.kind), ['call', 'branch', 'branch', 'call']);
  const [, condition, choice] = trace.steps;
  assert.deepEqual(condition.branches.map(({ label }) => label), ['IF Check_API.Is_Ready()', 'ELSIF reviewed_', 'No ELSE']);
  assert.equal(choice.construct, 'case');
  assert.deepEqual(projectTrace(trace.steps).filter(({ reachable }) => !reachable).map(({ kind }) => kind),
    ['branch', 'call', 'call']);
  const review = projectTrace(trace.steps, { [condition.id]: 1, [choice.id]: 2 });
  assert.equal(review.find(({ target }) => target === 'Review_API.Apply').reachable, true);
  assert.equal(review.find(({ kind }) => kind === 'error').reachable, true);
  assert.equal(review.find(({ target }) => target === 'Log_API.Complete').reachable, false);
  const fallback = projectTrace(trace.steps, { [condition.id]: 2 });
  assert.equal(fallback.find(({ target }) => target === 'Log_API.Complete').reachable, true);
});

test('connects cursor reads with execution and models loop control and exception paths', () => {
  const trace = traceRoutine(`PROCEDURE Check_Stock IS
  CURSOR active_ IS SELECT id FROM active_tab;
  CURSOR unused_ IS SELECT id FROM unused_tab;
BEGIN
  FOR entry_ IN active_ LOOP
    CONTINUE WHEN entry_.id = 0;
    EXIT;
    Audit_API.Unreachable();
  END LOOP;
  DECLARE carry_ NUMBER;
  BEGIN
    RAISE missing_stock;
  EXCEPTION
    WHEN missing_stock OR no_data_found THEN Audit_API.Recover();
    WHEN OTHERS THEN RAISE;
  END;
  Audit_API.Finish();
END Check_Stock;`, 1);
  const [loop, block] = trace.steps;
  assert.equal(loop.kind, 'loop');
  assert.equal(loop.steps[0].target, 'active_tab');
  assert.equal(loop.steps[0].line, 2);
  assert.equal(loop.steps[0].executionLine, 5);
  assert.equal(loop.steps[1].condition, 'entry_.id = 0');
  const handler = block.steps[1];
  assert.equal(handler.construct, 'exception');
  assert.equal(handler.branches[1].label, 'WHEN missing_stock OR no_data_found');
  const recovery = projectTrace(trace.steps, { [handler.id]: 1 });
  assert.equal(recovery.find(({ target }) => target === 'Audit_API.Unreachable').reachable, false);
  assert.equal(recovery.find(({ target }) => target === 'Audit_API.Recover').reachable, true);
  assert.equal(recovery.find(({ target }) => target === 'Audit_API.Finish').reachable, true);
  const rethrow = projectTrace(trace.steps, { [handler.id]: 2 });
  assert.equal(rethrow.find(({ target }) => target === 'Audit_API.Finish').reachable, false);
});

test('keeps source positions through comments, SQL alternative quotes and IFS compile guards', () => {
  const source = `@Overtake
PROCEDURE Compile_Sample AS
BEGIN
  /* Vendor_API.Skip();
     RETURN; */
  $IF Component_STOCK_SYS.INSTALLED $THEN
    Bind_API.Read(q'!quotes ''; Ignored_API.Run(); END IF;!');
  $END
  $IF $$log_mode $THEN
    Audit_API.New_Mode();
  $ELSE
    Audit_API.Old_Mode();
  $END
  RETURN;
END Compile_Sample;`;
  const trace = traceRoutine(source, 1, { packageName: 'Compile_API' });
  assert.equal(trace.routine.annotation, 'overtake');
  assert.deepEqual(trace.steps.map(({ kind, line }) => [kind, line]), [['call', 7], ['branch', 9], ['return', 14]]);
  assert.equal(trace.steps[1].construct, 'compile');
  assert.equal(trace.steps[1].branches[1].steps[0].target, 'Audit_API.Old_Mode');
  const limited = traceRoutine(source, 2, { maxSteps: 2 });
  assert.equal(limited.truncated, true);
  assert.equal(limited.steps.length, 2);
  assert.deepEqual(limited.steps[1].branches.map(({ steps }) => steps), [[], []]);
});

test('reads physical tables in nested queries without treating SQL expressions and schemas as calls', () => {
  const trace = traceRoutine(`PROCEDURE Update_Dates IS
BEGIN
  INSERT INTO inv.target_tab(month_)
    SELECT EXTRACT(MONTH FROM a.order_date)
      FROM inv.orders_tab a, inv.customer_tab b
      WHERE EXISTS (SELECT 1 FROM (SELECT 1 FROM inv.version_tab));
  MERGE INTO inv.other_tab d
    USING (SELECT id FROM inv.latest_tab) s
    ON (d.id = s.id) WHEN MATCHED THEN UPDATE SET d.id = s.id;
END;`, 1);
  assert.deepEqual(trace.steps.map(({ kind, target }) => [kind, target]), [
    ['write', 'inv.target_tab'], ['read', 'inv.orders_tab'], ['read', 'inv.customer_tab'],
    ['read', 'inv.version_tab'], ['write', 'inv.other_tab'], ['read', 'inv.latest_tab'],
  ]);
});

test('suppresses all CTE aliases for insert sources and nested query blocks', () => {
  const trace = traceRoutine(`PROCEDURE Collect IS
BEGIN
  INSERT INTO result_tab
    WITH prepared AS (SELECT id FROM supply_tab),
         chosen(id) AS (SELECT p.id FROM prepared p JOIN source_tab s ON s.id = p.id)
    SELECT id FROM chosen;
  SELECT COUNT(*) INTO count_ FROM result_tab, (WITH result_tab AS (SELECT id FROM details_tab),
    final_data AS (SELECT id FROM result_tab) SELECT id FROM final_data) v;
  WITH result_tab AS (SELECT id FROM local_tab)
    SELECT COUNT(*) INTO count_ FROM result_tab@archive.example.net;
END;`, 1);
  assert.deepEqual(trace.steps.map(({ kind, target }) => [kind, target]), [
    ['write', 'result_tab'], ['read', 'supply_tab'], ['read', 'source_tab'], ['read', 'result_tab'], ['read', 'details_tab'],
    ['read', 'local_tab'], ['read', 'result_tab@archive.example.net'],
  ]);
});

test('traces statically known dynamic SQL while leaving runtime SQL opaque', () => {
  const trace = traceRoutine(`PROCEDURE Rebuild IS
BEGIN
  EXECUTE IMMEDIATE 'UPDATE inventory_tab SET name = :1' USING Bind_API.Get_Name();
  EXECUTE IMMEDIATE q'[SELECT COUNT(*) FROM item_tab WHERE label = 'dash--']' INTO count_;
  OPEN records_ FOR ('SELECT id ' || 'FROM shipping_tab') USING value_;
  EXECUTE IMMEDIATE 'DELETE FROM ' || Resolver_API.Table_Name();
  OPEN records_ FOR Select_API.Build_Query();
  EXECUTE IMMEDIATE 'SELECT id FROM suppressed_tab';
  EXECUTE IMMEDIATE 'BEGIN Hidden_API.Do_Work(); END;';
END;`, 1);
  assert.deepEqual(trace.steps.map(({ kind, target, line, dynamic, textKnown }) => [kind, target, line, dynamic, textKnown]), [
    ['call', 'Bind_API.Get_Name', 3, undefined, undefined],
    ['write', 'inventory_tab', 3, true, undefined],
    ['read', 'item_tab', 4, true, undefined],
    ['read', 'shipping_tab', 5, true, undefined],
    ['call', 'Resolver_API.Table_Name', 6, undefined, undefined],
    ['dynamic-sql', undefined, 6, true, false],
    ['call', 'Select_API.Build_Query', 7, undefined, undefined],
    ['dynamic-sql', undefined, 7, true, false],
    ['dynamic-sql', undefined, 8, true, true],
    ['dynamic-sql', undefined, 9, true, true],
  ]);
  assert.ok(trace.steps[8].label.endsWith('(SELECT requires INTO)'));
  assert.equal(new Set(trace.steps.map(step => step.id)).size, trace.steps.length);
});

test('keeps earlier predicate calls in a scenario that reaches a later alternative', () => {
  const trace = traceRoutine(`PROCEDURE Execute IS
BEGIN
  IF Check_API.First() THEN
    Handle_API.One();
  ELSIF Check_API.Second() THEN
    Handle_API.Two();
  ELSE
    Handle_API.Three();
  END IF;
END;`, 1);
  const branch = trace.steps[1];
  const scenario = projectTrace(trace.steps, { [branch.id]: 2 });
  assert.deepEqual(scenario.filter(({ kind }) => kind === 'call').map(({ target }) => target),
    ['Check_API.First', 'Check_API.Second', 'Handle_API.Three']);
});

test('recognizes IFS owner substitution and annotation lines inside executable blocks', () => {
  const trace = traceRoutine(`PROCEDURE Execute IS
BEGIN
  @DynamicComponentDependency INVENTORY
  IF Gate_API.Allowed() THEN
    &AO..Stock_API.Update_Qty();
  END IF;
  Log_API.Complete();
END;`, 1);
  assert.deepEqual(trace.steps.map(({ kind }) => kind), ['call', 'branch', 'call']);
  const [call] = trace.steps[1].branches[0].steps;
  assert.deepEqual([call.package, call.method, call.schema, call.line], ['Stock_API', 'Update_Qty', 'AO', 5]);
});

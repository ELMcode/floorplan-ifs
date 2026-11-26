'use strict';

const findingReviews = {
  PLSQL_NULL_COMPARISON: 'Use IS NULL or IS NOT NULL when testing for a missing value. Check the intended behavior of the entire condition when another operand is true or false.',
  AMBIGUOUS: 'Compare the candidates by owning component, layer and declaration scope. Bind to the intended declaration. For PL/SQL, verify the package and the exact overload.',
  UNRESOLVED: 'Check the target name, layer visibility and the indexed roots. If the target is generated, verify its owning model and generated contract in Developer Studio.',
  INCLUDE_CYCLE: 'Follow the include chain to the edge that closes it. Move shared declarations into a leaf fragment and have both consumers include that leaf.',
  CUST_INCLUDE_CYCLE: 'Follow the cycle through the Cust include edges. Replace the edge that closes it with a shared leaf fragment or remove a redundant include.',
  LAYER_MISMATCH: 'Check the intended layer and the configured input directory. Correct the Cust header if it was generated for the wrong layer, or reindex with the proper root.',
  DUPLICATE_DEFINITION: 'Open both declarations and their include paths. Keep a single owner for the shared definition, or give genuinely distinct declarations distinct names and update their references.',
  MISSING_OVERRIDE: 'Confirm these declarations represent one layered contract. Add the supported override for an intentional extension, or rename an independent Cust declaration and update its uses.',
  OVERRIDE_NO_BASE: 'Check the same unit and included fragments for the base and verify the kind, scope and signature. When the expected base is generated, verify the owning model before changing the annotation.',
  CONNECTION_MISSING: 'Check the calling component’s merged deploy.ini profiles. Declare a STATIC connection for mandatory access. For optional access, declare DYNAMIC and guard the reference.',
  DYNAMIC_NOT_GUARDED: 'Use the installation condition for the component that controls availability. Check both the installed and absent cases, including indirect optional connections.',
  COLUMN_AMBIGUOUS: 'Use the two relation definitions to identify the intended column. Qualify its use with the correct alias in the Cust query.',
  DATATYPE_MISMATCH: 'Follow the value to the expression, return declaration or %TYPE anchor. Align the Cust model with the intended type and length, or use a conversion that matches the consumer contract.',
  CALL_ARITY_MISMATCH: 'Check the declared overloads, required arguments and defaults. Supply the intended arguments and verify their names, modes and types before changing the call.',
};

function findingGuidance(issue, file = {}) {
  const { code, kind } = issue;
  if (!Object.hasOwn(findingReviews, code)) return null;
  let review = findingReviews[code], pattern;
  switch (code) {
    case 'AMBIGUOUS':
      if (kind === 'call') pattern = 'Warehouse_API.Read_Label(id_ => id_);';
      break;
    case 'UNRESOLVED':
      if (kind === 'projection') pattern = 'projection ExampleHandling;';
      if (kind === 'include') pattern = 'include fragment ExampleShared;';
      break;
    case 'INCLUDE_CYCLE':
    case 'CUST_INCLUDE_CYCLE':
      pattern = 'include fragment ExampleShared;';
      break;
    case 'LAYER_MISMATCH':
      if (file.layer === 'Cust' && ['client', 'projection', 'fragment', 'plsql', 'plsvc', 'views', 'storage'].includes(file.kind)) pattern = 'layer Cust;';
      break;
    case 'MISSING_OVERRIDE':
      if (['plsql', 'plsvc'].includes(file.kind) && kind === 'procedure') {
        review += ' Retain the lower-layer procedure call through super.';
        pattern = '@Override\nPROCEDURE Validate___ (id_ IN NUMBER)\nIS\nBEGIN\n   super(id_);\nEND Validate___;';
      }
      break;
    case 'CONNECTION_MISSING':
      pattern = '[Connections]\nEXAMPLE=STATIC';
      break;
    case 'DYNAMIC_NOT_GUARDED':
      if (kind === 'include') pattern = '@DynamicComponentDependency EXAMPLE\ninclude fragment ExampleShared;';
      else if (['plsql', 'plsvc'].includes(file.kind)) {
        pattern = '$IF Component_EXAMPLE_SYS.INSTALLED $THEN\n   Example_API.Apply(id_);\n$END';
      }
      break;
    case 'COLUMN_AMBIGUOUS':
      if (file.layer === 'Core') review = 'Review the added Cust column against the Core query. Consider a distinct Cust column name and update the model and its dependents together.';
      else pattern = 'SELECT q.status\nFROM queue_tab q JOIN event_tab e ON e.queue_id = q.id;';
      break;
    case 'DATATYPE_MISMATCH':
      if (issue.expected && issue.actual) review = `The model declares ${issue.expected} and the indexed source supplies ${issue.actual}. ` + review;
      break;
    case 'CALL_ARITY_MISMATCH':
      pattern = 'Example_API.Apply(id_ => id_, site_ => site_);';
      break;
  }
  return { review, pattern };
}

function findingReviewBlock(issue, file, expanded) {
  const guide = findingGuidance(issue, file);
  if (!guide && !issue.fix) return null;
  const details = el('details', undefined, 'finding-review');
  details.open = expanded;
  details.append(el('summary', guide?.pattern ? 'Review and fix pattern' : 'Review guidance'));
  if (issue.fix) details.append(el('p', issue.fix));
  if (guide) details.append(el('p', guide.review));
  if (guide?.pattern) details.append(el('small', 'Illustrative pattern'), el('pre', guide.pattern));
  if (issue.assumption) details.append(el('small', issue.assumption));
  return details;
}

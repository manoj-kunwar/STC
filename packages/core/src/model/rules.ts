import type { Attribute, BoolExpr, LogicalType, ModelDoc, ModelObject, Operand, ValueExpr, Vvl } from '@stc/schema';
import type { OpContext, Rule } from '../doc/kind.js';
import { parseRef } from '../ids/refs.js';
import { diag, type Diagnostic, type ErrorCode, type Fix } from '../validate/codes.js';

/** The specific remedy for a local ref that resolves to nothing, by the code it is reported as. */
const MISSING_HINT: Partial<Record<ErrorCode, string>> = {
  REF_DANGLING: 'Point it at an ID that exists in this model, or remove the reference.',
  VVL_UNKNOWN: 'Add the code list (addVvl), point at an existing one, or unassign it (assignVvl with vvlRef null).',
  REL_ENDPOINT_MISSING: 'Point the relationship at an existing object (updateRelationship), or remove it (removeRelationship).',
  REALIZES_TARGET_MISSING: 'Add the conceptual object, or remove this entry from realizes (updateObject).',
  SUPERTYPE_INVALID: 'Point supertype at an existing object, or unset it (updateObject).',
};

/** Structural rules: unique IDs, local and cross-model refs, VVL codes, realizes layers, Expr refs. */
export const modelRules: readonly Rule<ModelDoc>[] = [{ gates: ['apply', 'validate', 'check'], check: checkModel }];

function checkModel(doc: ModelDoc, ctx: OpContext): Diagnostic[] {
  const out: Diagnostic[] = [];
  const self = doc.model.id;
  const objects = new Map(doc.objects.map((o) => [o.id, o]));
  const attrs = new Map(doc.objects.flatMap((o) => o.attributes.map((a) => [a.id, a] as const)));
  const vvls = new Map(doc.vvls.map((v) => [v.id, v]));
  const rels = new Map(doc.relationships.map((r) => [r.id, r]));

  // Attribute IDs are model-wide: Expr and params refer to them without the object.
  const ids: [string, string][] = [
    ...doc.vvls.map((v, i): [string, string] => [v.id, `/vvls/${i}/id`]),
    ...doc.objects.flatMap((o, i): [string, string][] => [
      [o.id, `/objects/${i}/id`],
      ...o.attributes.map((a, j): [string, string] => [a.id, `/objects/${i}/attributes/${j}/id`]),
    ]),
    ...doc.relationships.map((r, i): [string, string] => [r.id, `/relationships/${i}/id`]),
    ...doc.physical.flatMap((t, i): [string, string][] => [
      [t.id, `/physical/${i}/id`],
      ...(t.columns ?? []).map((c, j): [string, string] => [c.id, `/physical/${i}/columns/${j}/id`]),
    ]),
    ...doc.diagrams.map((d, i): [string, string] => [d.id, `/diagrams/${i}/id`]),
  ];
  const seen = new Set<string>();
  for (const [id, path] of ids) {
    if (seen.has(id)) out.push(diag('ID_DUPLICATE', path, id, `ID ${id} is used more than once.`, `Give this second ${id} a new, unused ID.`));
    seen.add(id);
  }

  /** Local refs look in `local`; `<modelId>:<id>` refs go through the registry. Returns the entity or undefined. */
  function ref<T>(r: string, path: string, objectId: string | null, local: ReadonlyMap<string, T>, missing: ErrorCode, fixes?: Fix[]): T | undefined {
    const { modelId, id } = parseRef(r);
    if (modelId === null) {
      const e = local.get(id);
      if (e === undefined) out.push(diag(missing, path, objectId, `${r} does not exist in model ${self}.`, MISSING_HINT[missing], fixes));
      return e;
    }
    if (!ctx.registry) {
      out.push(diag('REF_CROSS_UNCHECKED', path, objectId, `${r} was not checked: no registry was given.`, `Run with --registry to check ${r}.`));
      return undefined;
    }
    const res = ctx.registry.resolve(r, self, doc.imports);
    if (res.ok) return res.entity as T;
    if (res.reason === 'not-imported') {
      out.push(diag('REF_CROSS_NOT_IMPORTED', path, objectId, `${r} is used but not listed in imports.`, `Add ${id} to the import of model ${modelId} (addImport).`));
    } else {
      const what = res.reason === 'model-missing' ? `model ${modelId} is not in the registry` : `model ${modelId} has no ${id}`;
      const hint = res.reason === 'model-missing' ? `Register ${modelId} (stc registry add), or fix the model ID.` : `Point it at an element ${modelId} has.`;
      out.push(diag('REF_CROSS_UNRESOLVED', path, objectId, `${r} does not resolve: ${what}.`, hint));
    }
    return undefined;
  }

  /** Quiet VVL lookup for code checks; the vvlRef itself is reported where it is declared. */
  function vvlOf(a: Attribute | undefined): Vvl | undefined {
    if (a?.vvlRef === undefined) return undefined;
    const { modelId, id } = parseRef(a.vvlRef);
    if (modelId === null) return vvls.get(id);
    const res = ctx.registry?.resolve(a.vvlRef, self, doc.imports);
    return res?.ok ? (res.entity as Vvl) : undefined;
  }

  function codes(a: Attribute | undefined, values: readonly unknown[], path: (k: number) => string, objectId: string): void {
    const v = vvlOf(a);
    if (!v) return;
    values.forEach((value, k) => {
      if (!v.values.some((x) => x.code === value)) {
        out.push(diag('VVL_CODE_UNKNOWN', path(k), objectId, `${JSON.stringify(value)} is not a code of ${v.id}.`, `Use a code of ${v.id}, or add ${JSON.stringify(value)} to it (addVvlValue).`));
      }
    });
  }

  /** Only local attributes are code-checked: a foreign attribute's vvlRef is relative to its own model. */
  function operand(o: Operand, path: string, objectId: string): Attribute | undefined {
    if (!('attr' in o)) return undefined;
    const a = ref(o.attr, `${path}/attr`, objectId, attrs, 'REF_DANGLING');
    return parseRef(o.attr).modelId === null ? a : undefined;
  }

  function boolExpr(e: BoolExpr, path: string, objectId: string): void {
    switch (e.op) {
      case 'and':
      case 'or':
        e.args.forEach((x, k) => boolExpr(x, `${path}/args/${k}`, objectId));
        return;
      case 'not':
        boolExpr(e.arg, `${path}/arg`, objectId);
        return;
      case 'isNull':
        operand(e.arg, `${path}/arg`, objectId);
        return;
      case 'in':
        codes(operand(e.left, `${path}/left`, objectId), e.values, (k) => `${path}/values/${k}`, objectId);
        return;
      default: {
        const l = operand(e.left, `${path}/left`, objectId);
        const r = operand(e.right, `${path}/right`, objectId);
        if (e.op !== 'eq' && e.op !== 'ne') return;
        if ('value' in e.right) codes(l, [e.right.value], () => `${path}/right/value`, objectId);
        if ('value' in e.left) codes(r, [e.left.value], () => `${path}/left/value`, objectId);
      }
    }
  }

  /** Value expressions use attribute refs the same way; a BoolExpr inside one is checked as a predicate. */
  function valueExpr(e: ValueExpr, path: string, objectId: string): void {
    if ('attr' in e) {
      operand(e, path, objectId);
      return;
    }
    if ('value' in e) return;
    switch (e.op) {
      case 'add':
      case 'sub':
      case 'mul':
      case 'div':
        valueExpr(e.left, `${path}/left`, objectId);
        valueExpr(e.right, `${path}/right`, objectId);
        return;
      case 'coalesce':
        e.args.forEach((x, k) => valueExpr(x, `${path}/args/${k}`, objectId));
        return;
      case 'case':
        e.whens.forEach((w, k) => {
          boolExpr(w.when, `${path}/whens/${k}/when`, objectId);
          valueExpr(w.then, `${path}/whens/${k}/then`, objectId);
        });
        if (e.else !== undefined) valueExpr(e.else, `${path}/else`, objectId);
        return;
      default:
        boolExpr(e, path, objectId);
    }
  }

  /** Coarse type of an attribute or value expression, for checking derivation operands. `unknown` skips the check. */
  type Kind = 'number' | 'string' | 'boolean' | 'unknown';
  const KIND: Readonly<Record<LogicalType, Kind>> = {
    integer: 'number',
    bigint: 'number',
    decimal: 'number',
    boolean: 'boolean',
    string: 'string',
    date: 'string',
    timestamp: 'string',
    timestamp_tz: 'string',
    binary: 'string',
    uuid: 'string',
  };

  /** Resolves an attribute ref quietly for type checks (cross-model refs need a registry); missing refs are reported elsewhere. */
  function attrOf(r: string): Attribute | undefined {
    const { modelId, id } = parseRef(r);
    if (modelId === null) return attrs.get(id);
    const res = ctx.registry?.resolve(r, self, doc.imports);
    return res?.ok ? (res.entity as Attribute) : undefined;
  }

  function kindOfValue(e: ValueExpr, path: string, objectId: string): Kind {
    if ('attr' in e) {
      const a = attrOf(e.attr);
      return a ? KIND[a.logicalType] : 'unknown';
    }
    if ('value' in e) return typeof e.value === 'number' ? 'number' : typeof e.value === 'boolean' ? 'boolean' : 'string';
    switch (e.op) {
      case 'and':
      case 'or':
      case 'not':
      case 'eq':
      case 'ne':
      case 'lt':
      case 'le':
      case 'gt':
      case 'ge':
      case 'in':
      case 'isNull':
        return 'boolean';
      case 'add':
      case 'sub':
      case 'mul':
      case 'div': {
        const l = kindOfValue(e.left, `${path}/left`, objectId);
        const r = kindOfValue(e.right, `${path}/right`, objectId);
        if (l !== 'unknown' && l !== 'number') {
          out.push(diag('DERIVATION_TYPE_INVALID', `${path}/left`, objectId, `Arithmetic on ${objectId} needs a numeric operand, but the left operand is ${l}.`, `Use a numeric attribute or literal as the left operand (${e.op} works on integer, bigint and decimal).`));
        }
        if (r !== 'unknown' && r !== 'number') {
          out.push(diag('DERIVATION_TYPE_INVALID', `${path}/right`, objectId, `Arithmetic on ${objectId} needs a numeric operand, but the right operand is ${r}.`, `Use a numeric attribute or literal as the right operand (${e.op} works on integer, bigint and decimal).`));
        }
        return l === 'unknown' && r === 'unknown' ? 'unknown' : 'number';
      }
      case 'coalesce': {
        return unify(e.args.map((x, k) => [kindOfValue(x, `${path}/args/${k}`, objectId), `${path}/args/${k}`, `coalesce argument ${k + 1}`] as const), `${e.op} on ${objectId}`, objectId);
      }
      case 'case': {
        const branches: (readonly [Kind, string, string])[] = e.whens.map((w, k) => [kindOfValue(w.then, `${path}/whens/${k}/then`, objectId), `${path}/whens/${k}/then`, `case branch ${k + 1}`] as const);
        if (e.else !== undefined) branches.push([kindOfValue(e.else, `${path}/else`, objectId), `${path}/else`, 'case else'] as const);
        return unify(branches, `${e.op} on ${objectId}`, objectId);
      }
    }
  }

  /** All branches of coalesce/case must share one kind; the first known kind is the result. Mismatches are reported at the branch. */
  function unify(branches: readonly (readonly [Kind, string, string])[], what: string, objectId: string): Kind {
    const first = branches.find(([k]) => k !== 'unknown');
    if (!first) return 'unknown';
    const [kind] = first;
    for (const [k, path, label] of branches) {
      if (k !== 'unknown' && k !== kind) {
        out.push(diag('DERIVATION_TYPE_INVALID', path, objectId, `${label} of ${what} is ${k}, but the other branches are ${kind}.`, `Make every branch of ${what} the same type (${kind}).`));
      }
    }
    return kind;
  }

  /** The derivation's result must fit the attribute it derives. Precision and scale of arithmetic results are not checked yet. */
  function derivation(a: Attribute, e: ValueExpr, path: string): void {
    const want = KIND[a.logicalType];
    const got = kindOfValue(e, path, a.id);
    if (got !== 'unknown' && got !== want) {
      out.push(diag('DERIVATION_TYPE_INVALID', path, a.id, `The derivation of ${a.id} produces ${got}, but ${a.id} is ${a.logicalType}.`, `Make the derivation produce a ${want} value, or change the logical type of ${a.id}.`));
    }
  }

  /** A declared FK attribute (D43) sits on the object that holds the relationship's FK columns. Key match and type are checked by physicalize. */
  function fkOf(fk: NonNullable<Attribute['fkOf']>, o: ModelObject, ap: string, attrId: string): void {
    const r = ref(fk.relationship, `${ap}/fkOf/relationship`, attrId, rels, 'REF_DANGLING');
    if (!r) return;
    if (r.cardinality === 'M:N' || r.physicalization?.pattern === 'bridge') {
      out.push(diag('FK_ATTRIBUTE_INVALID', `${ap}/fkOf`, attrId, `${r.id} is realized by a bridge table, so no object holds its FK columns; remove fkOf from ${attrId}.`));
    } else if (r.to !== o.id) {
      out.push(diag('FK_ATTRIBUTE_INVALID', `${ap}/fkOf`, attrId, `${r.id} puts its FK columns on ${r.to} (the to end); move ${attrId} to ${r.to} or remove its fkOf.`));
    } else if (fk.attr !== undefined) {
      // A kind may be keyed by the key of an object above it (D70).
      const chain = new Set<ModelObject>();
      for (let x = objects.get(r.from); x && !chain.has(x); x = objects.get(x.supertype ?? '')) chain.add(x);
      ref(fk.attr, `${ap}/fkOf/attr`, attrId, new Map([...chain].flatMap((x) => x.attributes.map((y) => [y.id, y] as const))), 'REF_DANGLING');
    }
  }

  doc.imports.forEach((imp, i) => {
    imp.vvls.forEach((v, k) => ref(`${imp.model}:${v}`, `/imports/${i}/vvls/${k}`, null, vvls, 'VVL_UNKNOWN'));
  });

  doc.vvls.forEach((v, i) => {
    const seenCodes = new Set<string>();
    v.values.forEach((x, j) => {
      if (seenCodes.has(x.code)) out.push(diag('VVL_CODE_DUPLICATE', `/vvls/${i}/values/${j}/code`, v.id, `Code ${x.code} appears twice in ${v.id}.`, `Give this second ${x.code} another code, or delete it.`));
      seenCodes.add(x.code);
    });
    v.values.forEach((x, j) => {
      if (x.parent !== undefined && !seenCodes.has(x.parent)) {
        const clear = { title: `Clear the parent of ${x.code}`, ops: [{ op: 'updateVvlValue', vvlId: v.id, code: x.code, unset: ['parent'] }] };
        out.push(diag('REF_DANGLING', `/vvls/${i}/values/${j}/parent`, v.id, `Parent code ${x.parent} is not in ${v.id}.`, `Add ${x.parent} to ${v.id} before ${x.code}, or clear its parent.`, [clear]));
      }
    });
  });

  const declared = doc.settings.tags && new Set(doc.settings.tags);
  doc.objects.forEach((o, i) => {
    const p = `/objects/${i}`;
    const own = new Map(o.attributes.map((a) => [a.id, a]));
    o.realizes?.forEach((r, k) => {
      const t = ref<ModelObject>(r, `${p}/realizes/${k}`, o.id, objects, 'REALIZES_TARGET_MISSING');
      if (t && !(o.layers.includes('logical') && t.layers.includes('conceptual'))) {
        out.push(diag('REALIZES_LAYER_INVALID', `${p}/realizes/${k}`, o.id, `${o.id} realizes ${r}, but realizes usually links a logical object to a conceptual one; check the target, or set settings.diagnostics.REALIZES_LAYER_INVALID to off if intended.`, `Check ${r} is the object ${o.id} implements, or silence REALIZES_LAYER_INVALID in settings.diagnostics.`));
      }
      // Local chains only: a foreign target's realizes are its own model's business.
      const seen = new Set<string>();
      const loops = (id: string): boolean => {
        if (id === o.id) return true;
        if (seen.has(id)) return false;
        seen.add(id);
        return (objects.get(id)?.realizes ?? []).some((x) => parseRef(x).modelId === null && loops(x));
      };
      if (parseRef(r).modelId === null && loops(r)) {
        out.push(diag('REALIZES_CYCLE', `${p}/realizes/${k}`, o.id, `${o.id} realizes itself through ${r}; remove one realizes link in the loop.`, `Remove ${r} from the realizes of ${o.id}, or break the loop elsewhere.`));
      }
    });
    if (o.supertype !== undefined && ref(o.supertype, `${p}/supertype`, o.id, objects, 'SUPERTYPE_INVALID')) {
      const seen = new Set([o.id]);
      let s = objects.get(o.supertype);
      while (s?.supertype !== undefined && !seen.has(s.id)) {
        seen.add(s.id);
        s = objects.get(s.supertype);
      }
      if (s?.id === o.id) out.push(diag('SUPERTYPE_INVALID', `${p}/supertype`, o.id, `${o.id} is its own supertype through ${[...seen].join(' -> ')}.`, `Unset supertype on one object in the loop (updateObject with unset supertype).`));
    }
    o.tags?.forEach((t, k) => {
      if (declared && !declared.has(t)) {
        out.push(diag('TAG_UNDECLARED', `${p}/tags/${k}`, o.id, `Tag ${JSON.stringify(t)} on ${o.id} is not in settings.tags.`, `Add ${JSON.stringify(t)} to settings.tags, or change the tag on ${o.id} (updateObject).`));
      }
    });
    const params = o.physicalization?.params;
    params?.partitionBy?.forEach((a, k) => ref(a, `${p}/physicalization/params/partitionBy/${k}`, o.id, own, 'REF_DANGLING'));
    params?.clusterBy?.forEach((a, k) => ref(a, `${p}/physicalization/params/clusterBy/${k}`, o.id, own, 'REF_DANGLING'));
    params?.columns?.forEach((c, k) => ref(c.attr, `${p}/physicalization/params/columns/${k}/attr`, o.id, own, 'REF_DANGLING'));
    o.rules?.forEach((r, k) => boolExpr(r.expr, `${p}/rules/${k}/expr`, o.id));
    o.attributes.forEach((a, j) => {
      const ap = `${p}/attributes/${j}`;
      if (a.vvlRef !== undefined) ref(a.vvlRef, `${ap}/vvlRef`, a.id, vvls, 'VVL_UNKNOWN', [{ title: `Unassign the code list from ${a.id}`, ops: [{ op: 'assignVvl', attributeId: a.id, vvlRef: null }] }]);
      a.distribution?.correlations?.forEach((c, k) => ref(c.attr, `${ap}/distribution/correlations/${k}/attr`, a.id, attrs, 'REF_DANGLING'));
      if (a.applicableWhen) boolExpr(a.applicableWhen, `${ap}/applicableWhen`, a.id);
      if (a.derivation) {
        valueExpr(a.derivation, `${ap}/derivation`, a.id);
        derivation(a, a.derivation, `${ap}/derivation`);
      }
      if (a.fkOf) fkOf(a.fkOf, o, ap, a.id);
    });
  });

  doc.relationships.forEach((r, i) => {
    const drop = [{ title: `Remove ${r.id}`, ops: [{ op: 'removeRelationship', id: r.id }] }];
    ref(r.from, `/relationships/${i}/from`, r.id, objects, 'REL_ENDPOINT_MISSING', drop);
    ref(r.to, `/relationships/${i}/to`, r.id, objects, 'REL_ENDPOINT_MISSING', drop);
    r.physicalization?.params?.fkColumns?.forEach((f, k) => {
      if (f.attr !== undefined) ref(f.attr, `/relationships/${i}/physicalization/params/fkColumns/${k}/attr`, r.id, attrs, 'REF_DANGLING');
    });
  });

  doc.diagrams.forEach((d, i) => {
    d.nodes.forEach((n, j) => {
      // A table node (D65) whose table re-physicalization removed is ignored, not dangling: layout only.
      if (n.ref.startsWith('tbl_')) return;
      ref(n.ref, `/diagrams/${i}/nodes/${j}/ref`, d.id, objects, 'REF_DANGLING', [
        { title: `Remove the dangling node ${n.ref} from ${d.id}`, ops: [{ op: 'setLayout', diagramId: d.id, nodes: d.nodes.filter((_, k) => k !== j) }] },
      ]);
    });
  });

  return out;
}

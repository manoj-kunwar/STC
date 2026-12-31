import { schemas, type BoolExpr, type ModelDoc, type ValueExpr } from '@stc/schema';
import { describe, expect, it } from 'vitest';
import { expectGolden } from '../../../tools/golden.js';
import { evaluateExpr, evaluateValueExpr, load, modelKind, serialize, validateText, type Scalar } from '../src/index.js';

const row: Record<string, Scalar | null> = {
  att_principal: 100,
  att_provision: 25,
  att_limit: 250,
  att_status: 'CLOSED',
  att_notional: null,
  att_zero: 0,
  att_active: true,
};
const lookup = (attr: string): Scalar | null | undefined => row[attr];

describe('evaluateValueExpr', () => {
  // [label, value expression, expected]; null = SQL NULL
  const cases: [string, ValueExpr, Scalar | null][] = [
    ['attribute leaf', { attr: 'att_principal' }, 100],
    ['literal leaf', { value: 7 }, 7],
    ['missing attribute is NULL', { attr: 'att_unknown' }, null],
    ['add', { op: 'add', left: { attr: 'att_principal' }, right: { attr: 'att_provision' } }, 125],
    ['sub: net exposure', { op: 'sub', left: { attr: 'att_principal' }, right: { attr: 'att_provision' } }, 75],
    ['mul', { op: 'mul', left: { attr: 'att_principal' }, right: { value: 1.5 } }, 150],
    ['div', { op: 'div', left: { attr: 'att_principal' }, right: { value: 4 } }, 25],
    ['division by zero is NULL', { op: 'div', left: { attr: 'att_principal' }, right: { attr: 'att_zero' } }, null],
    ['NULL propagates through arithmetic', { op: 'sub', left: { attr: 'att_principal' }, right: { attr: 'att_notional' } }, null],
    ['arithmetic coerces nothing', { op: 'add', left: { attr: 'att_status' }, right: { value: 1 } }, null],
    ['nested arithmetic', { op: 'div', left: { op: 'sub', left: { attr: 'att_principal' }, right: { attr: 'att_provision' } }, right: { attr: 'att_provision' } }, 3],
    ['coalesce takes the first non-NULL', { op: 'coalesce', args: [{ attr: 'att_notional' }, { attr: 'att_provision' }, { value: 0 }] }, 25],
    ['coalesce uses a later argument', { op: 'coalesce', args: [{ attr: 'att_notional' }, { value: 0 }] }, 0],
    ['coalesce of all NULL is NULL', { op: 'coalesce', args: [{ attr: 'att_notional' }] }, null],
    ['net exposure with coalesce', { op: 'sub', left: { attr: 'att_principal' }, right: { op: 'coalesce', args: [{ attr: 'att_notional' }, { value: 0 }] } }, 100],
    [
      'case takes the first TRUE branch',
      { op: 'case', whens: [{ when: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 1000 } }, then: { value: 'high' } }, { when: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 50 } }, then: { value: 'medium' } }], else: { value: 'low' } },
      'medium',
    ],
    ['case else', { op: 'case', whens: [{ when: { op: 'eq', left: { attr: 'att_status' }, right: { value: 'OPEN' } }, then: { value: 1 } }], else: { value: 0 } }, 0],
    ['case without else and no match is NULL', { op: 'case', whens: [{ when: { op: 'eq', left: { attr: 'att_status' }, right: { value: 'OPEN' } }, then: { value: 1 } }] }, null],
    ['case UNKNOWN condition does not match', { op: 'case', whens: [{ when: { op: 'gt', left: { attr: 'att_notional' }, right: { value: 0 } }, then: { value: 1 } }], else: { value: 0 } }, 0],
    ['case condition is Kleene logic', { op: 'case', whens: [{ when: { op: 'or', args: [{ op: 'gt', left: { attr: 'att_notional' }, right: { value: 0 } }, { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } }] }, then: { value: 1 } }], else: { value: 0 } }, 1],
    ['a BoolExpr inside a value expression returns a boolean', { op: 'gt', left: { attr: 'att_principal' }, right: { value: 50 } }, true],
    ['a BoolExpr inside a value expression keeps UNKNOWN', { op: 'gt', left: { attr: 'att_notional' }, right: { value: 0 } }, null],
  ];

  it.each(cases)('%s', (_label, e, expected) => {
    expect(evaluateValueExpr(e, lookup)).toBe(expected);
  });

  it('covers every ValueExpr op in the schema', () => {
    const defs = schemas.model.$defs as { valueExpr: { oneOf: { properties?: { op?: { enum?: string[]; const?: string } } }[] } };
    const ops = defs.valueExpr.oneOf.flatMap((v) => v.properties?.op?.enum ?? (v.properties?.op?.const ? [v.properties.op.const] : [])).sort();
    const covered = new Set<string>(['attr', 'value']);
    for (const [, e] of cases) collect(e, covered);
    expect([...covered].sort()).toEqual([...new Set([...ops, 'attr', 'value'])].sort());
  });

  function collect(e: ValueExpr, seen: Set<string>): void {
    if ('attr' in e) {
      seen.add('attr');
      return;
    }
    if ('value' in e) {
      seen.add('value');
      return;
    }
    if (e.op === 'add' || e.op === 'sub' || e.op === 'mul' || e.op === 'div') {
      seen.add(e.op);
      collect(e.left, seen);
      collect(e.right, seen);
    } else if (e.op === 'coalesce') {
      seen.add(e.op);
      e.args.forEach((x) => collect(x, seen));
    } else if (e.op === 'case') {
      seen.add(e.op);
      e.whens.forEach((w) => collect(w.then, seen));
      if (e.else !== undefined) collect(e.else, seen);
    }
  }
});

const principal = { id: 'att_principal', name: 'Principal', logicalType: 'decimal', precision: 18, scale: 2, nullable: false, keyRole: 'primary' } as const;
const provision = { id: 'att_provision', name: 'Provision', logicalType: 'decimal', precision: 18, scale: 2, nullable: true } as const;
const label = { id: 'att_label', name: 'Label', logicalType: 'string' } as const;

function model(attributes: unknown[]): ModelDoc {
  return {
    $schema: 'https://schemas.stc.invalid/model.schema.v1.json',
    formatVersion: '1.14',
    model: { id: 'fixture', name: 'Fixture' },
    settings: {},
    imports: [],
    vvls: [],
    objects: [{ id: 'obj_loan', name: 'Loan', layers: ['logical'], attributes }],
    relationships: [],
    physical: [],
    diagrams: [],
  } as unknown as ModelDoc;
}

const withDerivation = (derivation: unknown, logicalType = 'decimal'): ModelDoc =>
  model([principal, provision, { id: 'att_net', name: 'Net', logicalType, ...(logicalType === 'decimal' ? { precision: 18, scale: 2 } : {}), derivation }]);

const codesOf = (doc: unknown): string[] => validateText('model', JSON.stringify(doc), { gate: 'apply' }).map((d) => d.code);

describe('derivation schema and validation', () => {
  const validDerivations: [string, unknown][] = [
    ['attribute operand', { attr: 'att_principal' }],
    ['literal operand', { value: 1 }],
    ['add', { op: 'add', left: { attr: 'att_principal' }, right: { attr: 'att_provision' } }],
    ['sub', { op: 'sub', left: { attr: 'att_principal' }, right: { attr: 'att_provision' } }],
    ['mul', { op: 'mul', left: { attr: 'att_principal' }, right: { value: 2 } }],
    ['div', { op: 'div', left: { attr: 'att_principal' }, right: { value: 2 } }],
    ['coalesce', { op: 'coalesce', args: [{ attr: 'att_provision' }, { value: 0 }] }],
    ['case', { op: 'case', whens: [{ when: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } }, then: { attr: 'att_provision' } }], else: { value: 0 } }],
    ['a boolean predicate stays valid (backward compatible)', { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } }],
  ];

  it.each(validDerivations)('accepts %s', (_label, d) => {
    expect(codesOf(withDerivation(d, _label.startsWith('a boolean') ? 'boolean' : 'decimal'))).toEqual([]);
  });

  it('accepts the net exposure expression from #131', () => {
    const d = { op: 'sub', left: { attr: 'att_principal' }, right: { op: 'coalesce', args: [{ attr: 'att_provision' }, { value: 0 }] } };
    expect(codesOf(withDerivation(d))).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['unknown operator', { op: 'pow', left: { attr: 'att_principal' }, right: { value: 2 } }],
    ['arithmetic missing right', { op: 'add', left: { attr: 'att_principal' } }],
    ['empty coalesce', { op: 'coalesce', args: [] }],
    ['empty case', { op: 'case', whens: [] }],
    ['case condition is a value', { op: 'case', whens: [{ when: { value: true }, then: { value: 1 } }] }],
    ['SQL string', 'principal - provision'],
  ])('rejects %s at the derivation', (_label, d) => {
    const got = validateText('model', JSON.stringify(withDerivation(d)), { gate: 'apply' });
    expect(got.some((x) => x.code === 'SCHEMA_INVALID' && x.path.startsWith('/objects/0/attributes/2/derivation'))).toBe(true);
  });

  it('checks attribute references inside value expressions', () => {
    const d = { op: 'sub', left: { attr: 'att_principal' }, right: { attr: 'att_gone' } };
    const got = validateText('model', JSON.stringify(withDerivation(d)), { gate: 'apply' }).filter((x) => x.code === 'REF_DANGLING');
    expect(got.map(({ code, path }) => ({ code, path }))).toEqual([{ code: 'REF_DANGLING', path: '/objects/0/attributes/2/derivation/right/attr' }]);
  });

  it('checks attribute references inside case conditions', () => {
    const d = { op: 'case', whens: [{ when: { op: 'eq', left: { attr: 'att_gone' }, right: { value: 1 } }, then: { attr: 'att_principal' } }] };
    const got = validateText('model', JSON.stringify(withDerivation(d)), { gate: 'apply' }).filter((x) => x.code === 'REF_DANGLING');
    expect(got.map(({ path }) => path)).toEqual(['/objects/0/attributes/2/derivation/whens/0/when/left/attr']);
  });

  it('rejects arithmetic on a non-numeric operand', () => {
    const doc = model([principal, label, { id: 'att_bad', name: 'Bad', logicalType: 'decimal', precision: 18, scale: 2, derivation: { op: 'add', left: { attr: 'att_label' }, right: { value: 1 } } }]);
    const got = validateText('model', JSON.stringify(doc), { gate: 'apply' }).filter((x) => x.code === 'DERIVATION_TYPE_INVALID');
    expect(got.map(({ code, path, objectId }) => ({ code, path, objectId }))).toEqual([{ code: 'DERIVATION_TYPE_INVALID', path: '/objects/0/attributes/2/derivation/left', objectId: 'att_bad' }]);
  });

  it('rejects coalesce and case branches of different types', () => {
    const coalesce = model([principal, label, provision, { id: 'att_bad', name: 'Bad', logicalType: 'string', derivation: { op: 'coalesce', args: [{ attr: 'att_label' }, { attr: 'att_principal' }] } }]);
    expect(validateText('model', JSON.stringify(coalesce), { gate: 'apply' }).filter((x) => x.code === 'DERIVATION_TYPE_INVALID').map((x) => x.path)).toEqual(['/objects/0/attributes/3/derivation/args/1']);
    const kase = model([principal, label, provision, { id: 'att_bad', name: 'Bad', logicalType: 'string', derivation: { op: 'case', whens: [{ when: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } }, then: { attr: 'att_label' } }], else: { attr: 'att_principal' } } }]);
    expect(validateText('model', JSON.stringify(kase), { gate: 'apply' }).filter((x) => x.code === 'DERIVATION_TYPE_INVALID').map((x) => x.path)).toEqual(['/objects/0/attributes/3/derivation/else']);
  });

  it('rejects a result type the derived attribute cannot hold', () => {
    expect(codesOf(withDerivation({ op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } }))).toEqual(['DERIVATION_TYPE_INVALID']);
    expect(codesOf(withDerivation({ value: 'text' }))).toEqual(['DERIVATION_TYPE_INVALID']);
  });

  it('round-trips canonical serialization of every ValueExpr form', () => {
    const attrs = [
      principal,
      provision,
      label,
      {
        id: 'att_net_exposure',
        name: 'Net exposure',
        logicalType: 'decimal',
        precision: 18,
        scale: 2,
        derivation: { op: 'sub', left: { attr: 'att_principal' }, right: { op: 'coalesce', args: [{ attr: 'att_provision' }, { value: 0 }] } },
      },
      {
        id: 'att_band',
        name: 'Band',
        logicalType: 'string',
        derivation: {
          op: 'case',
          whens: [
            { when: { op: 'ge', left: { attr: 'att_principal' }, right: { value: 1000 } }, then: { value: 'large' } },
            { when: { op: 'ge', left: { attr: 'att_principal' }, right: { value: 100 } }, then: { value: 'medium' } },
          ],
          else: { value: 'small' },
        },
      },
      {
        id: 'att_matured',
        name: 'Matured',
        logicalType: 'boolean',
        derivation: { op: 'gt', left: { attr: 'att_principal' }, right: { value: 0 } },
      },
    ];
    const doc = model(attrs);
    const text = serialize(doc, modelKind);
    const back = load(text, modelKind);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(serialize(back.doc, modelKind)).toBe(text);
    expectGolden(import.meta.url, 'derivation.model.json', text);
  });

  it('evaluateExpr still evaluates a BoolExpr on its own', () => {
    const e: BoolExpr = { op: 'and', args: [{ op: 'eq', left: { attr: 'att_status' }, right: { value: 'CLOSED' } }, { op: 'isNull', arg: { attr: 'att_notional' } }] };
    expect(evaluateExpr(e, lookup)).toBe(true);
  });
});

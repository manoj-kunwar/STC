import type { BoolExpr, Operand, ValueExpr } from '@stc/schema';

export type Scalar = string | number | boolean;

/** Value of an attribute ref (as written in the Expr, local or `<modelId>:att_…`) in the current row; null/undefined = NULL. */
export type AttrLookup = (attr: string) => Scalar | null | undefined;

function operandValue(o: Operand, value: AttrLookup): Scalar | null {
  return 'attr' in o ? (value(o.attr) ?? null) : o.value;
}

/**
 * Evaluates a `BoolExpr` (D51) with SQL three-valued logic, so it agrees with the DuckDB SQL DQ compiles to:
 * `null` is UNKNOWN. A NULL operand makes a comparison or `in` UNKNOWN; `and`/`or`/`not` follow Kleene logic.
 * Values of different JSON types are never equal and have no order; strings order by code unit.
 */
export function evaluateExpr(e: BoolExpr, value: AttrLookup): boolean | null {
  switch (e.op) {
    case 'and':
    case 'or': {
      const results = e.args.map((x) => evaluateExpr(x, value));
      const decisive = e.op === 'or';
      if (results.includes(decisive)) return decisive;
      return results.includes(null) ? null : !decisive;
    }
    case 'not': {
      const r = evaluateExpr(e.arg, value);
      return r === null ? null : !r;
    }
    case 'isNull':
      return operandValue(e.arg, value) === null;
    case 'in': {
      const l = operandValue(e.left, value);
      return l === null ? null : e.values.includes(l as string | number);
    }
    default: {
      const l = operandValue(e.left, value);
      const r = operandValue(e.right, value);
      if (l === null || r === null) return null;
      if (e.op === 'eq') return l === r;
      if (e.op === 'ne') return l !== r;
      if (typeof l !== typeof r) return null;
      if (e.op === 'lt') return l < r;
      if (e.op === 'le') return l <= r;
      if (e.op === 'gt') return l > r;
      return l >= r;
    }
  }
}

/**
 * Evaluates a `ValueExpr` for an attribute derivation, with SQL semantics so it agrees with the generated SQL:
 * NULL propagates through arithmetic (`null + 1` is NULL); arithmetic coerces nothing, so non-numeric operands yield NULL;
 * division by zero yields NULL, as in DuckDB; `coalesce` returns its first non-NULL argument (else NULL); `case` takes the
 * first branch whose condition is TRUE (UNKNOWN does not take a branch), else its `else`, else NULL. A `BoolExpr` nested
 * in a value expression evaluates to a boolean or NULL.
 */
export function evaluateValueExpr(e: ValueExpr, value: AttrLookup): Scalar | null {
  if ('attr' in e || 'value' in e) return operandValue(e, value);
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
      return evaluateExpr(e, value);
    case 'add':
    case 'sub':
    case 'mul':
    case 'div': {
      const l = evaluateValueExpr(e.left, value);
      const r = evaluateValueExpr(e.right, value);
      if (l === null || r === null || typeof l !== 'number' || typeof r !== 'number') return null;
      if (e.op === 'add') return l + r;
      if (e.op === 'sub') return l - r;
      if (e.op === 'mul') return l * r;
      return r === 0 ? null : l / r;
    }
    case 'coalesce': {
      for (const arg of e.args) {
        const v = evaluateValueExpr(arg, value);
        if (v !== null) return v;
      }
      return null;
    }
    case 'case': {
      for (const w of e.whens) {
        if (evaluateExpr(w.when, value) === true) return evaluateValueExpr(w.then, value);
      }
      return e.else === undefined ? null : evaluateValueExpr(e.else, value);
    }
  }
}

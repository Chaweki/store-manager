// The calculated-price guard triggers' row locks under the staged runtime.
//
// Why. Under the staged runtime (djs_v205_runtime), the Manager's calculated-price draft and approval answered 500
// before they wrote anything. Their services' own row locks now go through 040's reviewed pricing hold
// (src/cms/pricing-row-hold.ts), but the tables' BEFORE INSERT guard triggers, SECURITY INVOKER, take the same locks
// again as the caller, and a row lock needs UPDATE, which the runtime holds on neither table:
//   - djs_calculated_draft_guard (20261105_200903): store_currency FOR SHARE;
//   - djs_calc_approval_guard (20261106_162615): jewelry_products FOR SHARE, then store_currency FOR SHARE;
//   - djs_calc_approval_selling_calculated (20261106_193035): jewelry_products FOR SHARE.
// The overlap-review and acknowledgement guards lock only gold quotes and drafts, which the runtime may lock.
//
// What changes, in those three functions only, and nothing else of them: where 040's djs_runtime_pricing_hold is
// installed and the current role may execute it (the staged runtime; the database superuser), each of those locks is
// taken through it (the product row FOR KEY SHARE for the draft, FOR SHARE for the approval; the store-currency row FOR
// SHARE), and the same reads follow without a lock clause; anywhere else the original statements run, unchanged. The
// lock modes, their order (product, then store currency, then the quote and the draft) and every check are unchanged.
// The functions stay SECURITY INVOKER: no new definer, no new privilege. `up` rewrites each stored definition by exact
// replacement of the statements below and refuses unless each one occurs exactly once; `down` restores them the same
// way, in reverse order. Carriage returns in a stored definition (a schema migrated from a CRLF checkout) are dropped
// before matching. Not in Payload's schema: no drizzle snapshot (.json) is written.
//
// Complete-definition check: before it changes anything, each step requires every one of the three functions to be
// exactly its APPROVED definition for that step (`up`: the definitions the calculated-price migrations created;
// `down`: the ones `up` writes), and after its rewrites, exactly the approved result. A definition is
// its stored body (the sha256 of pg_proc.prosrc, carriage returns dropped) and all of its stored attributes: PL/pgSQL,
// a plain function of no argument returning trigger, VOLATILE, PARALLEL UNSAFE, not STRICT, not LEAKPROOF, SECURITY
// INVOKER, no SET clause, the default cost and rows, owned by the owner of public.jewelry_products. Any other definition,
// a drift of one character included, refuses the whole migration step (the transaction rolls back, nothing changes) and
// names the function and the fingerprint it found.
import { MigrateUpArgs, MigrateDownArgs, sql } from '../server/db/migrations'

const HOLD_CALLABLE = "coalesce(pg_catalog.has_function_privilege(pg_catalog.to_regprocedure('public.djs_runtime_pricing_hold(integer,boolean,boolean)')::pg_catalog.oid, 'EXECUTE'), false)"

type Rewrite = { readonly fn: string; readonly before: string; readonly after: string }

/** In application order. Each `before` is one exact statement (or comment line) of the definition the migration found. */
export const REWRITES: readonly Rewrite[] = [
  {
    fn: 'public.djs_calculated_draft_guard()',
    before: 'SELECT currency::text INTO store FROM public.store_currency WHERE id = 1 FOR SHARE;',
    after: `IF ${HOLD_CALLABLE} THEN
        -- V2-00 acceptance: 040's reviewed pricing hold takes the row locks the staged runtime cannot take itself.
        IF NEW.product_id IS NOT NULL THEN
          PERFORM public.djs_runtime_pricing_hold(NEW.product_id, false, true);
        END IF;
        SELECT currency::text INTO store FROM public.store_currency WHERE id = 1;
      ELSE
        SELECT currency::text INTO store FROM public.store_currency WHERE id = 1 FOR SHARE;
      END IF;`,
  },
  {
    fn: 'public.djs_calc_approval_guard()',
    before: '-- 1. The product row, FOR SHARE: a concurrent publish, hide or price edit waits for this transaction.',
    after: `-- 1. The product row, FOR SHARE: a concurrent publish, hide or price edit waits for this transaction.
      --    V2-00 acceptance: where 040's reviewed pricing hold is callable, it locks the product row and the store-currency
      --    row FOR SHARE here (the staged runtime cannot lock them itself), and the two reads below take no lock.
      IF ${HOLD_CALLABLE} THEN
        IF NEW.product_id IS NOT NULL THEN
          PERFORM public.djs_runtime_pricing_hold(NEW.product_id, true, true);
        END IF;
      ELSE
        PERFORM 1 FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
      END IF;`,
  },
  {
    fn: 'public.djs_calc_approval_guard()',
    before: 'INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;',
    after: 'INTO product FROM public.jewelry_products WHERE id = NEW.product_id;',
  },
  {
    fn: 'public.djs_calc_approval_guard()',
    before: 'SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;',
    after: `IF ${HOLD_CALLABLE} THEN
        SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1;
      ELSE
        SELECT currency::text AS currency INTO setting FROM public.store_currency WHERE id = 1 FOR SHARE;
      END IF;`,
  },
  {
    fn: 'public.djs_calc_approval_selling_calculated()',
    before: 'SELECT calculated_price_minor INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;',
    after: `IF ${HOLD_CALLABLE} THEN
      -- V2-00 acceptance: 040's reviewed pricing hold takes the row lock the staged runtime cannot take itself.
      IF NEW.product_id IS NOT NULL THEN
        PERFORM public.djs_runtime_pricing_hold(NEW.product_id, true, false);
      END IF;
      SELECT calculated_price_minor INTO product FROM public.jewelry_products WHERE id = NEW.product_id;
    ELSE
      SELECT calculated_price_minor INTO product FROM public.jewelry_products WHERE id = NEW.product_id FOR SHARE;
    END IF;`,
  },
]

/**
 * The approved bodies of the three guards: the sha256 of pg_proc.prosrc (carriage returns dropped), `original` as the
 * calculated-price migrations create it (20261105_200903, 20261106_162615, 20261106_193035), `rewritten` as `up`
 * leaves it. Both are recomputed from those migration files and REWRITES by
 * src/cms/pricing-guard-locks-migration.test.ts (not in this directory: Payload's migrate imports every file here).
 */
export const APPROVED: Readonly<Record<string, { readonly original: string; readonly rewritten: string }>> = {
  'public.djs_calculated_draft_guard()': {
    original: '9f1fdd632388caa3db0acbaadfd641807a464ccb5405d8ef82169e0d93e165a8',
    rewritten: 'b18761a77c5ed5cf64528649b45ba3c37903c4ea4e803e6fffc9aa6c6153e64c',
  },
  'public.djs_calc_approval_guard()': {
    original: 'e68bee4ecf3ca222a7798a23ffa4c1a640296c69100e01e9f86520acaa18a8dd',
    rewritten: 'b1d036b5db26f720a14db1bc39d23ff9f32316378f8329597270ac12c8c001c8',
  },
  'public.djs_calc_approval_selling_calculated()': {
    original: '7fce434f0d333bfc9edfd2ee2442358f10dbc28d520b9fc965974c26c31db64b',
    rewritten: 'f885b03c6186818936ff9e40cf3ecce89fafa88310bc5aacf3faec021c1fa7d5',
  },
}

/** A dollar-quoted literal whose tag occurs nowhere in the text. */
function literal(text: string, tag: string): string {
  if (text.includes(`$${tag}$`)) throw new Error('V2-00 pricing guard locks: a rewrite contains its own quote tag')
  return `$${tag}$${text}$${tag}$`
}

const SHA256_HEX = /^[0-9a-f]{64}$/

/**
 * The complete-definition check of the three guards against `expected` (function → body sha256), in PL/pgSQL: the
 * body and every stored attribute. `when` names the moment in the error ('before' or 'after' the rewrites).
 */
function definitionCheck(expected: Readonly<Record<string, string>>, when: 'before' | 'after', tag: string): string {
  const entries = Object.entries(expected)
  if (entries.length !== Object.keys(APPROVED).length || entries.some(([fn, body]) => !(fn in APPROVED) || !SHA256_HEX.test(body))) {
    throw new Error('V2-00 pricing guard locks: the definition check needs one approved body per guard')
  }
  const rows = entries.map(([fn, body], index) => `(${literal(fn, `${tag}f${index}`)}, '${body}')`).join(', ')
  return `FOR guard IN SELECT * FROM (VALUES ${rows}) AS g(fn, body) LOOP
    SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.replace(p.prosrc, pg_catalog.chr(13), ''), 'UTF8')), 'hex') AS body,
           (l.lanname = 'plpgsql' AND p.prokind = 'f' AND p.provolatile = 'v' AND p.proparallel = 'u' AND NOT p.proisstrict
            AND NOT p.prosecdef AND NOT p.proleakproof AND p.procost = 100 AND p.prorows = 0 AND p.proconfig IS NULL
            AND p.pronargs = 0 AND p.prorettype = 'pg_catalog.trigger'::pg_catalog.regtype
            AND p.proowner = (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = 'public.jewelry_products'::pg_catalog.regclass)) AS attributes
      INTO actual
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
     WHERE p.oid = pg_catalog.to_regprocedure(guard.fn);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'V2-00 pricing guard locks: % is not the approved definition ${when} this step (the function is missing); nothing was changed', guard.fn;
    END IF;
    IF actual.body IS DISTINCT FROM guard.body OR actual.attributes IS NOT TRUE THEN
      RAISE EXCEPTION 'V2-00 pricing guard locks: % is not the approved definition ${when} this step (body sha256 %, attributes %); nothing was changed',
        guard.fn, coalesce(actual.body, 'none'), coalesce(actual.attributes::text, 'unreadable');
    END IF;
  END LOOP;`
}

/**
 * One DO block: every guard must be exactly its approved definition `before` (else nothing is changed); then each step
 * re-reads the definition, requires its `from` text exactly once and recreates the function; then every guard must be
 * exactly its approved definition `after`. Any refusal aborts the block, so the migration's transaction rolls back.
 */
export function rewriteSql(steps: readonly { readonly fn: string; readonly from: string; readonly to: string }[], before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): string {
  const rows = steps.map((step, index) => `(${index + 1}, ${literal(step.fn, `f${index}`)}, ${literal(step.from, `b${index}`)}, ${literal(step.to, `a${index}`)})`).join(',\n    ')
  return `DO $migration$
DECLARE
  guard record;
  actual record;
  step record;
  def text;
  copies integer;
BEGIN
  ${definitionCheck(before, 'before', 'x')}
  FOR step IN SELECT * FROM (VALUES
    ${rows}
  ) AS s(n, fn, old_text, new_text) ORDER BY n LOOP
    def := pg_catalog.replace(pg_catalog.pg_get_functiondef(step.fn::pg_catalog.regprocedure), pg_catalog.chr(13), '');
    copies := (pg_catalog.length(def) - pg_catalog.length(pg_catalog.replace(def, step.old_text, ''))) / pg_catalog.length(step.old_text);
    IF copies <> 1 THEN
      RAISE EXCEPTION 'V2-00 pricing guard locks: % holds % copies of a statement this migration rewrites, not exactly one', step.fn, copies;
    END IF;
    EXECUTE pg_catalog.replace(def, step.old_text, step.new_text);
  END LOOP;
  ${definitionCheck(after, 'after', 'y')}
END
$migration$;`
}

const bodies = (state: 'original' | 'rewritten') => Object.fromEntries(Object.entries(APPROVED).map(([fn, approved]) => [fn, approved[state]]))

export const UP_SQL = rewriteSql(REWRITES.map((rewrite) => ({ fn: rewrite.fn, from: rewrite.before, to: rewrite.after })), bodies('original'), bodies('rewritten'))
export const DOWN_SQL = rewriteSql([...REWRITES].reverse().map((rewrite) => ({ fn: rewrite.fn, from: rewrite.after, to: rewrite.before })), bodies('rewritten'), bodies('original'))

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql.raw(UP_SQL))
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql.raw(DOWN_SQL))
}

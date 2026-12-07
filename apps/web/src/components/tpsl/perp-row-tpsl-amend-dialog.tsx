import type {
  ExchangeId,
  PerpPanelPosition,
  PositionTpslLeg,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { useState } from 'react';
import { DisabledHint } from '@/components/hint';
import {
  MODAL_FOOT,
  MODAL_HEAD,
  MODAL_SCROLL,
  ModalSheet,
} from '@/components/modal-sheet';
import { PositionTpslSummary } from '@/components/tpsl/perp-position-tpsl-dialog';
import {
  PositionTpslRuleCard,
  type RuleCarrier,
  type RuleLocks,
} from '@/components/tpsl/position-tpsl-rule-card';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { useActivityTriggerOrders } from '@/lib/activity';
import {
  breakevenFloorHint,
  breakevenFloorOf,
  userPriceUnderFloor,
} from '@/lib/breakeven-floor-hint';
import { parsePerpSymbol } from '@/lib/perp-format';
import {
  draftOf,
  exchangeLegPatch,
  hardStopPatch,
  type LegGrid,
  legChanged,
  nativeLimitMissing,
  type PerpLegAmendTarget,
  planLegPatch,
  platformLegPatch,
  positionCtxOf,
} from '@/lib/perp-leg-drafts';
import {
  amendGroupOutcomeLine,
  isAmendOutcomeUnknown,
  PerpRequestError,
  perpRejectText,
  useAmendPerpPlanOrderGroup,
  useAmendPerpPositionTpsl,
  usePerpPriceGrid,
  useSetPerpProtection,
} from '@/lib/perp-orders';
import {
  nativeRowLeg,
  rowAmendViaProtectionSet,
  rowProtectionRequest,
} from '@/lib/perp-protection-set';
import {
  callbackValid,
  execAmendable as execIsAmendable,
  hardStopCrossed,
  limitAbsBound,
  limitBound,
  limitOffsetValid,
  type PositionCtx,
  type PositionRuleDraft,
  patchRuleDraft,
  type RuleSource,
  triggerSideError,
} from '@/lib/position-tpsl-rules';
import { fmtPrice } from '@/lib/price-format';
import { useAmendConditional } from '@/lib/tpsl-orders';
import { LIMIT_EXEC_TTL_NOTE } from '@/lib/tpsl-templates';
import { BreakevenFloorNote } from './breakeven-floor-note';

export type { PerpLegAmendTarget } from '@/lib/perp-leg-drafts';

const SOURCES: RuleSource[] = ['last', 'mark', 'index'];

function legState(
  seedTarget: PerpLegAmendTarget,
  rule: PositionRuleDraft,
  env: {
    ctx: PositionCtx;
    seedCtx: PositionCtx;
    mark: number;
    tick: string | undefined;
    grid: Omit<LegGrid, 'ctx' | 'seedCtx'> & {
      priceDp: number;
      qtyDp: number;
    };
  },
) {
  const { ctx, seedCtx, mark } = env;
  const seedItem =
    seedTarget.carrier === 'platform' ? seedTarget.item : undefined;
  const activationPrice = seedItem?.trailing?.activationPrice;
  const hardStopAmendable =
    seedItem?.trailing !== undefined && seedItem.groupId === undefined;
  const execAmendable =
    seedTarget.carrier === 'platform' && execIsAmendable(seedItem?.execution);
  const locks: RuleLocks =
    seedTarget.carrier === 'exchange'
      ? { kind: true, qty: true, remove: true }
      : seedTarget.carrier === 'plan'
        ? { kind: true, remove: true }
        : rule.kind === 'trailing'
          ? {
              kind: true,
              qty: true,
              trigger: true,
              remove: true,
              ...(execAmendable ? {} : { exec: true, limit: true }),
            }
          : {
              kind: true,
              qty: true,
              remove: true,
              ...(execAmendable ? {} : { exec: true, limit: true }),
            };
  const grid: LegGrid = {
    ...env.grid,
    ...(hardStopAmendable ? { ctx, seedCtx } : {}),
  };
  const changed = legChanged(seedTarget, rule, grid);
  const refPrice =
    seedTarget.carrier === 'plan' ? undefined : mark > 0 ? mark : undefined;
  const sideErr =
    rule.kind === 'fixed' ? triggerSideError(ctx, rule, refPrice) : undefined;
  const limitBad =
    locks.limit || rule.exec !== 'limit'
      ? false
      : execAmendable
        ? !limitOffsetValid(
            rule,
            limitAbsBound(rule, ctx.long, activationPrice),
          )
        : (limitBound(ctx, rule)?.bad ?? false);
  const limitMissing =
    !locks.limit && !execAmendable && nativeLimitMissing(rule, grid);
  const cbBad = rule.kind === 'trailing' && !callbackValid(rule);
  const hardStopEdit =
    hardStopAmendable && seedItem
      ? hardStopPatch(seedItem, rule, {
          snapPx: env.grid.snapPx,
          priceDp: env.grid.priceDp,
          ctx,
          seedCtx,
        })
      : undefined;
  const hardStopBad =
    typeof hardStopEdit?.hardStopPrice === 'string' &&
    rule.src === 'mark' &&
    hardStopCrossed(ctx, rule, refPrice);
  const noRevision =
    seedTarget.carrier === 'platform' && seedItem?.revision === undefined;
  const noteText =
    seedTarget.carrier === 'exchange'
      ? null
      : seedTarget.carrier === 'plan'
        ? t('tpsl-amends-same-plan-order-order-id')
        : rule.kind === 'trailing'
          ? hardStopAmendable
            ? seedItem?.trailingExtreme
              ? t('tpsl-activated-activation-price-fixed-can-still')
              : t('tpsl-trailing-legs-can-change-pullback-hard')
            : seedItem?.trailingExtreme
              ? t('tpsl-activated-activation-price-locked-only-callback')
              : t('tpsl-trailing-legs-can-only-change-callback')
          : t('tpsl-ladder-step-ratios-cannot-changed-here');
  const floor =
    seedItem && rule.kind === 'fixed' ? breakevenFloorOf(seedItem) : undefined;
  const fmtFloor = (v: string) => fmtPrice(v, env.tick);
  const floorUser = seedItem ? userPriceUnderFloor(seedItem) : undefined;
  const floorHint = breakevenFloorHint(floor, rule.trigger, fmtFloor);
  const note =
    seedTarget.carrier === 'exchange' ? (
      <div className='text-[10.5px] text-faint leading-relaxed'>
        {tNodes('tpsl-amends-v0-exchange-place-no-cancel', {
          v0: <b>{t('tpsl-protective-order-resting-right-now')}</b>,
        })}
      </div>
    ) : (
      <>
        {floor ? (
          <BreakevenFloorNote
            floor={fmtFloor(floor.price)}
            user={floorUser ? fmtFloor(floorUser) : undefined}
          />
        ) : null}
        {floorHint ? (
          <div className='text-[11px] text-warning leading-relaxed'>
            {floorHint}
          </div>
        ) : null}
        <div className='text-[10.5px] text-faint leading-relaxed'>
          {noteText}
        </div>
      </>
    );
  return {
    seedItem,
    activationPrice,
    hardStopAmendable,
    execAmendable,
    locks,
    grid,
    changed,
    refPrice,
    sideErr,
    limitBad,
    limitMissing,
    cbBad,
    hardStopBad,
    noRevision,
    note,
    limitExecNote:
      seedTarget.carrier === 'platform' && execAmendable
        ? LIMIT_EXEC_TTL_NOTE
        : undefined,
    limitMode: execAmendable
      ? rule.limitAbs
        ? ('offsetAbs' as const)
        : ('offsetPct' as const)
      : ('price' as const),
  };
}

export function PerpRowTpslAmendDialog({
  position: p,
  exchange,
  tick,
  targets,
  onClose,
}: {
  position: PerpPanelPosition;
  exchange: ExchangeId;
  tick: string | undefined;
  targets: PerpLegAmendTarget[];
  onClose: () => void;
}) {
  const symbol = p.ref.symbol;
  const { base, quote } = parsePerpSymbol(symbol);
  const { tickSize, priceDp, qtyDp, tickText, snapPx, snapQty } =
    usePerpPriceGrid(exchange, symbol, tick);
  const ctx = positionCtxOf(p);
  const mark = Number(p.markPrice);
  const [seedCtx] = useState(() => ctx);
  const [seed] = useState(() => targets);
  const carrier: RuleCarrier = seed[0]?.carrier ?? 'exchange';
  const [rules, setRules] = useState<PositionRuleDraft[]>(() =>
    seed.map((tg, i) => ({ ...draftOf(tg, ctx), id: `leg:${i}` })),
  );
  const [failed, setFailed] = useState<string | undefined>();
  const [reasons, setReasons] = useState<string[]>([]);

  const triggers = useActivityTriggerOrders('perp');
  const amendViaSet = useSetPerpProtection();
  const amendExchange = useAmendPerpPositionTpsl();
  const amendPlan = useAmendPerpPlanOrderGroup();
  const amendPlatform = useAmendConditional();
  const [platformPending, setPlatformPending] = useState(false);
  const pending =
    amendViaSet.isPending ||
    amendExchange.isPending ||
    amendPlan.isPending ||
    platformPending;

  const env = {
    ctx,
    seedCtx,
    mark,
    tick,
    grid: { snapPx, snapQty, priceDp, qtyDp },
  };
  const states = seed.map((tg, i) =>
    legState(tg, rules[i] as PositionRuleDraft, env),
  );
  const changedIdx = states.flatMap((s, i) => (s.changed ? [i] : []));
  const changedStates = changedIdx.map((i) => states[i] as (typeof states)[0]);

  const fingerprint = (ts: PerpLegAmendTarget[]) =>
    JSON.stringify(
      ts.map((tg) =>
        tg.carrier === 'exchange'
          ? [
              tg.leg.leg,
              tg.leg.triggerPrice,
              tg.leg.source,
              tg.leg.orderPrice,
              tg.leg.execution,
            ]
          : null,
      ),
    );
  const stale =
    carrier === 'exchange' && fingerprint(targets) !== fingerprint(seed);

  const sideErr = changedStates.find((s) => s.sideErr)?.sideErr;
  const limitMissing = changedStates.some((s) => s.limitMissing);
  const limitBad = changedStates.some((s) => s.limitBad);
  const cbBad = changedStates.some((s) => s.cbBad);
  const hardStopBad = changedStates.some((s) => s.hardStopBad);
  const noRevision = changedStates.some((s) => s.noRevision);
  const blocked =
    Boolean(sideErr) ||
    limitMissing ||
    limitBad ||
    cbBad ||
    hardStopBad ||
    noRevision ||
    stale;
  const disabledReason =
    changedIdx.length === 0
      ? t('perp-nothing-changed')
      : sideErr
        ? t('tpsl-trigger-price-wrong-side')
        : limitMissing
          ? t('perp-fill-in-order-price')
          : limitBad
            ? t('tpsl-order-price-out-allowed-range-most')
            : cbBad
              ? t('tpsl-callback-invalid-must-greater-than-0')
              : hardStopBad
                ? t('tpsl-hard-stop-past-current-price')
                : noRevision || stale
                  ? t('tpsl-close-reopen')
                  : undefined;

  const reportFailed = (n: number) =>
    setFailed(t('tpsl-failed-leg-not-updated-see-message', { failed: n }));

  const submit = () => {
    if (changedIdx.length === 0 || blocked || pending) return;
    setFailed(undefined);
    setReasons([]);
    if (carrier !== 'platform' && rowAmendViaProtectionSet(p, triggers.data)) {
      const legs = changedIdx.flatMap((i) => {
        const tg = seed[i];
        const st = states[i];
        const rule = rules[i];
        if (!tg || tg.carrier === 'platform' || !st || !rule) return [];
        return [
          nativeRowLeg({
            ref: rule.id,
            target: tg,
            rule,
            grid: st.grid,
            positionQty: p.quantity,
          }),
        ];
      });
      amendViaSet.mutate(
        rowProtectionRequest({
          p,
          legs,
          idempotencyKey: `ps-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        }),
        {
          onSuccess: (r) => {
            if (r.ok) {
              onClose();
              return;
            }
            const missed = r.items.filter((it) => !it.ok);
            const unknown = missed.filter((it) => it.ackUnknown).length;
            setFailed(amendGroupOutcomeLine(missed.length - unknown, unknown));
            setReasons(
              missed
                .filter((it) => !it.ackUnknown)
                .map((it) => {
                  const side = rules.find((rl) => rl.id === it.ref)?.side;
                  const label =
                    side === 'tp'
                      ? t('perp-take-profit')
                      : side === 'sl'
                        ? t('perp-stop-loss')
                        : undefined;
                  const why = perpRejectText(it.error, exchange);
                  return label ? `${label} · ${why}` : why;
                }),
            );
          },
          onError: (e) => {
            if (
              e instanceof PerpRequestError &&
              e.code === 'protection_stale'
            ) {
              setFailed(
                t('perp-protective-order-just-changed-elsewhere-close'),
              );
            }
          },
        },
      );
      return;
    }
    if (carrier === 'exchange') {
      const patchOf = (which: PositionTpslLeg['leg']) => {
        const i = changedIdx.find((j) => {
          const tg = seed[j];
          return tg?.carrier === 'exchange' && tg.leg.leg === which;
        });
        const tg = i === undefined ? undefined : seed[i];
        const st = i === undefined ? undefined : states[i];
        const rule = i === undefined ? undefined : rules[i];
        return tg?.carrier === 'exchange' && st && rule
          ? exchangeLegPatch(tg.leg, rule, st.grid)
          : undefined;
      };
      const head = seed[0];
      if (head?.carrier !== 'exchange') return;
      const tp = patchOf('takeProfit');
      const sl = patchOf('stopLoss');
      amendExchange.mutate(
        {
          exchange,
          accountId: p.accountId,
          symbol,
          orderId: head.leg.orderId,
          ...(tp?.triggerPrice
            ? { takeProfitTriggerPrice: tp.triggerPrice }
            : {}),
          ...(tp?.execution ? { takeProfitExecution: tp.execution } : {}),
          ...(tp?.orderPrice ? { takeProfitOrderPrice: tp.orderPrice } : {}),
          ...(tp?.triggerSource
            ? { takeProfitTriggerSource: tp.triggerSource }
            : {}),
          ...(sl?.triggerPrice
            ? { stopLossTriggerPrice: sl.triggerPrice }
            : {}),
          ...(sl?.execution ? { stopLossExecution: sl.execution } : {}),
          ...(sl?.orderPrice ? { stopLossOrderPrice: sl.orderPrice } : {}),
          ...(sl?.triggerSource
            ? { stopLossTriggerSource: sl.triggerSource }
            : {}),
        },
        {
          onSuccess: onClose,
          onError: (e) => {
            if (isAmendOutcomeUnknown(e)) {
              setFailed(t('perp-amend-outcome-unknown-refreshed'));
            }
          },
        },
      );
      return;
    }
    if (carrier === 'plan') {
      const reqs = changedIdx.flatMap((i) => {
        const tg = seed[i];
        const st = states[i];
        const rule = rules[i];
        if (tg?.carrier !== 'plan' || !st || !rule) return [];
        return [
          {
            exchange,
            accountId: p.accountId,
            symbol,
            planOrderId: tg.order.planOrderId,
            ...planLegPatch(tg.order, rule, st.grid),
          },
        ];
      });
      amendPlan.mutate(reqs, {
        onSuccess: ({ failed: stuck, unknown }) => {
          const line = amendGroupOutcomeLine(stuck.length, unknown.length);
          if (line === undefined) onClose();
          else setFailed(line);
        },
      });
      return;
    }
    setPlatformPending(true);
    void (async () => {
      let stuck = 0;
      for (const i of changedIdx) {
        const tg = seed[i];
        const rule = rules[i];
        const st = states[i];
        if (tg?.carrier !== 'platform' || !rule || !st) continue;
        const c = tg.item;
        if (c.revision === undefined) continue;
        try {
          await amendPlatform.mutateAsync({
            conditionalOrderId: c.id,
            patch: {
              expectedRevision: c.revision,
              ...platformLegPatch(c, rule, {
                snapPx,
                priceDp,
                ...(st.hardStopAmendable ? { ctx, seedCtx } : {}),
              }),
            },
          });
        } catch {
          stuck++;
        }
      }
      setPlatformPending(false);
      if (stuck === 0) onClose();
      else reportFailed(stuck);
    })();
  };

  const set = (i: number, patch: Partial<PositionRuleDraft>) =>
    setRules((rs) =>
      rs.map((r, j) => (j === i ? patchRuleDraft(r, patch) : r)),
    );

  return (
    <ModalSheet onClose={onClose} closable={!pending} className='md:w-115'>
      <div className={MODAL_HEAD}>
        <div className='mb-1 font-bold text-base'>{t('tpsl-edit-tp-sl')}</div>
        <PositionTpslSummary position={p} tick={tick} />
      </div>
      <div className={cn(MODAL_SCROLL, 'pb-3')}>
        <div className='mb-3 rounded-md border border-input px-3 py-2 text-[11px] text-muted-foreground leading-relaxed'>
          {t('tpsl-row-amend-scope', { n: seed.length })}
        </div>
        <div className='flex flex-col gap-4'>
          {(['tp', 'sl'] as const).map((side) => {
            const idx = rules.flatMap((r, i) => (r.side === side ? [i] : []));
            if (idx.length === 0) return null;
            const isTp = side === 'tp';
            return (
              <section key={side} className='flex flex-col gap-2.5'>
                <div className='flex items-center gap-2'>
                  <span
                    className={cn(
                      'rounded px-1.75 py-0.75 font-semibold text-[10.5px]',
                      isTp ? 'bg-up-muted text-up' : 'bg-down-muted text-down',
                    )}
                  >
                    {isTp ? t('perp-take-profit') : t('perp-stop-loss')}
                  </span>
                  <span className='font-mono text-[11px] text-faint'>
                    {t('tpsl-n-rule', { n: idx.length })}
                  </span>
                </div>
                {idx.map((i, k) => {
                  const rule = rules[i] as PositionRuleDraft;
                  const st = states[i] as (typeof states)[0];
                  return (
                    <PositionTpslRuleCard
                      key={rule.id}
                      rule={rule}
                      index={k + 1}
                      ctx={ctx}
                      base={base}
                      quote={quote}
                      priceDp={priceDp}
                      refPrice={st.refPrice}
                      carrier={carrier}
                      locks={st.locks}
                      sources={SOURCES}
                      limitMode={st.limitMode}
                      activationPrice={st.activationPrice}
                      {...(st.hardStopAmendable ? { allowHardStop: true } : {})}
                      limitExecNote={st.limitExecNote}
                      note={st.note}
                      onChange={(patch) => set(i, patch)}
                      onToggle={() => set(i, { open: !rule.open })}
                    />
                  );
                })}
              </section>
            );
          })}
        </div>
        {tickSize > 0 ? (
          <div className='mt-3 text-[10.5px] text-faint'>
            {tNodes('tpsl-tick-size-v0-change-smaller-than', {
              v0: tickText,
            })}
          </div>
        ) : null}
        {stale ? (
          <div className='mt-2 text-[10.5px] text-warning leading-relaxed'>
            {t('perp-protective-order-just-changed-elsewhere-close')}
          </div>
        ) : null}
        {failed ? (
          <div className='mt-2 text-[11px] text-warning leading-relaxed'>
            {failed}
          </div>
        ) : null}
        {reasons.map((why, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={i}
            className='mt-1 text-[11px] text-warning leading-relaxed'
          >
            {why}
          </div>
        ))}
      </div>
      <div className={MODAL_FOOT}>
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={pending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-cancel')}
          </button>
          <DisabledHint
            text={
              !pending && (changedIdx.length === 0 || blocked)
                ? disabledReason
                : undefined
            }
            className='flex flex-1'
          >
            <button
              type='button'
              onClick={submit}
              disabled={pending || changedIdx.length === 0 || blocked}
              className='flex-1 rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-108 disabled:opacity-60'
            >
              {pending
                ? t('auth-submitting')
                : sideErr
                  ? t('tpsl-trigger-price-wrong-side')
                  : limitMissing
                    ? t('perp-fill-in-order-price')
                    : noRevision || stale
                      ? t('tpsl-close-reopen')
                      : changedIdx.length > 0
                        ? t('tpsl-amend')
                        : t('perp-nothing-changed')}
            </button>
          </DisabledHint>
        </div>
      </div>
    </ModalSheet>
  );
}

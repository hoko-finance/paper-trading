import type { ConditionalExecution, ConditionalOrderView } from '@hoko/schemas';
import {
  absDistanceCeiling,
  absDistanceLineBelow,
  isPerpTriggerSource,
  perpLegTriggerSource,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { Info } from 'lucide-react';
import { useState } from 'react';
import { DisabledHint, Hint } from '@/components/hint';
import { MODAL_BODY, ModalSheet } from '@/components/modal-sheet';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  breakevenFloorHint,
  breakevenFloorOf,
  userPriceUnderFloor,
} from '@/lib/breakeven-floor-hint';
import { parsePerpSymbol } from '@/lib/perp-format';
import {
  conditionalExecutionPatch,
  execAmendable,
  limitAbsBound,
  limitOffsetValid,
  type RuleExec,
} from '@/lib/position-tpsl-rules';
import { fmtPriceExact } from '@/lib/price-format';
import { useAmendConditional } from '@/lib/tpsl-orders';
import { LIMIT_EXEC_TTL_NOTE } from '@/lib/tpsl-templates';
import { BreakevenFloorNote } from './breakeven-floor-note';

const PRICE_RE = /^\d*(\.\d{0,8})?$/;

function trimFloatNoise(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return v;
  const s = String(Number(n.toPrecision(15)));
  return s.includes('e') || s.includes('E') ? v : s;
}

interface LegDraft {
  v: string;
  exec: RuleExec;
  limit: string;
  limitAbs: boolean;
  src: 'last' | 'mark' | 'index';
}

interface LegSeed extends LegDraft {
  revision?: number | undefined;
  execution?: ConditionalExecution | undefined;
  activationPrice?: string | undefined;
}

const draftOfLeg = (l: ConditionalOrderView): LegDraft => ({
  v: editableValueOf(l),
  exec: l.execution?.type ?? 'market',
  limit: l.execution?.limitOffsetAbs ?? l.execution?.limitOffsetPct ?? '',
  limitAbs: l.execution?.limitOffsetAbs !== undefined,
  src: perpLegTriggerSource(l.trigger?.source),
});

function editableValueOf(item: ConditionalOrderView): string {
  if (item.trailing) {
    const cb =
      (item.trailing.callbackAbs !== undefined
        ? item.trailing.callbackAbs
        : item.trailing.callbackPct) ?? '';
    return cb ? trimFloatNoise(cb) : '';
  }
  const px = item.trigger?.price ?? '';
  return px ? trimFloatNoise(px) : '';
}

export function AmendConditionalDialog({
  item,
  items,
  revision,
  onClose,
}: {
  item?: ConditionalOrderView;
  items?: ConditionalOrderView[];
  revision?: number | undefined;
  onClose: () => void;
}) {
  const legs = items ?? (item ? [item] : []);
  const amend = useAmendConditional();
  const [seed] = useState<Record<string, LegSeed>>(() =>
    Object.fromEntries(
      legs.map((l) => [
        l.id,
        {
          ...draftOfLeg(l),
          revision:
            legs.length === 1 && item ? (revision ?? l.revision) : l.revision,
          execution: l.execution,
          activationPrice: l.trailing?.activationPrice,
        },
      ]),
    ),
  );
  const [draft, setDraft] = useState<Record<string, LegDraft>>(() => ({
    ...seed,
  }));
  const [failed, setFailed] = useState<string | undefined>();

  const draftOf = (l: ConditionalOrderView): LegDraft =>
    draft[l.id] ?? draftOfLeg(l);
  const valueChangedOf = (l: ConditionalOrderView) => {
    const v = draftOf(l).v;
    return v !== (seed[l.id]?.v ?? '') && v !== '';
  };
  const execPatchOf = (l: ConditionalOrderView) => {
    const s = seed[l.id];
    return execAmendable(s?.execution)
      ? conditionalExecutionPatch(s?.execution, draftOf(l))
      : undefined;
  };
  const canSrcOf = (l: ConditionalOrderView) =>
    l.marketType === 'perp' && isPerpTriggerSource(l.trigger?.source);
  const srcChangedOf = (l: ConditionalOrderView) =>
    canSrcOf(l) && draftOf(l).src !== (seed[l.id]?.src ?? draftOfLeg(l).src);
  const changed = legs.filter(
    (l) => valueChangedOf(l) || execPatchOf(l) !== undefined || srcChangedOf(l),
  );
  const absBoundOf = (l: ConditionalOrderView) =>
    limitAbsBound(
      { kind: l.trailing ? 'trailing' : 'fixed', trigger: draftOf(l).v },
      absDistanceLineBelow(
        {
          positionSide: l.positionSide,
          triggerDirection: l.trigger?.direction,
        },
        'limitOffset',
      ),
      seed[l.id]?.activationPrice,
    );
  const offsetErrOf = (l: ConditionalOrderView): string | undefined => {
    const d = draftOf(l);
    if (!execAmendable(seed[l.id]?.execution) || d.exec !== 'limit') {
      return undefined;
    }
    const bound = absBoundOf(l);
    if (limitOffsetValid(d, bound)) return undefined;
    if (!d.limitAbs) return t('tpsl-max-slippage-must-under-100');
    const ceiling = absDistanceCeiling(bound);
    return ceiling !== undefined
      ? t('tpsl-max-slippage-must-between-0-v0-v1', {
          v0: trimFloatNoise(String(ceiling)),
          v1: parsePerpSymbol(l.symbol).quote,
        })
      : t('tpsl-max-slippage-must-greater-than-0');
  };
  const offsetErr = legs.map(offsetErrOf).find((x) => x !== undefined);
  const offsetBad = offsetErr !== undefined;
  const revisionOf = (l: ConditionalOrderView) => seed[l.id]?.revision;
  const missingRevision = changed.some((l) => revisionOf(l) === undefined);
  const disabledReason =
    changed.length === 0
      ? t('perp-nothing-changed')
      : missingRevision
        ? t('tpsl-close-reopen')
        : (offsetErr ?? undefined);

  const submit = () => {
    if (changed.length === 0 || missingRevision || offsetBad || amend.isPending)
      return;
    setFailed(undefined);
    void (async () => {
      const stuck: string[] = [];
      for (const l of changed) {
        const rev = revisionOf(l);
        if (rev === undefined) continue;
        const next = draftOf(l).v;
        const execution = execPatchOf(l);
        const valueChanged = valueChangedOf(l);
        try {
          await amend.mutateAsync({
            conditionalOrderId: l.id,
            patch: {
              expectedRevision: rev,
              ...(valueChanged
                ? l.trailing
                  ? {
                      trailing:
                        l.trailing.callbackAbs !== undefined
                          ? { callbackAbs: next }
                          : { callbackPct: next },
                    }
                  : { triggerPrice: next }
                : {}),
              ...(execution ? { execution } : {}),
              ...(srcChangedOf(l) ? { triggerSource: draftOf(l).src } : {}),
            },
          });
        } catch {
          stuck.push(l.id);
        }
      }
      if (stuck.length === 0) {
        onClose();
        return;
      }
      setFailed(
        t('tpsl-failed-leg-not-updated-see-message', {
          failed: stuck.length,
        }),
      );
    })();
  };

  const legLabel = (l: ConditionalOrderView) => {
    const kind =
      l.kind === 'tp'
        ? t('perp-take-profit')
        : l.kind === 'sl'
          ? t('perp-stop-loss')
          : l.kind;
    const sameKind = legs.filter((x) => x.kind === l.kind);
    if (sameKind.length < 2) return kind;
    return `${kind} #${sameKind.indexOf(l) + 1}`;
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!amend.isPending}
      className='md:w-100'
    >
      <div className={MODAL_BODY}>
        <div className='mb-1 font-bold text-base'>
          {t('tpsl-amend-conditional-order')}
        </div>
        <div className='mb-3 font-mono text-[11px] text-muted-foreground'>
          {legs[0]?.symbol}
          {legs.length > 1 ? ` · ${t('tpsl-n-legs', { n: legs.length })}` : ''}
        </div>

        <div className='flex flex-col gap-2.5'>
          {legs.map((l) => {
            const isTrailing = Boolean(l.trailing);
            const abs = l.trailing?.callbackAbs !== undefined;
            const d = draftOf(l);
            const canExec = execAmendable(seed[l.id]?.execution);
            const badOffset = offsetErrOf(l) !== undefined;
            const patch = (next: Partial<LegDraft>) =>
              setDraft((prev) => ({
                ...prev,
                [l.id]: { ...(prev[l.id] ?? draftOfLeg(l)), ...next },
              }));
            return (
              <div key={l.id} className='flex flex-col gap-1.5'>
                <label className='block'>
                  <span className='text-[11px] text-muted-foreground'>
                    {legs.length > 1 ? `${legLabel(l)} · ` : ''}
                    {isTrailing
                      ? tNodes('tpsl-retracement-v0-v1', {
                          v0: abs ? t('tpsl-absolute-offset') : ' %',
                          v1: l.trailingExtreme
                            ? t('tpsl-already-active-activation-price-can-no')
                            : '',
                        })
                      : t('positions-trigger-price')}
                  </span>
                  <input
                    type='text'
                    inputMode='decimal'
                    value={d.v}
                    onChange={(e) => {
                      if (PRICE_RE.test(e.target.value)) {
                        patch({ v: e.target.value });
                      }
                    }}
                    className='mt-1 w-full rounded-md border border-input bg-card px-2 py-2 font-mono text-sm outline-none focus:border-primary'
                  />
                </label>
                {isTrailing ? null : <FloorNotes leg={l} target={d.v} />}
                {canSrcOf(l) ? (
                  <div className='flex items-center gap-2'>
                    <span className='text-[11px] text-muted-foreground'>
                      {t('perp-trigger-price')}
                    </span>
                    <div className='flex gap-1'>
                      {(['last', 'mark', 'index'] as const).map((sv) => (
                        <button
                          key={sv}
                          type='button'
                          onClick={() => patch({ src: sv })}
                          className={cn(
                            'tap-area rounded px-2 py-1 text-[11px] leading-none',
                            d.src === sv
                              ? 'bg-primary/15 text-primary'
                              : 'bg-secondary text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {sv === 'last'
                            ? t('perp-last-price')
                            : sv === 'mark'
                              ? t('order-mark-price')
                              : t('perp-index-price')}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {canExec ? (
                  <div className='flex items-center gap-2'>
                    <span className='text-[11px] text-muted-foreground'>
                      {t('order-execution')}
                    </span>
                    <div className='flex gap-1'>
                      {(['market', 'limit'] as const).map((e) => (
                        <button
                          key={e}
                          type='button'
                          onClick={() => patch({ exec: e })}
                          className={cn(
                            'tap-area rounded px-2 py-1 text-[11px] leading-none',
                            d.exec === e
                              ? 'bg-primary/15 text-primary'
                              : 'bg-secondary text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {e === 'market'
                            ? t('order-market')
                            : t('order-limit')}
                        </button>
                      ))}
                    </div>
                    {d.exec === 'limit' ? (
                      <label
                        className={cn(
                          'ml-auto flex h-7 min-w-0 items-center gap-1 rounded-md border bg-card px-2',
                          badOffset
                            ? 'border-destructive'
                            : 'border-input focus-within:border-primary',
                        )}
                      >
                        <span className='shrink-0 text-[11px] text-faint'>
                          {t('tpsl-max-slippage')}
                        </span>
                        <input
                          type='text'
                          inputMode='decimal'
                          value={d.limit}
                          placeholder='0'
                          onChange={(e) => {
                            if (PRICE_RE.test(e.target.value)) {
                              patch({ limit: e.target.value });
                            }
                          }}
                          className='w-14 min-w-0 bg-transparent text-right font-mono text-[12px] outline-none placeholder:text-faint'
                        />
                        <span className='shrink-0 text-[10.5px] text-faint'>
                          {d.limitAbs ? parsePerpSymbol(l.symbol).quote : '%'}
                        </span>
                        <Hint
                          text={
                            d.limitAbs
                              ? t('tpsl-max-slippage-limit-offset-abs', {
                                  quote: parsePerpSymbol(l.symbol).quote,
                                })
                              : t('tpsl-max-slippage-limit-offset-pct')
                          }
                          side='top'
                          className='shrink-0 text-faint'
                        >
                          <Info className='size-3.5' />
                        </Hint>
                      </label>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {legs.some(
          (l) =>
            execAmendable(seed[l.id]?.execution) && draftOf(l).exec === 'limit',
        ) ? (
          <div className='mt-2 text-[11px] text-warning leading-relaxed'>
            {LIMIT_EXEC_TTL_NOTE}
          </div>
        ) : null}
        {offsetErr ? (
          <div className='mt-2 text-[11px] text-destructive leading-relaxed'>
            {offsetErr}
          </div>
        ) : null}
        <div className='mt-2 text-[11px] text-faint leading-relaxed'>
          {t('tpsl-ladder-step-ratios-cannot-changed-here')}
        </div>
        {legs.length > 1 ? (
          <div className='mt-1 text-[11px] text-faint leading-relaxed'>
            {t('tpsl-only-legs-edited-submitted-rest-left')}
          </div>
        ) : null}
        {failed ? (
          <div className='mt-2 text-[11px] text-warning leading-relaxed'>
            {failed}
          </div>
        ) : null}

        <div className='mt-3.5 flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={amend.isPending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-cancel')}
          </button>
          <DisabledHint
            text={amend.isPending ? undefined : disabledReason}
            className='flex-1'
          >
            <button
              type='button'
              onClick={submit}
              disabled={
                amend.isPending ||
                changed.length === 0 ||
                missingRevision ||
                offsetBad
              }
              className='w-full rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-108 disabled:opacity-60'
            >
              {amend.isPending
                ? t('auth-submitting')
                : missingRevision
                  ? t('tpsl-close-reopen')
                  : t('tpsl-save-changes')}
            </button>
          </DisabledHint>
        </div>
      </div>
    </ModalSheet>
  );
}

function FloorNotes({
  leg,
  target,
}: {
  leg: ConditionalOrderView;
  target: string;
}) {
  const floor = breakevenFloorOf(leg);
  if (!floor) return null;
  const user = userPriceUnderFloor(leg);
  const hint = breakevenFloorHint(floor, target, (v) => fmtPriceExact(v));
  return (
    <>
      <BreakevenFloorNote
        floor={fmtPriceExact(floor.price)}
        user={user ? fmtPriceExact(user) : undefined}
      />
      {hint ? (
        <div className='text-[11px] text-warning leading-relaxed'>{hint}</div>
      ) : null}
    </>
  );
}

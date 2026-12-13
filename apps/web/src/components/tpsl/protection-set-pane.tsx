import type { ProtectionReceiptItem } from '@hoko/schemas';
import { Button, Checkbox, cn, Switch } from '@hoko/ui';
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from 'react';
import { DisabledHint, Hint } from '@/components/hint';
import {
  MODAL_BODY,
  MODAL_FOOT,
  MODAL_SCROLL,
  ModalSheet,
} from '@/components/modal-sheet';
import { BackstopPreviewNote } from '@/components/tpsl/breakeven-backstop';
import { PositionTpslEditor } from '@/components/tpsl/position-tpsl-editor';
import type {
  RuleCarrier,
  RuleLocks,
} from '@/components/tpsl/position-tpsl-rule-card';
import { t } from '@/i18n';
import { useNeedsConfirm } from '@/lib/confirm-prefs';
import {
  type PreviewItem,
  type ProtectionPreview,
  previewChangeCount,
} from '@/lib/perp-protection-set';
import type { PositionRuleDraft } from '@/lib/position-tpsl-rules';
import { fmtPrice } from '@/lib/price-format';

export interface ProtectionExistingBase {
  side: 'tp' | 'sl';
  seed: PositionRuleDraft;
}

export interface ProtectionSetState<E extends ProtectionExistingBase> {
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, E>>;
  removed: readonly string[];
  breakeven: boolean;
  ladder?: boolean;
}

export interface ProtectionSetReceiptLike {
  ok: boolean;
  items: ProtectionReceiptItem[];
}

type EditorProps = ComponentProps<typeof PositionTpslEditor>;

export interface ProtectionSetAdapter<E extends ProtectionExistingBase, Req> {
  ready: boolean;
  loadError: boolean;
  loadErrorText: string;
  seed: () =>
    | {
        drafts: PositionRuleDraft[];
        existing: Record<string, E>;
        breakeven: boolean;
        ladder?: boolean;
      }
    | undefined;
  firstSeed?:
    | ((s: { drafts: PositionRuleDraft[]; existing: Record<string, E> }) => {
        drafts: PositionRuleDraft[];
        removed: string[];
      })
    | undefined;
  reload: () => Promise<void>;
  partnerOf?:
    | ((existing: Record<string, E>, id: string) => string | undefined)
    | undefined;
  carrierOf: (r: PositionRuleDraft, st: ProtectionSetState<E>) => RuleCarrier;
  locksOf: (r: PositionRuleDraft, st: ProtectionSetState<E>) => RuleLocks;
  noteOf: (r: PositionRuleDraft, st: ProtectionSetState<E>) => ReactNode;
  preview: (st: ProtectionSetState<E>) => ProtectionPreview;
  previewNote: (
    preview: ProtectionPreview,
    st: ProtectionSetState<E>,
  ) => string | undefined;
  problem: (st: ProtectionSetState<E>) => string | undefined;
  breakevenReason: (drafts: readonly PositionRuleDraft[]) => string | undefined;
  ladderReason?: (drafts: readonly PositionRuleDraft[]) => string | undefined;
  backstopPlanned: (
    drafts: readonly PositionRuleDraft[],
    breakeven: boolean,
  ) => boolean;
  request: (st: ProtectionSetState<E>, idempotencyKey: string) => Req;
  idempotencyPrefix: string;
  submit: {
    mutate: (
      req: Req,
      cb: {
        onSuccess: (r: ProtectionSetReceiptLike) => void;
        onError: (e: Error) => void;
      },
    ) => void;
    isPending: boolean;
  };
  isStale: (e: Error) => boolean;
  itemText: (i: ProtectionReceiptItem) => string;
  editor: (
    st: ProtectionSetState<E>,
  ) => Omit<
    EditorProps,
    'rules' | 'onChange' | 'carrierOf' | 'locksOf' | 'noteOf'
  >;
  normalize?: ((next: PositionRuleDraft[]) => PositionRuleDraft[]) | undefined;
  header?: ((st: ProtectionSetState<E>) => ReactNode) | undefined;
  tick: string | undefined;
}

export function ProtectionSetPane<E extends ProtectionExistingBase, Req>({
  adapter: a,
  onClose,
  below,
  onApplied,
}: {
  adapter: ProtectionSetAdapter<E, Req>;
  onClose: () => void;
  below?: ReactNode;
  onApplied?: ((req: Req) => void) | undefined;
}) {
  const submit = a.submit;
  const reload = async () => {
    await a.reload();
    setReseedWanted(true);
  };

  const [seed, setSeed] = useState<
    | {
        drafts: PositionRuleDraft[];
        existing: Record<string, E>;
        breakeven: boolean;
        ladder?: boolean;
      }
    | undefined
  >(undefined);
  const [drafts, setDrafts] = useState<PositionRuleDraft[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [breakeven, setBreakeven] = useState(false);
  const [ladder, setLadder] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [receipt, setReceipt] = useState<ProtectionSetReceiptLike>();
  const [stale, setStale] = useState(false);
  const [reseedWanted, setReseedWanted] = useState(true);
  const [firstPending, setFirstPending] = useState(a.firstSeed !== undefined);
  const [pairConfirm, setPairConfirm] = useState<{
    next: PositionRuleDraft[];
    gone: string[];
    partner: PositionRuleDraft;
  }>();

  useEffect(() => {
    if (!reseedWanted || !a.ready) return;
    const s = a.seed();
    if (!s) return;
    setSeed(s);
    const first =
      firstPending && a.firstSeed
        ? a.firstSeed(s)
        : { drafts: s.drafts, removed: [] };
    setDrafts(first.drafts);
    setFirstPending(false);
    setRemoved(first.removed);
    setBreakeven(s.breakeven);
    setLadder(s.ladder === true);
    setReseedWanted(false);
  }, [reseedWanted, a, firstPending]);

  const existing: Record<string, E> = seed?.existing ?? {};
  const breakevenReason = a.breakevenReason(drafts);
  const breakevenOn = breakeven && !breakevenReason;
  const ladderReason = a.ladderReason?.(drafts);
  const ladderOn = breakevenOn && ladder && !ladderReason;
  const st: ProtectionSetState<E> = {
    drafts,
    existing,
    removed,
    breakeven: breakevenOn,
    ...(a.ladderReason ? { ladder: ladderOn } : {}),
  };

  const apply = (next: PositionRuleDraft[], gone: readonly string[]) => {
    if (gone.length) setRemoved((r) => [...r, ...gone]);
    setDrafts(next);
  };
  const onChange = (edited: PositionRuleDraft[]) => {
    const next = a.normalize ? a.normalize(edited) : edited;
    const ids = new Set(next.map((d) => d.id));
    const gone = drafts
      .filter((d) => !ids.has(d.id) && existing[d.id])
      .map((d) => d.id);
    for (const id of gone) {
      const pid = a.partnerOf?.(existing, id);
      const partner = pid ? next.find((d) => d.id === pid) : undefined;
      if (partner) {
        setPairConfirm({ next, gone, partner });
        return;
      }
    }
    apply(next, gone);
  };

  const preview = a.preview(st);
  const seedBreakeven =
    seed?.breakeven === true && !a.breakevenReason(seed.drafts);
  const changeCount = previewChangeCount(
    preview,
    seed !== undefined &&
      (breakevenOn !== seedBreakeven ||
        (a.ladderReason !== undefined &&
          ladderOn !==
            (seedBreakeven &&
              seed.ladder === true &&
              !a.ladderReason(seed.drafts)))),
  );
  const blockedReason =
    changeCount === 0 ? t('perp-nothing-changed') : a.problem(st);

  const doSubmit = () => {
    if (!seed || submit.isPending || blockedReason) return;
    const req = a.request(
      st,
      `${a.idempotencyPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    );
    setStale(false);
    submit.mutate(req, {
      onSuccess: (r) => {
        setReceipt(r);
        if (r.ok) {
          onApplied?.(req);
          onClose();
          return;
        }
        setConfirming(false);
        void reload();
      },
      onError: (e) => {
        setConfirming(false);
        if (a.isStale(e)) {
          setStale(true);
          void reload();
        }
      },
    });
  };

  const confirmPreview = useNeedsConfirm('protection-preview');
  const cancelsStopLoss =
    preview.canceled.some((i) => i.side === 'sl') ||
    preview.backstop?.action === 'canceled';
  const onConfirmClick = () => {
    if (confirmPreview || cancelsStopLoss) setConfirming(true);
    else doSubmit();
  };

  const breakevenId = useId();

  if (!seed) {
    return (
      <>
        <div className={cn(MODAL_SCROLL, 'pb-3')}>
          <div className='rounded-md border border-input p-4 text-center text-[12px] text-muted-foreground'>
            {a.loadError ? a.loadErrorText : t('tpsl-loading')}
          </div>
          {below}
        </div>
        <div className={MODAL_FOOT}>
          <Button
            type='button'
            variant='outline'
            onClick={onClose}
            className='h-auto w-full rounded-lg py-2.5 text-muted-foreground'
          >
            {t('order-cancel')}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className={cn(MODAL_SCROLL, 'pb-3')}>
        {a.header?.(st)}
        {stale ? (
          <div className='mb-3 rounded-md border border-warning/40 p-3 text-[11px] text-warning leading-relaxed'>
            {t('tpsl-protection-changed-elsewhere-reloaded')}
          </div>
        ) : null}

        <PositionTpslEditor
          {...a.editor(st)}
          rules={drafts}
          carrierOf={(r) => a.carrierOf(r, st)}
          locksOf={(r) => a.locksOf(r, st)}
          noteOf={(r) => a.noteOf(r, st)}
          onChange={onChange}
        />

        <label
          htmlFor={breakevenId}
          className={cn(
            'mt-3 flex gap-2 text-[11px] leading-relaxed',
            breakevenReason
              ? 'cursor-not-allowed text-faint'
              : 'cursor-pointer text-muted-foreground',
          )}
        >
          <Checkbox
            id={breakevenId}
            className='mt-0.5'
            checked={breakeven}
            disabled={Boolean(breakevenReason)}
            onCheckedChange={(v) => setBreakeven(v === true)}
          />
          <span>
            {breakevenReason ? (
              <Hint text={breakevenReason}>{t('tpsl-breakeven-after-tp')}</Hint>
            ) : (
              t('tpsl-breakeven-after-tp')
            )}
            <span className='block text-[10px] text-faint'>
              {breakevenReason ?? t('tpsl-breakeven-after-tp-desc')}
            </span>
          </span>
        </label>
        {a.ladderReason && breakevenOn ? (
          <LadderRow on={ladder} reason={ladderReason} onChange={setLadder} />
        ) : null}
        {!breakevenReason && a.backstopPlanned(drafts, breakevenOn) ? (
          <BackstopPreviewNote
            className='mt-1 pl-6 text-[10px]'
            noStop={!drafts.some((d) => d.side === 'sl')}
          />
        ) : null}

        {pairConfirm ? (
          <AttachedPairConfirm
            partner={pairConfirm.partner}
            tick={a.tick}
            onCancel={() => setPairConfirm(undefined)}
            onConfirm={() => {
              const { next, gone, partner } = pairConfirm;
              setPairConfirm(undefined);
              apply(
                next.filter((d) => d.id !== partner.id),
                [...gone, partner.id],
              );
            }}
          />
        ) : null}

        {receipt && !receipt.ok ? (
          <ReceiptList
            receipt={receipt}
            itemText={a.itemText}
            drafts={drafts}
          />
        ) : null}
        {below}
      </div>

      <div className={MODAL_FOOT}>
        <div className='flex gap-2.5'>
          <Button
            type='button'
            variant='outline'
            onClick={onClose}
            disabled={submit.isPending}
            className='h-auto basis-24 rounded-lg py-2.5 text-muted-foreground'
          >
            {t('order-cancel')}
          </Button>
          <DisabledHint className='flex flex-1' text={blockedReason}>
            <Button
              type='button'
              onClick={onConfirmClick}
              disabled={submit.isPending || Boolean(blockedReason)}
              className='h-auto flex-1 rounded-lg py-2.5 font-bold'
            >
              {submit.isPending
                ? t('tpsl-placing')
                : t('tpsl-confirm-changes-count', { count: changeCount })}
            </Button>
          </DisabledHint>
        </div>
      </div>

      {confirming ? (
        <ConfirmChangesSheet
          preview={preview}
          note={a.previewNote(preview, st)}
          tick={a.tick}
          pending={submit.isPending}
          onBack={() => setConfirming(false)}
          onConfirm={doSubmit}
        />
      ) : null}
    </>
  );
}

function ConfirmChangesSheet({
  preview,
  note,
  tick,
  pending,
  onBack,
  onConfirm,
}: {
  preview: ProtectionPreview;
  note: string | undefined;
  tick: string | undefined;
  pending: boolean;
  onBack: () => void;
  onConfirm: () => void;
}) {
  return (
    <ModalSheet onClose={onBack} closable={!pending} className='md:w-105'>
      <div className={MODAL_BODY}>
        <div className='mb-2 font-semibold text-sm'>
          {t('tpsl-preview-title')}
        </div>
        <PreviewList preview={preview} note={note} tick={tick} />
        <div className='mt-3 flex gap-2.5'>
          <Button
            type='button'
            variant='outline'
            onClick={onBack}
            disabled={pending}
            className='h-auto basis-24 rounded-lg py-2.5 text-muted-foreground'
          >
            {t('tpsl-back-to-edit')}
          </Button>
          <Button
            type='button'
            onClick={onConfirm}
            disabled={pending}
            className='h-auto flex-1 rounded-lg py-2.5 font-bold'
          >
            {pending ? t('tpsl-placing') : t('tpsl-confirm-changes')}
          </Button>
        </div>
      </div>
    </ModalSheet>
  );
}

const sideLabel = (side: 'tp' | 'sl') =>
  side === 'tp' ? t('perp-take-profit') : t('perp-stop-loss');
const carrierLabel = (c: RuleCarrier | undefined) =>
  c === 'exchange'
    ? t('tpsl-exchange')
    : c === 'plan'
      ? t('order-trigger-order')
      : t('perp-hoko-monitored');

function PreviewList({
  preview,
  note,
  tick,
}: {
  preview: ProtectionPreview;
  note: string | undefined;
  tick: string | undefined;
}) {
  const line = (i: PreviewItem) =>
    `${sideLabel(i.side)}${i.kind === 'trailing' ? `（${t('tpsl-trailing')}）` : ''} ${
      i.kind === 'trailing' ? i.price : fmtPrice(i.price, tick)
    }${
      i.effective
        ? t('tpsl-breakeven-floor-in-effect-v0', {
            v0: fmtPrice(i.effective, tick),
          })
        : ''
    }`;
  const withBreakeven = (i: PreviewItem, text: string) =>
    i.breakevenTo === undefined
      ? text
      : `${text} · ${t(
          i.breakevenTo
            ? 'tpsl-preview-breakeven-off-to-on'
            : 'tpsl-preview-breakeven-on-to-off',
        )}`;
  const groups: [string, PreviewItem[], (i: PreviewItem) => string][] = [
    [
      t('tpsl-preview-migrated'),
      preview.migrated,
      (i) =>
        withBreakeven(
          i,
          t('tpsl-preview-migrate-line', {
            leg: line(i),
            from: carrierLabel(i.from),
            to: carrierLabel(i.to),
          }),
        ),
    ],
    [
      t('tpsl-preview-placed'),
      preview.placed,
      (i) => `${line(i)} · ${carrierLabel(i.to)}`,
    ],
    [
      t('tpsl-preview-amended'),
      preview.amended,
      (i) => withBreakeven(i, line(i)),
    ],
    [
      t('tpsl-preview-canceled'),
      preview.canceled,
      (i) =>
        i.sameOrder
          ? `${line(i)} · ${t('tpsl-preview-same-attached-order')}`
          : line(i),
    ],
    [t('tpsl-preview-kept'), preview.kept, line],
  ];
  return (
    <div className='rounded-md border border-input p-3 text-[11px] leading-relaxed'>
      {groups.map(([title, items, fmt]) =>
        items.length ? (
          <div key={title} className='mt-1'>
            <span className='text-muted-foreground'>
              {title} {items.length}
            </span>
            {items.map((i) => (
              <div key={i.id} className='pl-2 font-mono text-[10.5px]'>
                {fmt(i)}
              </div>
            ))}
          </div>
        ) : null,
      )}
      {preview.backstop ? (
        <div
          className={cn(
            'mt-1',
            preview.backstop.action === 'canceled'
              ? 'text-down'
              : 'text-muted-foreground',
          )}
        >
          {backstopLine(preview.backstop, tick)}
        </div>
      ) : null}
      {preview.breakevenLine ? (
        <div
          className={cn(
            'mt-1',
            preview.breakevenLine.action !== 'held'
              ? 'text-down'
              : 'text-warning',
          )}
        >
          {preview.breakevenLine.action === 'refused'
            ? t('tpsl-preview-breakeven-line-refused', {
                line: fmtPrice(preview.breakevenLine.line, tick),
              })
            : preview.breakevenLine.action === 'floorCrossed'
              ? t('tpsl-preview-breakeven-floor-crossed', {
                  held: fmtPrice(preview.breakevenLine.held, tick),
                })
              : t('tpsl-preview-breakeven-line-held', {
                  line: fmtPrice(preview.breakevenLine.line, tick),
                  held: fmtPrice(preview.breakevenLine.held, tick),
                })}
        </div>
      ) : null}
      {note ? (
        <div className='mt-1.5 text-[10px] text-faint'>{note}</div>
      ) : null}
    </div>
  );
}

function backstopLine(
  b: NonNullable<ProtectionPreview['backstop']>,
  tick: string | undefined,
): string {
  if (b.action === 'canceled') return t('tpsl-preview-backstop-canceled');
  if (b.action === 'placed') {
    return t(
      b.armsNow
        ? 'tpsl-preview-backstop-placed-now'
        : 'tpsl-preview-backstop-placed-dormant',
    );
  }
  return b.armedAt
    ? t('tpsl-preview-backstop-kept-v0', { v0: fmtPrice(b.armedAt, tick) })
    : t('tpsl-preview-backstop-kept-dormant');
}

function AttachedPairConfirm({
  partner,
  tick,
  onCancel,
  onConfirm,
}: {
  partner: PositionRuleDraft;
  tick: string | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const other = `${sideLabel(partner.side)} ${
    partner.kind === 'trailing' ? partner.cb : fmtPrice(partner.trigger, tick)
  }`;
  return (
    <ModalSheet onClose={onCancel} className='md:w-105'>
      <div className={MODAL_BODY}>
        <div className='mb-2 font-semibold text-sm'>
          {t('tpsl-attached-pair-confirm-title')}
        </div>
        <div className='rounded-md border border-destructive/60 bg-destructive/5 p-3 text-[11px] leading-relaxed'>
          {t('tpsl-attached-pair-confirm-body', { other })}
        </div>
        <div className='mt-3 flex gap-2'>
          <Button
            type='button'
            variant='outline'
            onClick={onCancel}
            className='tap-h h-auto flex-1 text-[11px]'
          >
            {t('order-cancel')}
          </Button>
          <Button
            type='button'
            variant='destructive'
            onClick={onConfirm}
            className='tap-h h-auto flex-1 text-[11px]'
          >
            {t('tpsl-attached-pair-remove-both')}
          </Button>
        </div>
      </div>
    </ModalSheet>
  );
}

function ReceiptList({
  receipt,
  itemText,
  drafts,
}: {
  receipt: ProtectionSetReceiptLike;
  itemText: (i: ProtectionReceiptItem) => string;
  drafts: readonly PositionRuleDraft[];
}) {
  const failed = receipt.items.filter((i) => !i.ok);
  const sideOf = (i: ProtectionReceiptItem) =>
    drafts.find((d) => d.id === i.ref)?.side;
  return (
    <div className='mt-3 rounded-md border border-warning/40 p-3 text-[11px] leading-relaxed'>
      <div className='text-warning'>
        {t('tpsl-protection-partly-applied', {
          done: receipt.items.length - failed.length,
          failed: failed.length,
        })}
      </div>
      {failed.map((i) => {
        const side = sideOf(i);
        return (
          <div key={i.ref} className='mt-1 text-warning'>
            {side ? `${sideLabel(side)} · ` : ''}
            {itemText(i)}
          </div>
        );
      })}
    </div>
  );
}

function LadderRow(props: {
  on: boolean;
  reason: string | undefined;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className='mt-1.5 flex flex-col gap-0.5 pl-6 text-[11px]'>
      <div className='flex items-center gap-2'>
        <Switch
          id={id}
          checked={props.on}
          disabled={Boolean(props.reason)}
          onCheckedChange={props.onChange}
        />
        <label
          htmlFor={id}
          className={cn(
            props.reason
              ? 'cursor-not-allowed text-faint'
              : 'cursor-pointer text-muted-foreground',
          )}
        >
          <Hint text={t('tpsl-ladder-tip')}>{t('tpsl-ladder-switch')}</Hint>
        </label>
      </div>
      <span className='text-[10px] text-faint leading-relaxed'>
        {props.reason ?? t('tpsl-ladder-tip')}
      </span>
    </div>
  );
}

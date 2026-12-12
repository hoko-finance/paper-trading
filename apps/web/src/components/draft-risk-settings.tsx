import {
  DRAFT_RISK_ACCOUNT_BALANCE_DEFAULT,
  DRAFT_RISK_ACCOUNT_BALANCE_MAX,
  DRAFT_RISK_COST_PCT_DEFAULT,
  DRAFT_RISK_COST_PCT_MAX,
  DRAFT_RISK_COST_PCT_MIN,
  DRAFT_RISK_LOSS_AMOUNT_DECIMALS,
  DRAFT_RISK_LOSS_AMOUNT_DEFAULT,
  DRAFT_RISK_REWARD_RISK_DECIMALS,
  DRAFT_RISK_REWARD_RISK_DEFAULT,
  DRAFT_RISK_REWARD_RISK_MAX,
  DRAFT_RISK_REWARD_RISK_MIN,
  DRAFT_RISK_RISK_PCT_DECIMALS,
  DRAFT_RISK_RISK_PCT_DEFAULT,
  DRAFT_RISK_RISK_PCT_MAX,
  type DraftRiskLossFill,
  type DraftRiskMode,
} from '@hoko/schemas';
import { cn, Switch, ToggleGroup, ToggleGroupItem } from '@hoko/ui';
import { useEffect, useState } from 'react';
import { SettingLabel } from '@/components/setting-label';
import { type MessageKey, t } from '@/i18n';
import { fmtCcyAmount } from '@/lib/perp-format';
import { usePerpAccount, usePerpExchange } from '@/lib/perp-orders';
import {
  lossAmountFromBalance,
  parseDraftRiskAccountBalance,
  parseDraftRiskCostPct,
  parseDraftRiskLossAmount,
  parseDraftRiskRewardRisk,
  parseDraftRiskRiskPct,
  riskPctOfEquity,
  setLossFill,
  updateDraftRisk,
  updateManualLoss,
  useDraftRisk,
  useLossFill,
} from '@/lib/trade-prefs';
import { truncFixed } from '@/lib/truncate';

const MODE_LABEL = {
  amount: 'perp-trade-settings-draft-risk-mode-amount',
  costPct: 'perp-trade-settings-draft-risk-mode-stop-pct',
} as const satisfies Record<DraftRiskMode, MessageKey>;

const FILL_LABEL = {
  actual: 'perp-trade-settings-draft-risk-loss-fill-actual',
  manual: 'perp-trade-settings-draft-risk-loss-fill-manual',
} as const satisfies Record<DraftRiskLossFill, MessageKey>;

export function DraftRiskSettings({ id }: { id: string }) {
  const risk = useDraftRisk();
  const off = !risk.enabled;
  return (
    <>
      <div className='flex items-center justify-between gap-4 py-3'>
        <SettingLabel
          htmlFor={`${id}-on`}
          label={t('perp-trade-settings-draft-risk-enabled')}
          help={t('perp-trade-settings-draft-risk-enabled-hint')}
        />
        <Switch
          id={`${id}-on`}
          checked={risk.enabled}
          onCheckedChange={(on) => updateDraftRisk({ enabled: on })}
        />
      </div>
      <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3'>
        <SettingLabel
          htmlFor={`${id}-mode`}
          label={t('perp-trade-settings-draft-risk-mode')}
          help={t('perp-trade-settings-draft-risk-mode-hint')}
        />
        <ToggleGroup
          id={`${id}-mode`}
          type='single'
          variant='outline'
          size='sm'
          disabled={off}
          value={risk.mode}
          onValueChange={(v) => {
            if (v === 'amount' || v === 'costPct') updateDraftRisk({ mode: v });
          }}
          aria-label={t('perp-trade-settings-draft-risk-mode')}
        >
          {(['amount', 'costPct'] as const).map((m) => (
            <ToggleGroupItem key={m} value={m} className='text-xs'>
              {t(MODE_LABEL[m])}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <LossAmountRows id={id} lossAmount={risk.lossAmount} />
      <div className='flex items-center justify-between gap-4 py-3'>
        <SettingLabel
          htmlFor={`${id}-fees`}
          label={t('perp-trade-settings-draft-risk-include-fees')}
          help={t('perp-trade-settings-draft-risk-include-fees-hint')}
        />
        <Switch
          id={`${id}-fees`}
          checked={risk.includeFees}
          onCheckedChange={(on) => updateDraftRisk({ includeFees: on })}
        />
      </div>
      <NumberSettingRow
        id={`${id}-stop`}
        label={t('perp-trade-settings-draft-risk-mode-stop-pct')}
        help={t('perp-trade-settings-draft-risk-stop-pct-hint-v0-v1', {
          v0: `${DRAFT_RISK_COST_PCT_DEFAULT}%`,
          v1: `${DRAFT_RISK_COST_PCT_MAX}%`,
        })}
        unit='%'
        value={risk.costPct}
        parse={parseDraftRiskCostPct}
        invalidText={() =>
          t('perp-trade-settings-draft-risk-stop-pct-invalid-v0-v1', {
            v0: DRAFT_RISK_COST_PCT_MIN,
            v1: DRAFT_RISK_COST_PCT_MAX,
          })
        }
        onCommit={(v) => updateDraftRisk({ costPct: v })}
        disabled={false}
        note={t('perp-trade-settings-draft-risk-stop-pct-note')}
      />
      <NumberSettingRow
        id={`${id}-rr`}
        label={t('perp-trade-settings-draft-risk-reward-risk')}
        help={t('perp-trade-settings-draft-risk-reward-risk-hint-v0', {
          v0: DRAFT_RISK_REWARD_RISK_DEFAULT,
        })}
        unit=': 1'
        value={risk.rewardRisk}
        parse={parseDraftRiskRewardRisk}
        invalidText={() =>
          t('perp-trade-settings-draft-risk-reward-risk-invalid-v0-v1-v2', {
            v0: DRAFT_RISK_REWARD_RISK_MIN,
            v1: DRAFT_RISK_REWARD_RISK_MAX,
            v2: DRAFT_RISK_REWARD_RISK_DECIMALS,
          })
        }
        onCommit={(v) => updateDraftRisk({ rewardRisk: v })}
        disabled={false}
      />
    </>
  );
}

function LossAmountRows({
  id,
  lossAmount,
}: {
  id: string;
  lossAmount: number;
}) {
  const { fill, accountBalance, riskPct } = useLossFill();
  const manual = fill === 'manual';
  return (
    <>
      <div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3'>
        <SettingLabel
          htmlFor={`${id}-fill`}
          label={t('perp-trade-settings-draft-risk-loss-fill')}
          help={t('perp-trade-settings-draft-risk-loss-fill-hint')}
        />
        <ToggleGroup
          id={`${id}-fill`}
          type='single'
          variant='outline'
          size='sm'
          value={fill}
          onValueChange={(v) => {
            if (v === 'actual' || v === 'manual') setLossFill(v);
          }}
          aria-label={t('perp-trade-settings-draft-risk-loss-fill')}
        >
          {(['actual', 'manual'] as const).map((f) => (
            <ToggleGroupItem key={f} value={f} className='text-xs'>
              {t(FILL_LABEL[f])}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {manual ? (
        <>
          <NumberSettingRow
            id={`${id}-balance`}
            label={t('perp-trade-settings-draft-risk-account-balance')}
            help={t('perp-trade-settings-draft-risk-account-balance-hint-v0', {
              v0: `${DRAFT_RISK_ACCOUNT_BALANCE_DEFAULT} U`,
            })}
            unit='U'
            value={accountBalance}
            parse={(text) => {
              const v = parseDraftRiskAccountBalance(text);
              return v !== undefined && lossAmountFromBalance(v, riskPct)
                ? v
                : undefined;
            }}
            invalidText={(text) =>
              parseDraftRiskAccountBalance(text) === undefined
                ? t(
                    'perp-trade-settings-draft-risk-account-balance-invalid-v0',
                    {
                      v0: DRAFT_RISK_ACCOUNT_BALANCE_MAX.toLocaleString(
                        'en-US',
                      ),
                    },
                  )
                : t('perp-trade-settings-draft-risk-loss-too-small')
            }
            onCommit={(v) => updateManualLoss({ accountBalance: v })}
            disabled={false}
          />
          <NumberSettingRow
            id={`${id}-risk`}
            label={t('perp-trade-settings-draft-risk-risk-pct')}
            help={t('perp-trade-settings-draft-risk-risk-pct-hint-v0', {
              v0: `${DRAFT_RISK_RISK_PCT_DEFAULT}%`,
            })}
            unit='%'
            value={riskPct}
            parse={(text) => {
              const v = parseDraftRiskRiskPct(text);
              return v !== undefined && lossAmountFromBalance(accountBalance, v)
                ? v
                : undefined;
            }}
            invalidText={(text) =>
              parseDraftRiskRiskPct(text) === undefined
                ? t('perp-trade-settings-draft-risk-risk-pct-invalid-v0-v1', {
                    v0: DRAFT_RISK_RISK_PCT_MAX,
                    v1: DRAFT_RISK_RISK_PCT_DECIMALS,
                  })
                : t('perp-trade-settings-draft-risk-loss-too-small')
            }
            onCommit={(v) => updateManualLoss({ riskPct: v })}
            disabled={false}
          />
        </>
      ) : null}
      <NumberSettingRow
        id={`${id}-value`}
        label={t('perp-trade-settings-draft-risk-mode-amount')}
        help={t('perp-trade-settings-draft-risk-amount-hint-v0', {
          v0: `${DRAFT_RISK_LOSS_AMOUNT_DEFAULT} U`,
        })}
        unit='U'
        value={lossAmount}
        parse={parseDraftRiskLossAmount}
        invalidText={() =>
          t('perp-trade-settings-draft-risk-amount-invalid-v0', {
            v0: DRAFT_RISK_LOSS_AMOUNT_DECIMALS,
          })
        }
        onCommit={(v) => updateDraftRisk({ lossAmount: v })}
        disabled={manual}
        note={
          manual
            ? t('perp-trade-settings-draft-risk-amount-computed-note')
            : undefined
        }
      />
      {manual ? null : (
        <ActualRiskRow id={`${id}-actual-risk`} lossAmount={lossAmount} />
      )}
    </>
  );
}

function ActualRiskRow({ id, lossAmount }: { id: string; lossAmount: number }) {
  const exchange = usePerpExchange();
  const accountQ = usePerpAccount(exchange);
  const data = accountQ.data;
  const equity =
    data && data.error === undefined && data.equityUsd !== undefined
      ? Number(data.equityUsd)
      : undefined;
  const pct = riskPctOfEquity(lossAmount, equity);
  return (
    <div className='flex flex-col gap-1.5 py-3'>
      <div className='flex items-center justify-between gap-4'>
        <SettingLabel
          htmlFor={id}
          label={t('perp-trade-settings-draft-risk-actual-risk')}
          help={t('perp-trade-settings-draft-risk-actual-risk-hint')}
        />
        <output
          id={id}
          className='shrink-0 font-mono text-muted-foreground text-sm'
        >
          {pct === undefined ? '—' : `${truncFixed(pct, 2)}%`}
        </output>
      </div>
      {pct === undefined ? null : (
        <div className='text-[11px] text-muted-foreground'>
          {t('perp-trade-settings-draft-risk-actual-equity-v0', {
            v0: fmtCcyAmount(equity, 'USD'),
          })}
        </div>
      )}
    </div>
  );
}

function NumberSettingRow({
  id,
  label,
  help,
  unit,
  value,
  parse,
  invalidText,
  onCommit,
  disabled,
  note,
}: {
  id: string;
  label: string;
  help: string;
  unit: string;
  value: number;
  parse: (text: string) => number | undefined;
  invalidText: (text: string) => string;
  onCommit: (v: number) => unknown;
  disabled: boolean;
  note?: string;
}) {
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(String(value));
  }, [value, editing]);
  const parsed = parse(text);
  const invalid = !disabled && text.trim() !== '' && parsed === undefined;

  return (
    <div className='flex flex-col gap-1.5 py-3'>
      <div className='flex items-center justify-between gap-4'>
        <SettingLabel htmlFor={id} label={label} help={help} />
        <span
          className={cn(
            'flex h-8 w-28 shrink-0 items-center gap-1 rounded-md border bg-background px-2 font-mono text-sm focus-within:border-primary',
            invalid ? 'border-destructive' : 'border-input',
            disabled && 'opacity-50',
          )}
        >
          <input
            id={id}
            inputMode='decimal'
            value={text}
            disabled={disabled}
            aria-invalid={invalid}
            onFocus={() => setEditing(true)}
            onChange={(e) => {
              const next = e.target.value.replace(/[^\d.]/g, '');
              const dot = next.indexOf('.');
              setText(
                dot === -1
                  ? next
                  : `${next.slice(0, dot + 1)}${next.slice(dot + 1).replace(/\./g, '')}`,
              );
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={() => {
              setEditing(false);
              if (parsed !== undefined && onCommit(parsed) !== false) {
                setText(String(parsed));
              } else {
                setText(String(value));
              }
            }}
            className='min-w-0 flex-1 bg-transparent text-right outline-none disabled:cursor-not-allowed'
          />
          <span className='shrink-0 text-muted-foreground'>{unit}</span>
        </span>
      </div>
      {invalid ? (
        <div className='text-[11px] text-destructive'>{invalidText(text)}</div>
      ) : null}
      {note ? (
        <div className='text-[11px] text-muted-foreground'>{note}</div>
      ) : null}
    </div>
  );
}

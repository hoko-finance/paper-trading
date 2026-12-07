import {
  DRAFT_RISK_COST_PCT_DEFAULT,
  DRAFT_RISK_COST_PCT_MAX,
  DRAFT_RISK_COST_PCT_MIN,
  DRAFT_RISK_LOSS_AMOUNT_DECIMALS,
  DRAFT_RISK_LOSS_AMOUNT_DEFAULT,
  DRAFT_RISK_REWARD_RISK_DECIMALS,
  DRAFT_RISK_REWARD_RISK_DEFAULT,
  DRAFT_RISK_REWARD_RISK_MAX,
  DRAFT_RISK_REWARD_RISK_MIN,
  type DraftRiskMode,
  type DraftRiskPrefs,
} from '@hoko/schemas';
import { cn, Switch, ToggleGroup, ToggleGroupItem } from '@hoko/ui';
import { useEffect, useState } from 'react';
import { SettingLabel } from '@/components/setting-label';
import { type MessageKey, t } from '@/i18n';
import {
  parseDraftRiskCostPct,
  parseDraftRiskLossAmount,
  parseDraftRiskRewardRisk,
  updateDraftRisk,
  useDraftRisk,
} from '@/lib/trade-prefs';

const MODE_LABEL = {
  amount: 'perp-trade-settings-draft-risk-mode-amount',
  costPct: 'perp-trade-settings-draft-risk-mode-stop-pct',
} as const satisfies Record<DraftRiskMode, MessageKey>;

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
      <NumberSettingRow
        id={`${id}-value`}
        label={t('perp-trade-settings-draft-risk-mode-amount')}
        help={t('perp-trade-settings-draft-risk-amount-hint-v0', {
          v0: `${DRAFT_RISK_LOSS_AMOUNT_DEFAULT} U`,
        })}
        unit='U'
        value={risk.lossAmount}
        parse={parseDraftRiskLossAmount}
        invalidText={t('perp-trade-settings-draft-risk-amount-invalid-v0', {
          v0: DRAFT_RISK_LOSS_AMOUNT_DECIMALS,
        })}
        field='lossAmount'
        disabled={false}
      />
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
        invalidText={t(
          'perp-trade-settings-draft-risk-stop-pct-invalid-v0-v1',
          { v0: DRAFT_RISK_COST_PCT_MIN, v1: DRAFT_RISK_COST_PCT_MAX },
        )}
        field='costPct'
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
        invalidText={t(
          'perp-trade-settings-draft-risk-reward-risk-invalid-v0-v1-v2',
          {
            v0: DRAFT_RISK_REWARD_RISK_MIN,
            v1: DRAFT_RISK_REWARD_RISK_MAX,
            v2: DRAFT_RISK_REWARD_RISK_DECIMALS,
          },
        )}
        field='rewardRisk'
        disabled={false}
      />
    </>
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
  field,
  disabled,
  note,
}: {
  id: string;
  label: string;
  help: string;
  unit: string;
  value: number;
  parse: (text: string) => number | undefined;
  invalidText: string;
  field: 'lossAmount' | 'costPct' | 'rewardRisk';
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
              if (parsed !== undefined) {
                setText(String(parsed));
                updateDraftRisk({ [field]: parsed } as DraftRiskPrefs);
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
        <div className='text-[11px] text-destructive'>{invalidText}</div>
      ) : null}
      {note ? (
        <div className='text-[11px] text-muted-foreground'>{note}</div>
      ) : null}
    </div>
  );
}

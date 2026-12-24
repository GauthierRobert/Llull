// Shared panel anatomy: header, section, empty state, buttons, rows.

import React, { useContext, useState } from 'react';
import { classNames } from '@ui/classNames';
import { getCommand } from '@core/commands/registry';
import { type IconName, Icon } from '@ui/components/Icon';
import { usePaletteStore } from '@ui/store';
import { PanelIdentityContext } from './panelIdentity';

interface PanelHeaderProps {
  title: string;
  count?: number;
  countLabel?: string;
  children?: React.ReactNode;
}

export function PanelHeader({ title, count, countLabel, children }: PanelHeaderProps): React.ReactElement {
  const identity = useContext(PanelIdentityContext);
  return (
    <div className="panel__header">
      <div className="panel__heading">
        <div className="panel__heading-line">
          <h2 className="panel__title">{identity?.label ?? title}</h2>
          {count !== undefined && count > 0 && (
            <span className="panel__count" role="img" aria-label={countLabel}>
              {count}
            </span>
          )}
        </div>
        {identity !== null && <p className="panel__purpose">{identity.description}</p>}
      </div>
      {children !== undefined && <div className="panel__actions">{children}</div>}
    </div>
  );
}

interface PanelEmptyProps {
  icon: IconName;
  message: string;
  hint?: string;
  compact?: boolean;
  /** Opens the palette on the command's form; hidden when the command is not registered. */
  action?: EmptyAction;
  /** Several creating commands (first is primary). */
  actions?: readonly EmptyAction[];
}

interface EmptyAction {
  label: string;
  command: string;
  /** What it does, in one line; when given, the actions are listed one per row with their explanation. */
  hint?: string;
}

export function PanelEmpty({ icon, message, hint, compact, action, actions }: PanelEmptyProps): React.ReactElement {
  const openCommand = usePaletteStore((s) => s.openCommand);
  const available = [...(action === undefined ? [] : [action]), ...(actions ?? [])].filter((a) => getCommand(a.command) !== undefined);
  const explained = available.some((a) => a.hint !== undefined);
  return (
    <div className={`panel__empty${compact === true ? ' panel__empty--compact' : ''}`}>
      <Icon name={icon} size={20} strokeWidth={1.5} />
      <p className="panel__empty-text">{message}</p>
      {hint !== undefined && <p className="panel__empty-hint">{hint}</p>}
      {available.length > 0 && (
        <div className={classNames('panel__empty-actions', explained && 'panel__empty-actions--rows')}>
          {available.map((a, index) => (
            <button
              key={a.command}
              type="button"
              className={explained ? 'panel__choice' : classNames('btn btn--sm', index === 0 ? 'btn--primary' : 'btn--ghost')}
              onClick={() => openCommand(a.command)}
            >
              {explained ? <strong>{a.label}</strong> : a.label}
              {explained && <span>{a.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface PanelSectionProps {
  title: string;
  count?: number;
  countLabel?: string;
  collapsible?: boolean;
  /** Workflow step shown before the title (1 = first). */
  step?: number;
  /** One line under the header: what the section is for. */
  hint?: string;
  testId?: string;
  /** Collapsible only: expanded until the user toggles it (default true); follows later changes until then. */
  defaultOpen?: boolean;
  /** Workflow step completed: the step badge shows a tick. */
  done?: boolean;
  /** Trailing header control (e.g. an add button); stays clickable while the section is collapsed. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

export function PanelSection({
  title,
  count,
  countLabel,
  collapsible = false,
  step,
  hint,
  testId,
  defaultOpen = true,
  done = false,
  action,
  children,
}: PanelSectionProps): React.ReactElement {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = !collapsible || (toggled ?? defaultOpen);
  const label = (
    <>
      {collapsible && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />}
      {step !== undefined && (
        <span className={classNames('panel__step', done && 'panel__step--done')} aria-label={`Step ${step}${done ? ' (done)' : ''}:`}>
          {done ? <Icon name="check" size={10} strokeWidth={3} /> : step}
        </span>
      )}
      <span className="panel__section-title">{title}</span>
      {count !== undefined && count > 0 && (
        <span className="panel__count" aria-label={countLabel}>
          {count}
        </span>
      )}
    </>
  );
  const header = collapsible ? (
    <button
      type="button"
      className="panel__section-header panel__section-header--button"
      onClick={() => setToggled(!open)}
      aria-expanded={open}
    >
      {label}
    </button>
  ) : (
    <h3 className="panel__section-header">{label}</h3>
  );
  return (
    <section className="panel__section" data-testid={testId}>
      {action === undefined ? (
        header
      ) : (
        <div className="panel__section-head">
          {header}
          <span className="panel__section-action">{action}</span>
        </div>
      )}
      {open && (
        <div className="panel__section-body">
          {hint !== undefined && <p className="panel__section-hint">{hint}</p>}
          {children}
        </div>
      )}
    </section>
  );
}

interface IconButtonProps {
  icon: IconName;
  label: string;
  title?: string;
  size?: number;
  danger?: boolean;
  className?: string;
  testId?: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export function IconButton({
  icon,
  label,
  title,
  size = 13,
  danger = false,
  className,
  testId,
  disabled,
  pressed,
  onClick,
}: IconButtonProps): React.ReactElement {
  return (
    <button
      type="button"
      className={classNames('icon-btn', danger && 'icon-btn--danger', className)}
      data-testid={testId}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      title={title ?? label}
      onClick={onClick}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

/** Nothing while `text` is empty. */
export function FormError({ text }: { text: string }): React.ReactElement | null {
  if (text === '') return null;
  return (
    <p className="panel__error" role="alert">
      {text}
    </p>
  );
}

/** Polite status (summary or validation); nothing while `text` is empty. */
export function StatusLine({ text, testId }: { text: string; testId?: string }): React.ReactElement | null {
  if (text === '') return null;
  return (
    <p className="building-summary" role="status" data-testid={testId}>
      {text}
    </p>
  );
}

interface ListRowProps {
  selected?: boolean;
  /** `aria-current`. */
  current?: boolean;
  testId?: string;
  onSelect: () => void;
  /** Defaults to the visible text. */
  label?: string;
  /** Toggle rows. */
  pressed?: boolean;
  buttonTestId?: string;
  /** Trailing row buttons. */
  actions?: React.ReactNode;
  /** Legend dot: the colour the item is drawn with on the model (ties the row to its glyph). */
  swatch?: string;
  /** Chip, `panel__row-main`, `panel__row-meta`. */
  children: React.ReactNode;
}

/** Full-width row button + optional trailing actions. */
export function ListRow({
  selected = false,
  current,
  testId,
  onSelect,
  label,
  pressed,
  buttonTestId,
  actions,
  swatch,
  children,
}: ListRowProps): React.ReactElement {
  return (
    <li
      className={classNames('panel__row', selected && 'panel__row--selected')}
      data-testid={testId}
      aria-current={current === true ? 'true' : undefined}
    >
      <button
        type="button"
        className="building-row-btn"
        aria-label={label}
        aria-pressed={pressed}
        data-testid={buttonTestId}
        onClick={onSelect}
      >
        {swatch !== undefined && <span className="panel__swatch" style={{ background: swatch }} aria-hidden="true" />}
        {children}
      </button>
      {actions !== undefined && <span className="panel__row-actions">{actions}</span>}
    </li>
  );
}

interface DeleteButtonProps {
  /** e.g. `Delete layer Walls`; tooltip unless `title`. */
  label: string;
  title?: string;
  icon?: 'trash' | 'close';
  size?: number;
  className?: string;
  testId?: string;
  disabled?: boolean;
  onDelete: () => void;
}

/** The click never reaches the row behind it. */
export function DeleteButton({
  label,
  title,
  icon = 'trash',
  size,
  className,
  testId,
  disabled,
  onDelete,
}: DeleteButtonProps): React.ReactElement {
  return (
    <IconButton
      icon={icon}
      danger
      label={label}
      title={title ?? label}
      {...(size !== undefined ? { size } : {})}
      {...(className !== undefined ? { className } : {})}
      {...(testId !== undefined ? { testId } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      onClick={(event) => {
        event.stopPropagation();
        onDelete();
      }}
    />
  );
}

export type StatusTone = 'ok' | 'warn' | 'bad' | 'info';

/** Pass / warn / fail chip: the verdict of a row or a panel, readable at a glance. */
export function StatusChip({ tone, text, testId }: { tone: StatusTone; text: string; testId?: string }): React.ReactElement {
  return (
    <span className={`panel__status panel__status--${tone}`} data-testid={testId}>
      {text}
    </span>
  );
}

export interface Kpi {
  key: string;
  label: string;
  value: string;
  /** Second line: unit context, location, limit. */
  sub?: string;
  tone?: StatusTone;
  /** Clicking the tile highlights its location on the model. */
  onClick?: () => void;
}

/** Headline numbers at the top of a panel: the few values an engineer reads first. */
export function KpiStrip({ items, label }: { items: readonly Kpi[]; label: string }): React.ReactElement | null {
  if (items.length === 0) return null;
  return (
    <div className="panel__kpis" role="group" aria-label={label}>
      {items.map((item) => {
        const className = classNames('panel__kpi', item.tone !== undefined && item.tone !== 'info' && `panel__kpi--${item.tone}`);
        const body = (
          <>
            <span className="panel__kpi-label">{item.label}</span>
            <span className="panel__kpi-value">{item.value}</span>
            {item.sub !== undefined && <span className="panel__kpi-sub">{item.sub}</span>}
          </>
        );
        return item.onClick === undefined ? (
          <div key={item.key} className={className} data-testid={`kpi-${item.key}`}>
            {body}
          </div>
        ) : (
          <button
            key={item.key}
            type="button"
            className={className}
            data-testid={`kpi-${item.key}`}
            title="Show on the model"
            onClick={item.onClick}
          >
            {body}
          </button>
        );
      })}
    </div>
  );
}

export interface PanelTab<T extends string> {
  id: T;
  label: string;
  /** Count or state badge after the label. */
  badge?: string;
  tone?: StatusTone;
}

interface PanelTabsProps<T extends string> {
  label: string;
  tabs: readonly PanelTab<T>[];
  active: T;
  /** Prefix of the tab / tabpanel ids (`<idBase>-tab-<id>`, `<idBase>-panel-<id>`). */
  idBase: string;
  onSelect: (id: T) => void;
}

/** Views of one panel (ARIA tabs, Left / Right move): cuts a long panel into screens that each fit the eye. */
export function PanelTabs<T extends string>({ label, tabs, active, idBase, onSelect }: PanelTabsProps<T>): React.ReactElement {
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    const index = tabs.findIndex((tab) => tab.id === active);
    const next = tabs[(index + step + tabs.length) % tabs.length];
    if (next === undefined) return;
    event.preventDefault();
    onSelect(next.id);
    event.currentTarget.querySelector<HTMLButtonElement>(`#${idBase}-tab-${next.id}`)?.focus();
  };
  return (
    <div className="panel__tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`${idBase}-tab-${tab.id}`}
          aria-selected={tab.id === active}
          aria-controls={`${idBase}-panel-${tab.id}`}
          tabIndex={tab.id === active ? 0 : -1}
          className={classNames('panel__tab', tab.id === active && 'panel__tab--active')}
          data-testid={`${idBase}-tab-${tab.id}`}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
          {tab.badge !== undefined && (
            <span className={classNames('panel__tab-badge', tab.tone !== undefined && `panel__tab-badge--${tab.tone}`)}>{tab.badge}</span>
          )}
        </button>
      ))}
    </div>
  );
}

export interface WorkflowStepView {
  id: string;
  label: string;
  /** done = tick, todo = number, attention = warning mark, optional = hollow. */
  status: 'done' | 'todo' | 'attention' | 'optional';
  /** Short fact under the label: a count, a size, a state. */
  detail: string;
}

interface WorkflowStripProps {
  label: string;
  steps: readonly WorkflowStepView[];
  /** The step the next action belongs to. */
  currentId: string | null;
  onSelect?: (id: string) => void;
}

/** A workflow at a glance: one cell per step, in order, each showing whether it is done and its headline fact. */
export function WorkflowStrip({ label, steps, currentId, onSelect }: WorkflowStripProps): React.ReactElement {
  return (
    <ol className="panel__workflow" aria-label={label} data-testid="workflow-strip">
      {steps.map((step, index) => (
        <li key={step.id} className="panel__workflow-cell">
          <button
            type="button"
            className={classNames(
              'panel__workflow-step',
              `panel__workflow-step--${step.status}`,
              step.id === currentId && 'panel__workflow-step--current',
            )}
            aria-current={step.id === currentId ? 'step' : undefined}
            aria-label={`Step ${index + 1}, ${step.label}: ${step.detail}`}
            data-testid={`workflow-step-${step.id}`}
            data-status={step.status}
            onClick={() => onSelect?.(step.id)}
          >
            <span className="panel__workflow-mark" aria-hidden="true">
              {step.status === 'done' ? <Icon name="check" size={10} strokeWidth={3} /> : step.status === 'attention' ? '!' : index + 1}
            </span>
            <span className="panel__workflow-label">{step.label}</span>
            <span className="panel__workflow-detail">{step.detail}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

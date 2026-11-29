// Generated param form for one registry command (ids pre-filled from the selection); destructive commands warn and
// use a danger Run. Submit parses + dispatches; Escape / Back returns to the list.

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CommandDefinition } from '@core/commands/types';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '@ui/store';
import { usePreviewStore } from '@ui/store/previewStore';
import { isPreviewable } from '@ui/preview/previewable';
import { previewNote } from '@ui/preview/previewNote';
import { usePreviewController } from '@ui/preview/usePreviewController';
import { useFootprintPreview } from '@ui/preview/useFootprintPreview';
import { useFootprintPreviewStore } from '@ui/store/footprintPreviewStore';
import { Icon } from '@ui/components/Icon';
import { commandLabel, fieldsFromSchema, initialValues, matchTypeahead, optionLabel, parseFormValues, valuesFromParams } from './paramForm';
import { visibleFields } from './fieldVisibility';
import type { FormField, FormValues } from './paramForm';

interface CommandParamFormProps {
  command: CommandDefinition<unknown>;
  onBack: () => void;
  onSubmit: (params: Record<string, unknown>) => void;
  /** Edit mode: pre-fill from these instead of the selection. */
  initialParams?: Readonly<Record<string, unknown>>;
  /** Values laid over the selection pre-fill (a toolbar shortcut that already knows the operation or the operands). */
  presetParams?: Readonly<Record<string, unknown>> | undefined;
  /** Default "Run". */
  submitLabel?: string;
  /** Default "Back to commands". */
  backLabel?: string;
  /** Last submit's refusal / result. */
  statusMessage?: string | null;
  /** Show a live ghost of the result in the viewport while the params are valid (never dispatches). */
  preview?: boolean;
}

const PLACEHOLDERS: Readonly<Record<FormField['kind'], string>> = {
  number: 'Number',
  text: '',
  enum: '',
  boolean: '',
  numberList: 'e.g. 0, 0, 10',
  textList: 'id-1, id-2',
  json: 'JSON',
};

interface FieldControlProps {
  field: FormField;
  id: string;
  value: string;
  describedBy: string;
  invalid: boolean;
  autoFocus: boolean;
  onChange: (value: string) => void;
}

const TYPEAHEAD_RESET_MS = 700;

interface TypeaheadSelectProps {
  common: React.SelectHTMLAttributes<HTMLSelectElement>;
  value: string;
  options: readonly string[];
  optional: boolean;
  onChange: (value: string) => void;
}

/** Type-to-select prefers an exact option over the first prefix match. */
function TypeaheadSelect({ common, value, options, optional, onChange }: TypeaheadSelectProps): React.ReactElement {
  const typed = useRef({ text: '', at: 0 });
  return (
    <select
      {...common}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.key === ' ') return;
        const now = Date.now();
        const text = now - typed.current.at > TYPEAHEAD_RESET_MS ? e.key : typed.current.text + e.key;
        typed.current = { text, at: now };
        // Typed text matches what the select shows: "y" picks true (Yes), "he" picks heat_steady (Heat steady).
        const labels = options.map(optionLabel);
        const match = matchTypeahead(labels, text);
        if (match === undefined) return;
        e.preventDefault();
        onChange(options[labels.indexOf(match)] ?? match);
      }}
    >
      {optional && <option value="">Default</option>}
      {options.map((option) => (
        <option key={option} value={option}>
          {optionLabel(option)}
        </option>
      ))}
    </select>
  );
}

function FieldControl({ field, id, value, describedBy, invalid, autoFocus, onChange }: FieldControlProps): React.ReactElement {
  const common = { id, 'aria-describedby': describedBy, 'aria-invalid': invalid, 'aria-required': field.required, autoFocus };
  if (field.kind === 'enum' || field.kind === 'boolean') {
    const options = field.kind === 'boolean' ? ['true', 'false'] : field.options;
    return <TypeaheadSelect common={common} value={value} options={options} optional={!field.required} onChange={onChange} />;
  }
  if (field.kind === 'json') {
    return (
      <textarea
        {...common}
        rows={3}
        spellCheck={false}
        value={value}
        placeholder={field.example === '' || field.example === 'null' ? PLACEHOLDERS.json : `JSON, e.g. ${field.example}`}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return <TextControl field={field} common={common} value={value} onChange={onChange} />;
}

/** Single-line field; a `componentId` offers the document's components (scatter_on_surface, insert_instance …) as suggestions. */
function TextControl({
  field,
  common,
  value,
  onChange,
}: Pick<FieldControlProps, 'field' | 'value' | 'onChange'> & { common: React.InputHTMLAttributes<HTMLInputElement> }): React.ReactElement {
  const components = useStore(useShallow((s) => (field.name === 'componentId' ? Object.values(s.document.components) : [])));
  const listId = `${common.id ?? field.name}-components`;
  return (
    <>
      <input
        {...common}
        list={components.length > 0 ? listId : undefined}
        type="text"
        inputMode={field.kind === 'number' ? 'decimal' : undefined}
        spellCheck={false}
        autoComplete="off"
        value={value}
        placeholder={field.required ? PLACEHOLDERS[field.kind] : 'Default'}
        onChange={(e) => onChange(e.target.value)}
      />
      {components.length > 0 && (
        <datalist id={listId}>
          {components.map((component) => (
            <option key={component.id} value={component.id}>
              {component.name}
            </option>
          ))}
        </datalist>
      )}
    </>
  );
}

/** The selection pre-fill with the preset's own values on top; fields the preset does not name keep their pre-fill. */
function withPreset(fields: readonly FormField[], values: FormValues, preset: Readonly<Record<string, unknown>> | undefined): FormValues {
  if (preset === undefined) return values;
  const named = fields.filter((field) => preset[field.name] !== undefined);
  return { ...values, ...valuesFromParams(named, preset) };
}

export function CommandParamForm({
  command,
  onBack,
  onSubmit,
  initialParams,
  presetParams,
  submitLabel = 'Run',
  backLabel = 'Back to commands',
  statusMessage = null,
  preview = false,
}: CommandParamFormProps): React.ReactElement {
  const allFields = useMemo(() => fieldsFromSchema(command.paramsSchema), [command]);
  const [values, setValues] = useState<FormValues>(() =>
    initialParams === undefined
      ? withPreset(allFields, initialValues(allFields, useStore.getState().document.selection), presetParams)
      : valuesFromParams(allFields, initialParams),
  );
  // Only the fields that apply to the chosen operation are shown, parsed and submitted (fieldVisibility).
  const fields = useMemo(() => visibleFields(command.name, allFields, values), [command.name, allFields, values]);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const baseId = useId();
  const previewQuery = command.annotations?.previewQuery;
  const footprint = previewQuery !== undefined;
  const previewing = preview && !footprint && isPreviewable(command, fields);
  const controller = usePreviewController();
  const previewOutcome = usePreviewStore((s) => s.outcome);

  const footprintState = useFootprintPreviewStore(useShallow((s) => ({ status: s.status, summary: s.summary })));
  const parsedNow = useMemo(() => parseFormValues(fields, values), [fields, values]);
  useFootprintPreview(previewQuery, parsedNow.ok ? parsedNow.params : null, preview);

  // External sync: ghost follows the typed params; invalid / incomplete params clear it.
  useEffect(() => {
    if (!previewing) return;
    const parsed = parseFormValues(fields, values);
    if (parsed.ok) controller.request(command.name, parsed.params);
    else controller.cancel();
  }, [previewing, fields, values, command.name, controller]);

  const submit = (): void => {
    const result = parseFormValues(fields, values);
    if (result.ok) {
      controller.cancel();
      onSubmit(result.params);
    } else setErrors(result.errors);
  };

  const requiredCount = fields.filter((f) => f.required).length;
  const destructive = command.annotations?.destructive === true;

  return (
    <form
      className="palette-form"
      aria-label={`${commandLabel(command.name)} parameters`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onBack();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <header className="palette-form__header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label={backLabel}>
          <Icon name="arrowLeft" size={14} />
        </button>
        <div className="palette-form__heading">
          <h3 className="palette-form__title">{commandLabel(command.name)}</h3>
          <p className="palette-form__desc" title={command.description}>
            {command.description}
          </p>
        </div>
        <code className="palette-form__tool" title="Command (CLI tool) name">
          {command.name}
        </code>
      </header>

      {destructive && (
        <p className="palette-form__warning" role="note">
          <Icon name="info" size={14} />
          This command removes document content. You can undo it afterwards.
        </p>
      )}

      {fields.length > 0 && (
        <div className="palette-form__fields">
          {fields.map((field, index) => {
            const fieldId = `${baseId}-${field.name}`;
            const helpId = `${fieldId}-help`;
            const error = errors[field.name];
            return (
              <div key={field.name} className={`palette-field${error !== undefined ? ' palette-field--invalid' : ''}`}>
                <label htmlFor={fieldId} className="palette-field__label">
                  {field.label}
                  {field.required ? (
                    <span className="palette-field__req" aria-hidden="true">
                      *
                    </span>
                  ) : (
                    <span className="palette-field__opt">optional</span>
                  )}
                </label>
                <FieldControl
                  field={field}
                  id={fieldId}
                  value={values[field.name] ?? ''}
                  describedBy={helpId}
                  invalid={error !== undefined}
                  autoFocus={index === 0}
                  onChange={(value) => {
                    setValues((prev) => ({ ...prev, [field.name]: value }));
                    if (error !== undefined) {
                      setErrors(({ [field.name]: _cleared, ...rest }) => rest);
                    }
                  }}
                />
                <p id={helpId} className="palette-field__help">
                  {error !== undefined ? <strong role="alert">{error} </strong> : null}
                  {field.description}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {previewing && previewOutcome !== null && (
        <p className={`palette-form__preview${previewNote(previewOutcome).refused ? ' palette-form__preview--refused' : ''}`} role="status">
          <strong>{previewNote(previewOutcome).label}</strong> {previewNote(previewOutcome).text}
        </p>
      )}

      {preview && footprint && footprintState.status !== 'idle' && (
        <p className={`palette-form__preview${footprintState.status === 'refused' ? ' palette-form__preview--refused' : ''}`} role="status">
          <strong>{footprintState.status === 'refused' ? 'Preview unavailable' : 'Preview'}</strong>{' '}
          {footprintState.status === 'pending' ? 'computing' : footprintState.summary}
        </p>
      )}

      {statusMessage !== null && (
        <p className="palette-form__status" role="alert">
          {statusMessage}
        </p>
      )}

      <footer className="palette-form__footer">
        <span className="palette-form__meta">
          {fields.length === 0
            ? 'No parameters.'
            : requiredCount === 0
              ? 'All parameters are optional.'
              : `${requiredCount} required · blank optional fields use defaults`}
        </span>
        <button type="submit" className={`btn ${destructive ? 'btn--destructive' : 'btn--primary'}`} autoFocus={fields.length === 0}>
          {submitLabel}
          <kbd className="kbd kbd--on-accent">Ctrl ↵</kbd>
        </button>
      </footer>
    </form>
  );
}

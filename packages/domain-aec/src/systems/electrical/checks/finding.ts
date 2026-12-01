/** A finding of `check_electrical`: stable code, severity, the ids involved, the rule it came from and the numbers used (ELC §6: each carries rule id and value). */

export interface Finding {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly ids: readonly string[];
  readonly rule?: { readonly id: string; readonly source: string; readonly grade: string };
  readonly detail: Readonly<Record<string, number | string | boolean | null>>;
}

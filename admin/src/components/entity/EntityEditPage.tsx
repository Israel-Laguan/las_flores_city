'use client';

import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import Link from 'next/link';
import { useEntityYaml } from '@/components/entity/useEntityYaml';
import { useEntityYamlSave, type DraftBase } from '@/components/entity/useEntityYamlSave';
import EntityEditForm from '@/components/entity/EntityEditForm';
import { useBreadcrumbLabel } from '@/components/BreadcrumbContext';
import type { FieldDef } from '@/components/entity/FieldDef';
import styles from './EntityEditPage.module.css';

interface EntityEditPageProps {
  type: string;
  id: string;
  schema: { safeParse: (data: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[]; message: string }> } } };
  editFields: FieldDef[];
  entityLabel: string;
  routeBase: string;
  footer?: ReactNode;
}

function SaveSuccess({ entityLabel, routeBase, id, migrated, onMigrate, saving }: { entityLabel: string; routeBase: string; id: string; migrated: boolean; onMigrate: () => void; saving: boolean }) {
  return (
    <div className={styles.successBox}>
      Saved to YAML. Run migration to sync the DB.
      {!migrated ? (
        <button type="button" onClick={onMigrate} disabled={saving} className="btn btn--secondary">
          {saving ? 'Migrating...' : 'Run Migration'}
        </button>
      ) : (
        <div className={styles.migrated}>
          Migration completed. <Link href={`/${routeBase}/${id}`} className={styles.link}>View updated {entityLabel.toLowerCase()}</Link>
        </div>
      )}
    </div>
  );
}

export default function EntityEditPage({
  type, id, schema, editFields, entityLabel, routeBase, footer,
}: EntityEditPageProps) {
  const { yaml, path, version, loading: yamlLoading, error: yamlError, refetch } = useEntityYaml(type, id);
  const { saving, error: saveError, success: saveSuccess, save, migrate, reset: resetSave } = useEntityYamlSave();

  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const baseRef = useRef<DraftBase>({ version: null });
  const [validationErrors, setValidationErrors] = useState<string[] | null>(null);
  const [migrated, setMigrated] = useState(false);

  const handleDraftChange = useCallback((next: Record<string, unknown>) => {
    setDraft(next);
    resetSave();
    setMigrated(false);
  }, [resetSave]);

  // Start over when the page shows another entity. The YAML id can't tell: districts have none.
  useEffect(() => {
    setDraft(null);
    setValidationErrors(null);
    setMigrated(false);
    resetSave();
  }, [type, id, resetSave]);

  useEffect(() => {
    if (yaml && draft === null) {
      setDraft(yaml as Record<string, unknown>);
      baseRef.current = { version };
    }
  }, [yaml, version, draft]);

  useEffect(() => {
    if (saveSuccess) {
      setValidationErrors(null);
    }
  }, [saveSuccess]);

  const handleSave = useCallback(async () => {
    if (!draft) return;
    const parsed = schema.safeParse(draft);
    if (!parsed.success) {
      const issues = parsed.error?.issues ?? [];
      setValidationErrors(issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
      return;
    }
    setValidationErrors(null);
    if (!path) {
      setValidationErrors(['(root): missing content file path; cannot save']);
      return;
    }
    const ok = await save(path, draft, baseRef.current);
    if (ok) {
      setMigrated(false);
    }
  }, [draft, path, save, schema]);

  const handleMigrate = useCallback(async () => {
    const ok = await migrate();
    if (ok) {
      setMigrated(true);
      refetch();
      resetSave();
    }
  }, [migrate, refetch, resetSave]);

  const yamlForLabel = yaml as Record<string, unknown> | undefined;
  const editLabelRaw = draft
    ? (draft.name ?? yamlForLabel?.name)
    : (yamlForLabel?.name ?? null);
  const editLabel = typeof editLabelRaw === 'string' ? editLabelRaw : null;
  useBreadcrumbLabel(id, editLabel);

  if (yamlLoading) {
    return <EditState id={id} routeBase={routeBase} entityLabel={entityLabel}><p className={styles.muted}>Loading...</p></EditState>;
  }

  if (yamlError || !yaml) {
    return <EditState id={id} routeBase={routeBase} entityLabel={entityLabel}><div className={styles.errorBox}>{yamlError || 'Not found'}</div></EditState>;
  }

  const yamlRecord = yaml as Record<string, unknown>;
  const displayTitle = draft ? String(draft.name ?? yamlRecord.name ?? id) : String(yamlRecord.name ?? id);

  return (
    <EditState id={id} routeBase={routeBase} entityLabel={entityLabel}>
      <h1>Edit {entityLabel}: {displayTitle}</h1>
      {validationErrors && (
        <div className={styles.validationErrors}>
          <strong>Validation failed:</strong>
          <ul>
            {validationErrors.map((err, idx) => <li key={idx}>{err}</li>)}
          </ul>
        </div>
      )}
      {saveError && <div className={styles.errorBox}>{saveError}</div>}
      {(saveSuccess || migrated) && (
        <SaveSuccess entityLabel={entityLabel} routeBase={routeBase} id={id} migrated={migrated} onMigrate={handleMigrate} saving={saving} />
      )}
      {draft && (
        <EntityEditForm
          fields={editFields}
          yaml={draft}
          onChange={handleDraftChange}
          onSubmit={handleSave}
          submitting={saving}
        />
      )}
      {footer}
    </EditState>
  );
}

function EditState({
  id, routeBase, entityLabel, children,
}: {
  id: string;
  routeBase: string;
  entityLabel: string;
  children: ReactNode;
}) {
  return (
    <main className={styles.main}>
      <Link href={`/${routeBase}/${id}`} className={styles.backLink}>&larr; Back to {entityLabel}</Link>
      {children}
    </main>
  );
}
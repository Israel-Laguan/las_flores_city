'use client';

import { useState } from 'react';
import { useSceneIntake } from './hooks/useSceneIntake';
import styles from './scene-intake.module.css';

const SKELETON = JSON.stringify(
  { title: 'New scene', description: 'What happens and why', scene: { slug: 'new_scene' }, dialogues: [], flags: [], overlays: [], facts: [] },
  null,
  2,
);

export default function SceneIntakePage() {
  const { result, plans, submitting, error, submit, open } = useSceneIntake();
  const [text, setText] = useState(SKELETON);

  return (
    <main className={styles.main}>
      <h1>Scene Intake</h1>
      <p className={styles.muted}>
        Submit a scene-shaped proposal (scene + dialogues, flags, overlays, facts). It is expanded into plan deltas and
        reviewed against canon. Plans with errors are saved as drafts so you can fix them.
      </p>

      <textarea
        className={styles.editor}
        aria-label="Proposal JSON"
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
      />
      <button className={styles.submit} onClick={() => void submit(text)} disabled={submitting}>
        {submitting ? 'Reviewing…' : 'Submit proposal'}
      </button>

      {error && <div className={styles.errorBox} role="alert">{error}</div>}

      {result && (
        <section aria-label="Review result">
          <h2>
            Plan {result.planId.slice(0, 8)} — {result.status}{' '}
            <span className={result.review.ok ? styles.ok : styles.bad}>{result.review.ok ? 'review passed' : 'review failed'}</span>
          </h2>
          <p className={styles.muted}>
            {result.review.counts.error} errors · {result.review.counts.warning} warnings · {result.review.counts.hint} hints ·{' '}
            {result.deltas.length} deltas
          </p>
          <ul>
            {result.deltas.map((d, i) => (
              <li key={i}>{d.op} {d.entity_type} <code>{d.entity_slug}</code></li>
            ))}
          </ul>
          {result.review.issues.length > 0 && (
            <table className={styles.table}>
              <thead><tr><th>Severity</th><th>Code</th><th>Path</th><th>Message</th></tr></thead>
              <tbody>
                {result.review.issues.map((iss, i) => (
                  <tr key={i}><td>{iss.severity}</td><td><code>{iss.code}</code></td><td>{iss.path}</td><td>{iss.message}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <h2>Recent plans</h2>
      {plans.length === 0 ? <p className={styles.muted}>No plans yet.</p> : (
        <ul>
          {plans.map((p) => (
            <li key={p.planId}>
              <button className={styles.link} onClick={() => void open(p.planId)}>{p.title ?? p.planId.slice(0, 8)}</button> — {p.status}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

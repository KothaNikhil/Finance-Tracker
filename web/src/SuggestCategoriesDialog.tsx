import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AiError, AiStoppedError, estimateWaitMs, prepareQuestions, runSuggestions,
  type AiProgress, type AiQuestion, type AiRunResult,
} from '@finance-tracker/core/ai/index';
import { getAiCandidates, getCategoryIndex, saveAiSuggestions } from '@finance-tracker/core/db/repository';
import { getDb } from '@finance-tracker/core/db/runtime';
import { getAiKey, getAiProvider, hasAiConsent, setAiConsent } from './ai-settings';
import { useReadOnly, VIEW_ONLY_HINT } from './edit-session';
import { useModalFocus } from './focus';
import { fmtCount } from './feature-utils';
import { Icon } from './shell';
import './SuggestCategoriesDialog.css';

const MS_PER_MINUTE = 60_000;

type Phase = { step: 'preview' } | { step: 'running'; progress: AiProgress } | { step: 'done'; result: AiRunResult };

const plural = (count: number, one: string, many = `${one}s`) => `${fmtCount(count)} ${count === 1 ? one : many}`;
const countRows = (questions: readonly AiQuestion[]) => questions.reduce((sum, question) => sum + question.rows.length, 0);

/** A tick box whose whole line can be pressed. Its visible text is its name. */
function TickRow({ on, onToggle, className = '', children }: { on: boolean; onToggle: () => void; className?: string; children: ReactNode }) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    onToggle();
  };
  return (
    <div className={`ai-tick ${className}`} role="checkbox" aria-checked={on} tabIndex={0} onClick={onToggle} onKeyDown={onKeyDown}>
      <span className={`cb${on ? ' is-on' : ''}`} aria-hidden="true"><Icon name="check" /></span>
      {children}
    </div>
  );
}

/** Shows exactly what will be sent, then asks the chosen provider and saves each finished batch. */
export function SuggestCategoriesDialog({ onClose, onReview }: { onClose: () => void; onReview: () => void }) {
  // Everything is fixed when the dialog opens, so what the user sees is what is sent, and where.
  const [provider] = useState(getAiProvider);
  const [opened] = useState(() => ({ db: getDb(), index: getCategoryIndex(), ...prepareQuestions(getAiCandidates()) }));
  const { questions, notSent, index } = opened;
  const [skipped, setSkipped] = useState<ReadonlySet<AiQuestion>>(new Set());
  const [accepted, setAccepted] = useState(() => hasAiConsent(provider.id));
  const [phase, setPhase] = useState<Phase>({ step: 'preview' });
  const readOnly = useReadOnly();
  const stopRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const running = phase.step === 'running';
  useModalFocus(dialogRef, running ? undefined : onClose);
  useEffect(() => () => stopRef.current?.abort(), []);
  // The pressed button disappears between steps; keep keyboard focus in the dialog.
  useEffect(() => { if (phase.step !== 'preview') dialogRef.current?.focus(); }, [phase.step]);

  const selected = useMemo(() => questions.filter((question) => !skipped.has(question)), [questions, skipped]);
  const waitMinutes = useMemo(() => Math.ceil(estimateWaitMs(selected, index, provider) / MS_PER_MINUTE), [selected, index, provider]);
  const hasKey = getAiKey(provider.id) != null;
  const needsConsent = provider.consentWarning != null && !accepted;

  const toggle = (question: AiQuestion) => setSkipped((current) => {
    const next = new Set(current);
    if (!next.delete(question)) next.add(question);
    return next;
  });
  const toggleConsent = () => {
    setAiConsent(provider.id, !accepted);
    setAccepted(!accepted);
  };

  const start = async () => {
    const stop = new AbortController();
    stopRef.current = stop;
    setPhase({ step: 'running', progress: { done: 0, total: selected.length } });
    const result = await runSuggestions({
      provider,
      apiKey: getAiKey(provider.id),
      consentGiven: hasAiConsent(provider.id),
      questions: selected,
      index,
      fetch: (url, init) => fetch(url, init),
      saveBatch: (answers) => saveAiSuggestions(opened.db, answers),
      onProgress: (progress) => setPhase({ step: 'running', progress }),
      signal: stop.signal,
    });
    setPhase({ step: 'done', result });
  };

  return (
    <div className="w-modal">
      <div className="w-dialog w-dialog--wide" role="dialog" aria-modal="true" aria-labelledby="ai-title" tabIndex={-1} ref={dialogRef}>
        <div className="w-dialog__head">
          <span className="w-dialog__icon"><Icon name="auto_awesome" /></span>
          <div className="col gap-1">
            <span id="ai-title" className="t-heading">Suggest categories</span>
            {phase.step === 'preview' && <span className="t-small muted">
              {questions.length === 0
                ? 'For transactions your rules could not sort.'
                : <>This will be sent to <b>{provider.id === 'gemini' ? 'Gemini free (Google)' : provider.name}</b>, with your category names. Amounts, dates and accounts are not sent.</>}
            </span>}
          </div>
        </div>

        {phase.step === 'preview' && <>
          {questions.length > 0 && !hasKey && (
            <div className="banner banner--wrap banner--review"><Icon name="key" />
              <div className="banner__copy t-small">Add your {provider.name} key in settings first.</div>
              <Link className="banner__action" to="/settings?section=ai">Open settings</Link></div>
          )}
          {questions.length > 0 && provider.consentWarning && (
            <div className="banner banner--wrap banner--review"><Icon name="warning" />
              <div className="banner__copy t-small col gap-1">
                <span>{provider.consentWarning}</span>
                <TickRow on={accepted} onToggle={toggleConsent}><b>I understand</b></TickRow>
              </div></div>
          )}
          {questions.length > 0 ? (
            <div className="ai-list">
              <TickRow on={skipped.size === 0} className="ai-list__head" onToggle={() => setSkipped(skipped.size === 0 ? new Set(questions) : new Set())}>
                <span className="t-label">Send all</span>
                <span className="t-caption muted ai-list__count">{fmtCount(selected.length)} of {plural(questions.length, 'line')} · {plural(countRows(selected), 'transaction')}</span>
              </TickRow>
              <div className="ai-list__rows" role="group" aria-label="Text to send">
                {questions.map((question, position) => (
                  <TickRow key={position} on={!skipped.has(question)} onToggle={() => toggle(question)}>
                    <span className="ai-list__text t-small">
                      {question.payee && <span>{question.payee}</span>}
                      {question.note && <span className={question.payee ? 'muted' : undefined}><span className="sr-only">Note: </span>{question.note}</span>}
                    </span>
                    <span className="t-caption muted ai-list__meta">{question.direction === 'in' ? 'Money in' : 'Money out'}{question.rows.length > 1 && ` · ${plural(question.rows.length, 'transaction')}`}</span>
                  </TickRow>
                ))}
              </div>
            </div>
          ) : <p className="t-small" style={{ margin: 0 }}>There is nothing to send right now.</p>}
          <div className="col gap-1 t-caption muted">
            {questions.length > 0 && <span>UPI IDs, phone numbers and long numbers are already removed. Untick a line if you see anything else private.</span>}
            {notSent > 0 && <span>{plural(notSent, 'transaction')} left out, because there is no useful text to send. Names of people are not sent when the statement shows it is a person.</span>}
            {waitMinutes > 0 && <span>This takes about {plural(waitMinutes, 'minute')}, to stay inside the free limits. Keep this tab open.</span>}
          </div>
          <div className="w-dialog__actions">
            <button type="button" className="btn" onClick={onClose}>{questions.length ? 'Cancel' : 'Close'}</button>
            {questions.length > 0 && <button
              type="button" className="btn btn--primary"
              disabled={readOnly || !hasKey || needsConsent || selected.length === 0}
              title={readOnly ? VIEW_ONLY_HINT : undefined}
              onClick={() => void start()}
            >Send to {provider.name}</button>}
          </div>
        </>}

        {phase.step === 'running' && <>
          <div className="col gap-2">
            <span className="t-small" role="status">Asking {provider.name}: {fmtCount(phase.progress.done)} of {plural(phase.progress.total, 'line')} done.</span>
            <div className="bar-track" role="progressbar" aria-label="Lines done" aria-valuemin={0} aria-valuemax={phase.progress.total} aria-valuenow={phase.progress.done}>
              <div className="bar-fill" style={{ width: `${(phase.progress.done / phase.progress.total) * 100}%` }} />
            </div>
            <span className="t-caption muted">Finished suggestions are saved as you go. There are short waits to stay inside the free limits.</span>
          </div>
          <div className="w-dialog__actions"><button type="button" className="btn" onClick={() => stopRef.current?.abort()}>Stop</button></div>
        </>}

        {phase.step === 'done' && <>
          <RunSummary result={phase.result} notSent={notSent + countRows([...skipped])} />
          <div className="w-dialog__actions">
            <button type="button" className="btn" onClick={onClose}>Close</button>
            {phase.result.suggested > 0 && <button type="button" className="btn btn--primary" onClick={onReview}>Review suggestions</button>}
          </div>
        </>}
      </div>
    </div>
  );
}

function RunSummary({ result, notSent }: { result: AiRunResult; notSent: number }) {
  const { error } = result;
  const stopped = error instanceof AiStoppedError;
  const lines = [
    [result.suggested, 'got a suggestion. Check them under Needs review.'],
    [result.unsure, 'left alone, because the AI was not sure.'],
    [result.changed, 'left alone, because they changed meanwhile.'],
    [result.notReached, 'not reached. You can run this again later.'],
    [notSent, 'not sent.'],
  ] as const;
  return (
    <>
      {error && !stopped && (
        <div className="banner banner--wrap banner--danger" role="alert"><Icon name="error" />
          <div className="banner__copy t-small">{error.message}</div>
          {error instanceof AiError && <Link className="banner__action" to="/settings?section=ai">Open settings</Link>}
        </div>
      )}
      <div className="col gap-1 t-small" role="status">
        <b>{stopped ? 'Stopped.' : error ? 'Finished suggestions are kept.' : 'Done.'}</b>
        {lines.filter(([count]) => count > 0).map(([count, text]) => <span key={text}>{plural(count, 'transaction')} {text}</span>)}
      </div>
    </>
  );
}

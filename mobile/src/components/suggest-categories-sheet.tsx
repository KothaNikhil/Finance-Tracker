/**
 * AI category suggestions. Shows exactly what will be sent, then asks the chosen provider and saves
 * each finished batch. Mount it only while it is open: everything is fixed when it opens, so what
 * the user sees is what is sent, and where.
 */

import { useKeepAwake } from 'expo-keep-awake';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomSheet } from '@/components/bottom-sheet';
import { Button } from '@/components/button';
import { FeedbackBanner } from '@/components/feedback-banner';
import { ThemedText } from '@/components/themed-text';
import { ViewOnlyHint } from '@/components/view-only-hint';
import { Opacity, Radius, Spacing, TouchTarget } from '@/constants/theme';
import { TextRole } from '@/constants/typography';
import {
  AiError,
  AiStoppedError,
  aiRecipient,
  countRows,
  describeRun,
  estimateWaitMs,
  plural,
  prepareQuestions,
  runSuggestions,
  type AiProgress,
  type AiQuestion,
  type AiRunResult,
} from '@/core/ai';
import { getDb } from '@/core/db/runtime';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useTheme } from '@/hooks/use-theme';
import { getAiKey, getAiProvider, hasAiConsent, setAiConsent } from '@/services/ai-settings';
import { getAiCandidates, getCategoryIndex, saveAiSuggestions } from '@/services/db/repository';
import { useViewOnly } from '@/services/drive/edit-session';

const MS_PER_MINUTE = 60_000;
const PREVIEW_HEIGHT = 0.88;

type Phase =
  | { step: 'preview' }
  | { step: 'running'; progress: AiProgress }
  | { step: 'done'; result: AiRunResult };

export interface SuggestCategoriesSheetProps {
  onClose: () => void;
  onReview: () => void;
  onOpenSettings: () => void;
}

export function SuggestCategoriesSheet({ onClose, onReview, onOpenSettings }: SuggestCategoriesSheetProps) {
  const [provider] = useState(getAiProvider);
  const [apiKey] = useState(() => getAiKey(provider.id));
  const [opened] = useState(() => ({
    db: getDb(),
    index: getCategoryIndex(),
    ...prepareQuestions(getAiCandidates()),
  }));
  const { questions, notSent, index } = opened;
  const [skipped, setSkipped] = useState<ReadonlySet<AiQuestion>>(new Set());
  const [accepted, setAccepted] = useState(() => hasAiConsent(provider.id));
  const [phase, setPhase] = useState<Phase>({ step: 'preview' });
  const { run: saveConsent } = useBusyAction('Could not save your choice');
  const viewOnly = useViewOnly();
  const stopRef = useRef<AbortController | null>(null);
  useEffect(() => () => stopRef.current?.abort(), []);

  const selected = useMemo(() => questions.filter((question) => !skipped.has(question)), [questions, skipped]);
  const waitMinutes = useMemo(
    () => Math.ceil(estimateWaitMs(selected, index, provider) / MS_PER_MINUTE),
    [selected, index, provider],
  );
  const needsConsent = provider.consentWarning != null && !accepted;
  const hasQuestions = questions.length > 0;
  const running = phase.step === 'running';

  const toggle = (question: AiQuestion) =>
    setSkipped((current) => {
      const next = new Set(current);
      if (!next.delete(question)) next.add(question);
      return next;
    });
  const toggleConsent = () =>
    void saveConsent(() => {
      setAiConsent(provider.id, !accepted);
      setAccepted(!accepted);
    });

  const start = async () => {
    const stop = new AbortController();
    stopRef.current = stop;
    setPhase({ step: 'running', progress: { done: 0, total: selected.length } });
    const result = await runSuggestions({
      provider,
      apiKey,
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

  const previewTop = (
    <View style={styles.section}>
      <ThemedText type="small" themeColor="textSecondary">
        This will be sent to <ThemedText type="smallEmphasis">{aiRecipient(provider)}</ThemedText>, with your category
        names. Amounts, dates and accounts are not sent.
      </ThemedText>
      {apiKey == null ? (
        <FeedbackBanner
          wrap
          tone="review"
          title={`Add your ${provider.name} key in settings first.`}
          actionLabel="Open settings"
          onAction={onOpenSettings}
        />
      ) : null}
      {provider.consentWarning ? (
        <>
          <FeedbackBanner wrap tone="review" title="Before you send" message={provider.consentWarning} />
          <TickRow on={accepted} onToggle={toggleConsent} label="I understand">
            <ThemedText type="smallEmphasis">I understand</ThemedText>
          </TickRow>
        </>
      ) : null}
      <TickRow
        on={skipped.size === 0}
        onToggle={() => setSkipped(skipped.size === 0 ? new Set(questions) : new Set())}
        label="Send all"
      >
        <ThemedText type={TextRole.rowTitle}>Send all</ThemedText>
        <ThemedText type="caption" themeColor="textSecondary">
          {selected.length} of {plural(questions.length, 'line')} · {plural(countRows(selected), 'transaction')}
        </ThemedText>
      </TickRow>
    </View>
  );

  const previewNotes = (
    <View style={styles.notes}>
      <ThemedText type="caption" themeColor="textSecondary">
        UPI IDs, phone numbers and long numbers are already removed. Untick a line if you see anything else private.
      </ThemedText>
      <LeftOutNote count={notSent} />
      {waitMinutes > 0 ? (
        <ThemedText type="caption" themeColor="textSecondary">
          This takes about {plural(waitMinutes, 'minute')}, to stay inside the free limits. Keep the app open.
        </ThemedText>
      ) : null}
    </View>
  );

  return (
    <BottomSheet
      visible
      onClose={onClose}
      dismissible={!running}
      heightFraction={phase.step === 'preview' && hasQuestions ? PREVIEW_HEIGHT : undefined}
    >
      <SafeAreaView edges={['bottom']} style={styles.body}>
        <ThemedText type={TextRole.sheetTitle} accessibilityRole="header" style={styles.title}>
          Suggest categories
        </ThemedText>

        {phase.step === 'preview' && hasQuestions ? (
          <>
            <FlatList
              data={questions}
              extraData={skipped}
              keyExtractor={(_, position) => String(position)}
              renderItem={({ item }) => (
                <QuestionRow question={item} on={!skipped.has(item)} onToggle={() => toggle(item)} />
              )}
              ListHeaderComponent={previewTop}
              ListFooterComponent={previewNotes}
              style={styles.list}
            />
            <View style={styles.actions}>
              <Button label="Cancel" onPress={onClose} style={styles.action} />
              <Button
                label={`Send to ${provider.name}`}
                variant="primary"
                onPress={() => void start()}
                disabled={viewOnly || apiKey == null || needsConsent || selected.length === 0}
                style={styles.action}
              />
            </View>
            {viewOnly ? <ViewOnlyHint /> : null}
          </>
        ) : null}

        {phase.step === 'preview' && !hasQuestions ? (
          <>
            <ThemedText type="small">There is nothing to send right now.</ThemedText>
            <LeftOutNote count={notSent} />
            <Button label="Close" onPress={onClose} />
          </>
        ) : null}

        {phase.step === 'running' ? (
          <>
            <KeepScreenOn />
            <RunProgress progress={phase.progress} providerName={provider.name} />
            <Button label="Stop" onPress={() => stopRef.current?.abort()} />
          </>
        ) : null}

        {phase.step === 'done' ? (
          <>
            <RunSummary
              result={phase.result}
              notSent={notSent + countRows([...skipped])}
              onOpenSettings={onOpenSettings}
            />
            <View style={styles.actions}>
              <Button label="Close" onPress={onClose} style={styles.action} />
              {phase.result.suggested > 0 ? (
                <Button label="Review suggestions" variant="primary" onPress={onReview} style={styles.action} />
              ) : null}
            </View>
          </>
        ) : null}
      </SafeAreaView>
    </BottomSheet>
  );
}

/** A sleeping screen pauses the app, and with app lock on that ends the run. Best effort only. */
function KeepScreenOn() {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  return null;
}

function LeftOutNote({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <ThemedText type="caption" themeColor="textSecondary">
      {plural(count, 'transaction')} left out, because there is no useful text to send. Names of people are not sent
      when the statement shows it is a person.
    </ThemedText>
  );
}

function TickRow({
  on,
  onToggle,
  label,
  children,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      style={({ pressed }) => [styles.row, { opacity: pressed ? Opacity.pressed : 1 }]}
    >
      <View
        style={[
          styles.checkbox,
          {
            borderColor: on ? theme.accent : theme.borderStrong,
            backgroundColor: on ? theme.accent : 'transparent',
          },
        ]}
      >
        <ThemedText type="caption" style={{ color: on ? theme.onAccent : 'transparent' }}>
          ✓
        </ThemedText>
      </View>
      <View style={styles.rowCopy}>{children}</View>
    </Pressable>
  );
}

/** One line to send. The text is never shortened, because the user must see all of it. */
function QuestionRow({ question, on, onToggle }: { question: AiQuestion; on: boolean; onToggle: () => void }) {
  const { payee, note, rows } = question;
  const details = [
    question.direction === 'in' ? 'Money in' : 'Money out',
    rows.length > 1 ? plural(rows.length, 'transaction') : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const label = [payee, note ? `Note: ${note}` : null, details].filter(Boolean).join(', ');
  return (
    <TickRow on={on} onToggle={onToggle} label={label}>
      {payee ? <ThemedText type="small">{payee}</ThemedText> : null}
      {note ? (
        <ThemedText type="small" themeColor={payee ? 'textSecondary' : undefined}>
          {note}
        </ThemedText>
      ) : null}
      <ThemedText type={TextRole.rowSecondary} themeColor="textSecondary">
        {details}
      </ThemedText>
    </TickRow>
  );
}

function RunProgress({ progress, providerName }: { progress: AiProgress; providerName: string }) {
  const theme = useTheme();
  const { done, total } = progress;
  return (
    <View style={styles.section}>
      <ThemedText type="small" accessibilityLiveRegion="polite">
        Asking {providerName}: {done} of {plural(total, 'line')} done.
      </ThemedText>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Lines done"
        accessibilityValue={{ min: 0, max: total, now: done }}
        style={[styles.track, { backgroundColor: theme.backgroundSelected }]}
      >
        <View style={[styles.fill, { backgroundColor: theme.accent, width: `${(done / total) * 100}%` }]} />
      </View>
      <ThemedText type="caption" themeColor="textSecondary">
        Finished suggestions are saved as you go. Keep the app open, because leaving it can stop the run.
      </ThemedText>
    </View>
  );
}

function RunSummary({
  result,
  notSent,
  onOpenSettings,
}: {
  result: AiRunResult;
  notSent: number;
  onOpenSettings: () => void;
}) {
  const { error } = result;
  const { heading, lines } = describeRun(result, notSent);
  const canFixInSettings = error instanceof AiError;
  return (
    <View style={styles.section}>
      {error && !(error instanceof AiStoppedError) ? (
        <FeedbackBanner
          wrap
          tone="danger"
          title={error.message}
          actionLabel={canFixInSettings ? 'Open settings' : undefined}
          onAction={canFixInSettings ? onOpenSettings : undefined}
        />
      ) : null}
      <View accessibilityLiveRegion="polite">
        <ThemedText type="smallEmphasis">{heading}</ThemedText>
        {lines.map((line) => (
          <ThemedText key={line} type="small">
            {line}
          </ThemedText>
        ))}
      </View>
    </View>
  );
}

const CHECKBOX_SIZE = 18;
const TRACK_HEIGHT = 6;

const styles = StyleSheet.create({
  // Fills a fixed-height sheet, and takes its content height otherwise.
  body: { flexShrink: 1, flexGrow: 1, minHeight: 0, gap: Spacing.two, paddingBottom: Spacing.two },
  title: { marginTop: Spacing.one },
  list: { flex: 1 },
  section: { gap: Spacing.two },
  notes: { gap: Spacing.one, paddingVertical: Spacing.two },
  actions: { flexDirection: 'row', gap: Spacing.two },
  action: { flex: 1 },
  row: {
    minHeight: TouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.one,
  },
  rowCopy: { flex: 1, minWidth: 0 },
  checkbox: {
    width: CHECKBOX_SIZE,
    height: CHECKBOX_SIZE,
    borderRadius: Radius.xs,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  track: { height: TRACK_HEIGHT, borderRadius: TRACK_HEIGHT / 2, overflow: 'hidden' },
  fill: { height: '100%' },
});

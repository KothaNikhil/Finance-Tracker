import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { FeedbackBanner } from '@/components/feedback-banner';
import { SegmentedControl } from '@/components/segmented-control';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  CARD_CREDIT_LABELS,
  cardPaymentDestinationLabel,
  findCardOption,
  type cardActivityOptions,
  type CardCreditLabel,
} from '@/core/analytics/card-activity';

const CREDIT_OPTIONS = CARD_CREDIT_LABELS.map((label) => ({ value: label, label }));
const UNKNOWN_CARD = 'Unknown card';

const CARD_CREDIT_COUNTING_HELP =
  'All three labels lower net spending in the same way. You don’t need to choose a purchase.';
const LOAN_LINKED_CREDIT_HELP =
  'This credit is part of a loan, so the loan decides how much of it counts. The label does not change totals.';

export function CardCreditEditor({
  label,
  viewOnly,
  saving,
  loanLinked,
  onSave,
}: {
  label: CardCreditLabel;
  viewOnly: boolean;
  saving: boolean;
  loanLinked: boolean;
  onSave: (label: CardCreditLabel) => void;
}) {
  const [draft, setDraft] = useState<{ saved: CardCreditLabel; next: CardCreditLabel } | null>(null);
  if (draft && (draft.saved !== label || viewOnly)) setDraft(null);
  const value = draft?.saved === label && !viewOnly ? draft.next : label;
  const changed = value !== label;

  return (
    <View style={styles.group}>
      <SegmentedControl
        accessibilityLabel="Card credit label"
        options={CREDIT_OPTIONS}
        value={value}
        onChange={(next) => setDraft({ saved: label, next })}
        disabled={viewOnly || saving}
      />
      <ThemedText type="small" themeColor="textSecondary">
        {loanLinked ? LOAN_LINKED_CREDIT_HELP : CARD_CREDIT_COUNTING_HELP}
      </ThemedText>
      {viewOnly ? null : (
        <View style={styles.chips}>
          <Button
            label="Save label"
            variant="primary"
            size="small"
            disabled={!changed}
            loading={saving}
            onPress={() => onSave(value)}
          />
          {changed ? (
            <Button label="Cancel" size="small" disabled={saving} onPress={() => setDraft(null)} />
          ) : null}
        </View>
      )}
    </View>
  );
}

export function CardPaymentDestinationEditor({
  destination,
  cards,
  viewOnly,
  saving,
  unavailable,
  onRetry,
  onChange,
}: {
  destination: string | null;
  cards: ReturnType<typeof cardActivityOptions>;
  viewOnly: boolean;
  saving: boolean;
  unavailable: boolean;
  onRetry: () => void;
  onChange: (key: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const currentLabel = cardPaymentDestinationLabel(destination, cards) ?? UNKNOWN_CARD;
  if (viewOnly) return <ThemedText type="small">{currentLabel}</ThemedText>;
  const selectedKey = findCardOption(destination, cards)?.key ?? destination;
  const select = (key: string | null) => {
    if (key !== selectedKey) onChange(key);
    setExpanded(false);
  };
  return (
    <View style={styles.group}>
      {unavailable ? (
        <FeedbackBanner tone="review" title="Couldn’t load cards" actionLabel="Try again" onAction={onRetry} />
      ) : null}
      <Button
        size="small"
        label={currentLabel}
        accessibilityLabel={`Destination card: ${currentLabel}`}
        accessibilityHint={expanded ? 'Hides destination choices' : 'Shows destination choices'}
        onPress={() => setExpanded(!expanded)}
        loading={saving}
        disabled={unavailable}
        style={styles.start}
      />
      {expanded && !unavailable ? (
        <View style={styles.chips}>
          <Chip label={UNKNOWN_CARD} selected={destination == null} onPress={() => select(null)} />
          {cards.map((card) => (
            <Chip
              key={card.key}
              label={card.label}
              selected={card.key === selectedKey}
              onPress={() => select(card.key)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  start: { alignSelf: 'flex-start' },
});

import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomSheet } from '@/components/bottom-sheet';
import { Button } from '@/components/button';
import { reconcileCardBill, summarizeCardStatementActivity } from '@/components/card-bill-model';
import { Card } from '@/components/card';
import { Skeleton } from '@/components/skeleton';
import { ThemedText } from '@/components/themed-text';
import { TxnRow } from '@/components/txn-row';
import { Spacing } from '@/constants/theme';
import type { ImportRow, TransactionRow } from '@/core/db/schema';
import { formatINR } from '@/core/domain/money';
import { useTheme } from '@/hooks/use-theme';

const PREVIEW_ITEM_COUNT = 6;

export function CardBillSheet({
  visible,
  statement,
  items,
  paymentPaise,
  loading,
  error,
  onRetry,
  onPressItem,
  onClose,
}: {
  visible: boolean;
  statement: ImportRow | null;
  items: TransactionRow[];
  /** The bank payment that was linked to this statement. */
  paymentPaise: number;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onPressItem: (txnId: number) => void;
  onClose: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const summary = summarizeCardStatementActivity(items);
  const activity = summary.items;
  const shown = showAll ? activity : activity.slice(0, PREVIEW_ITEM_COUNT);
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SafeAreaView edges={['bottom']} style={styles.safeArea}>
        <View style={styles.header}>
          <ThemedText type="heading" accessibilityRole="header" style={styles.title}>
            Linked card statement
          </ThemedText>
          <Button label="Close" size="small" variant="ghost" onPress={onClose} />
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
          {statement ? (
            <View>
              <ThemedText type="label" selectable>
                {statement.sourceLabel.trim() || `Import batch #${statement.id}`}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {[statement.cardLast4 && `Card ending ${statement.cardLast4}`, statement.statementMonth]
                  .filter(Boolean).join(' · ') || 'Imported card statement'}
              </ThemedText>
            </View>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">The linked statement is not available.</ThemedText>
          )}
          <Reconciliation duePaise={statement?.totalDuePaise ?? null} paymentPaise={paymentPaise} />
          <ThemedText type="small" themeColor="textSecondary">
            This old link is kept for reference. Payments don’t count as spending or income.
          </ThemedText>
          <ThemedText type="overline" themeColor="textSecondary">STATEMENT ITEMS</ThemedText>
          {!error && !loading && activity.length > 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              {summary.purchaseCount} purchase{summary.purchaseCount === 1 ? '' : 's'} · {summary.creditCount} credit
              {summary.creditCount === 1 ? '' : 's'} · Itemised net {formatINR(summary.netPaise)}
            </ThemedText>
          ) : null}
          {error ? (
            <Button label="Couldn’t load items. Try again" onPress={onRetry} />
          ) : loading ? (
            <Skeleton width="100%" height={44} />
          ) : activity.length > 0 ? (
            shown.map((item) => (
              <TxnRow key={item.id} txn={item} categoryLabel={null} onPress={onPressItem} variant="activity" />
            ))
          ) : (
            <ThemedText type="small" themeColor="textSecondary">No statement items are available.</ThemedText>
          )}
          {!error && !loading && activity.length > PREVIEW_ITEM_COUNT ? (
            <Button
              label={showAll ? 'Show fewer statement items' : `View all ${activity.length} statement items`}
              size="small"
              onPress={() => setShowAll(!showAll)}
            />
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </BottomSheet>
  );
}

function Reconciliation({ duePaise, paymentPaise }: { duePaise: number | null; paymentPaise: number }) {
  const theme = useTheme();
  const { differencePaise, matched } = reconcileCardBill(duePaise, paymentPaise);
  const values = [
    { label: 'Statement due', value: duePaise == null ? 'Unavailable' : formatINR(duePaise) },
    { label: 'Linked payment', value: formatINR(paymentPaise) },
    { label: 'Difference', value: formatDifference(differencePaise) },
  ];
  return (
    <Card padding="small">
      <View style={styles.values}>
        {values.map(({ label, value }) => (
          <View key={label} style={styles.value}>
            <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>{label}</ThemedText>
            <ThemedText type="stat" numberOfLines={1} adjustsFontSizeToFit>{value}</ThemedText>
          </View>
        ))}
      </View>
      <ThemedText type="smallEmphasis" style={{ color: matched ? theme.income : theme.review }}>
        {reconciliationStatus(differencePaise)}
      </ThemedText>
    </Card>
  );
}

function formatDifference(differencePaise: number | null): string {
  if (differencePaise == null) return '—';
  const sign = differencePaise === 0 ? '' : differencePaise > 0 ? '+' : '−';
  return `${sign}${formatINR(Math.abs(differencePaise))}`;
}

function reconciliationStatus(differencePaise: number | null): string {
  if (differencePaise == null) return 'Statement due is unavailable';
  if (differencePaise === 0) return 'Payment matches statement due';
  const gap = formatINR(Math.abs(differencePaise));
  return differencePaise > 0 ? `Payment is ${gap} above the statement due` : `Payment is ${gap} below the statement due`;
}

const styles = StyleSheet.create({
  values: { flexDirection: 'row', gap: Spacing.two, marginBottom: Spacing.one },
  value: { flex: 1, minWidth: 0 },
  safeArea: { flexShrink: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  title: { flex: 1 },
  scroll: { flexShrink: 1 },
  body: { paddingVertical: Spacing.two, gap: Spacing.one },
});

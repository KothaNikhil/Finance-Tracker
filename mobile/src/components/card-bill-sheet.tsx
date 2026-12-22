import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomSheet } from '@/components/bottom-sheet';
import { Button } from '@/components/button';
import { Skeleton } from '@/components/skeleton';
import { ThemedText } from '@/components/themed-text';
import { TxnRow } from '@/components/txn-row';
import { Spacing } from '@/constants/theme';
import { activityDirection } from '@/core/analytics/card-activity';
import type { ImportRow, TransactionRow } from '@/core/db/schema';

const PREVIEW_ITEM_COUNT = 6;

export function CardBillSheet({
  visible,
  statement,
  items,
  loading,
  error,
  onRetry,
  onPressItem,
  onClose,
}: {
  visible: boolean;
  statement: ImportRow | null;
  items: TransactionRow[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onPressItem: (txnId: number) => void;
  onClose: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  // The old link is kept as a reference. Payment entries are not statement purchases or credits.
  const activity = items.filter((item) => activityDirection(item) !== 'self');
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
          ) : null}
          <ThemedText type="small" themeColor="textSecondary">
            This old link is kept for reference. Payments don’t count as spending or income.
          </ThemedText>
          <ThemedText type="overline" themeColor="textSecondary">STATEMENT ITEMS</ThemedText>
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

const styles = StyleSheet.create({
  safeArea: { flexShrink: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  title: { flex: 1 },
  scroll: { flexShrink: 1 },
  body: { paddingVertical: Spacing.two, gap: Spacing.one },
});

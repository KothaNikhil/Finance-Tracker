import { StyleSheet } from 'react-native';

import { Card } from '@/components/card';
import { InfoDisclosure } from '@/components/info-disclosure';
import { Skeleton } from '@/components/skeleton';
import { StatStrip, StatTile } from '@/components/stat-tile';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { formatINR } from '@/core/domain/money';
import { useTheme } from '@/hooks/use-theme';

export const ACTIVITY_TOTALS_NOTE =
  'Self-transfers, including card payments, and lending principal are excluded. Refunds offset spending.';
const CARD_TOTALS_NOTE = 'Received includes refunds and cashback. Transfers don’t count in either total.';

export interface ActivitySummaryProps {
  loading: boolean;
  spentPaise: number;
  receivedPaise: number;
  cardView?: boolean;
}

/**
 * Spent and received for the active Activity filter. The matching transaction count lives in the
 * list heading right below, so it is deliberately absent here.
 */
export function ActivitySummary({ loading, spentPaise, receivedPaise, cardView = false }: ActivitySummaryProps) {
  const theme = useTheme();
  const totals = loading ? (
    <Skeleton width="72%" height={30} />
  ) : (
    <StatStrip>
      <StatTile variant="column" label="Spent" value={formatINR(spentPaise)} color={theme.spend} />
      <StatTile variant="column" label="Received" value={formatINR(receivedPaise)} color={theme.income} />
    </StatStrip>
  );

  return (
    <Card padding="small">
      {cardView ? (
        <>
          {totals}
          <ThemedText type="caption" themeColor="textSecondary" style={styles.cardNote}>
            {CARD_TOTALS_NOTE}
          </ThemedText>
        </>
      ) : (
        <InfoDisclosure label="How Activity totals are counted" text={ACTIVITY_TOTALS_NOTE}>
          {totals}
        </InfoDisclosure>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  cardNote: { marginTop: Spacing.one },
});

import { useMemo } from 'react';

import { cardActivityOptions } from '@/core/analytics/card-activity';
import { useLiveQuery } from '@/hooks/use-live-query';
import { getDb } from '@/services/db/database';
import { cardAccountNamesQuery } from '@/services/db/queries/cards';

export function useCardActivityOptions() {
  const { data, error, retry } = useLiveQuery(cardAccountNamesQuery(getDb()));
  const options = useMemo(() => cardActivityOptions(data.map((row) => row.accountName)), [data]);
  return { options, error, retry };
}

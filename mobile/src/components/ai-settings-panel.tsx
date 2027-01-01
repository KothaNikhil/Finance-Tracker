/** Settings › AI suggestions: pick a provider and keep one key for each, on this phone only. */

import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { ExternalLink } from '@/components/external-link';
import { FeedbackBanner } from '@/components/feedback-banner';
import { SegmentedControl } from '@/components/segmented-control';
import { TextField } from '@/components/text-field';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { TextRole } from '@/constants/typography';
import {
  AI_PROVIDERS,
  AI_PROVIDER_IDS,
  GROQ_DATA_CONTROLS_URL,
  type AiProvider,
  type AiProviderId,
} from '@/core/ai/providers';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useTheme } from '@/hooks/use-theme';
import { deleteAiKey, getAiKeyHint, getAiProvider, saveAiKey, setAiProvider } from '@/services/ai-settings';

const PROVIDER_OPTIONS = AI_PROVIDER_IDS.map((id) => ({ value: id, label: AI_PROVIDERS[id].label }));

export function AiSettingsPanel() {
  const [providerId, setProviderId] = useState<AiProviderId>(() => getAiProvider().id);
  const { run } = useBusyAction('Could not change the provider');
  const provider = AI_PROVIDERS[providerId];

  const choose = (id: AiProviderId) =>
    void run(() => {
      setAiProvider(id);
      setProviderId(id);
    });

  return (
    <>
      <Card padding="small" style={styles.card}>
        <ThemedText type={TextRole.fieldLabel}>Provider</ThemedText>
        <SegmentedControl
          options={PROVIDER_OPTIONS}
          value={providerId}
          onChange={choose}
          accessibilityLabel="AI provider"
        />
        <ThemedText type="caption" themeColor="textSecondary">
          The app never switches provider by itself, even when a limit is reached.
        </ThemedText>
        {providerId === 'groq' ? (
          <>
            <FeedbackBanner
              wrap
              title="Turn on Zero Data Retention"
              message="Then Groq does not keep what you send. You do this once, on Groq’s website."
            />
            <PanelLink url={GROQ_DATA_CONTROLS_URL} label="Open Groq’s Data Controls settings" />
          </>
        ) : null}
        {provider.consentWarning ? (
          <FeedbackBanner wrap tone="review" title="Before you use Gemini free" message={provider.consentWarning} />
        ) : null}
      </Card>

      <Card padding="small" style={styles.card}>
        {AI_PROVIDER_IDS.map((id) => (
          <AiKeyField key={id} provider={AI_PROVIDERS[id]} />
        ))}
        <ThemedText type="caption" themeColor="textSecondary">
          Keys are saved on this phone only, never in Google Drive or backups. Signing out deletes them.
        </ThemedText>
      </Card>
    </>
  );
}

function PanelLink({ url, label }: { url: string; label: string }) {
  const theme = useTheme();
  return (
    <ExternalLink href={url as `https://${string}`} style={styles.link} accessibilityRole="link">
      <ThemedText type="smallEmphasis" style={{ color: theme.accent }}>
        {label}
      </ThemedText>
    </ExternalLink>
  );
}

function AiKeyField({ provider }: { provider: AiProvider }) {
  const [hint, setHint] = useState(() => getAiKeyHint(provider.id));
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string>();
  const { busy, run } = useBusyAction(`Could not delete the ${provider.name} key`);

  const save = () => {
    try {
      saveAiKey(provider.id, draft);
      setDraft('');
      setError(undefined);
      setHint(getAiKeyHint(provider.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const remove = () =>
    void run(async () => {
      await deleteAiKey(provider.id);
      setHint(null);
    });

  if (hint) {
    return (
      <View style={styles.saved}>
        <View style={styles.savedCopy}>
          <ThemedText type={TextRole.fieldLabel}>{provider.name} key</ThemedText>
          <ThemedText type="small" themeColor="textSecondary" accessibilityLiveRegion="polite">
            Key saved, ends in {hint}
          </ThemedText>
        </View>
        <Button
          label="Delete"
          accessibilityLabel={`Delete ${provider.name} key`}
          variant="danger"
          size="small"
          onPress={remove}
          loading={busy}
        />
      </View>
    );
  }

  return (
    <View style={styles.field}>
      <TextField
        label={`${provider.name} key`}
        placeholder={`Paste your ${provider.name} key`}
        value={draft}
        onChangeText={(text) => {
          setDraft(text);
          setError(undefined);
        }}
        onSubmitEditing={save}
        error={error}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        trailing={
          <Button
            label="Save"
            accessibilityLabel={`Save ${provider.name} key`}
            variant="primary"
            size="small"
            onPress={save}
            disabled={!draft.trim()}
          />
        }
      />
      <PanelLink url={provider.keyUrl} label={`Create a free ${provider.name} key`} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: Spacing.two },
  field: { gap: Spacing.half },
  link: { paddingVertical: Spacing.two, paddingHorizontal: Spacing.half },
  saved: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  savedCopy: { flex: 1, minWidth: 0 },
});

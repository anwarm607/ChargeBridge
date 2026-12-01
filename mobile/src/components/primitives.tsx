import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { colors, spacing, toneColors, type Tone } from './theme';

export function Card({ title, children, style }: { title?: string; children: ReactNode; style?: ViewStyle }) {
  return (
    <View style={[styles.card, style]}>
      {title ? <Text style={styles.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

export function Pill({ label, tone }: { label: string; tone: Tone }) {
  const toneStyle = toneColors[tone];
  return (
    <View style={[styles.pill, { backgroundColor: toneStyle.background }]}>
      <View style={[styles.dot, { backgroundColor: toneStyle.foreground }]} />
      <Text style={[styles.pillText, { color: toneStyle.foreground }]}>{label}</Text>
    </View>
  );
}

export function Row({ label, value, tone, testID }: { label: string; value: string; tone?: Tone; testID?: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text testID={testID} style={[styles.rowValue, tone ? { color: toneColors[tone].foreground } : null]} selectable>
        {value}
      </Text>
    </View>
  );
}

export function Banner({ tone, title, children }: { tone: Tone; title: string; children?: ReactNode }) {
  const toneStyle = toneColors[tone];
  return (
    <View style={[styles.banner, { backgroundColor: toneStyle.background, borderColor: toneStyle.foreground }]}>
      <Text style={[styles.bannerTitle, { color: toneStyle.foreground }]}>{title}</Text>
      {children ? <Text style={[styles.bannerBody, { color: toneStyle.foreground }]}>{children}</Text> : null}
    </View>
  );
}

const BUTTON_BACKGROUND = { primary: colors.primary, danger: colors.danger, ghost: 'transparent' } as const;

export function Button({
  title,
  onPress,
  disabled,
  busy,
  variant = 'primary',
  hint,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: 'primary' | 'danger' | 'ghost';
  hint?: string | null;
}) {
  const isDisabled = disabled || busy;
  const background = isDisabled ? colors.disabled : BUTTON_BACKGROUND[variant];
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !!isDisabled }}
        disabled={isDisabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: background, opacity: pressed ? 0.85 : 1 },
          variant === 'ghost' && {
            borderWidth: 1,
            borderColor: isDisabled ? colors.disabled : colors.primary,
          },
        ]}
      >
        {busy ? <ActivityIndicator color={colors.primaryText} /> : null}
        <Text style={[styles.buttonText, variant === 'ghost' && { color: isDisabled ? colors.muted : colors.primary }]}>
          {title}
        </Text>
      </Pressable>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: 14,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    gap: 6,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pillText: { fontSize: 14, fontWeight: '700' },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: 2,
  },
  rowLabel: { fontSize: 15, color: colors.muted, flexShrink: 0 },
  rowValue: {
    fontSize: 15,
    color: colors.text,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  banner: { borderWidth: 1, borderRadius: 12, padding: spacing.md, gap: 2 },
  bannerTitle: { fontSize: 15, fontWeight: '700' },
  bannerBody: { fontSize: 14, lineHeight: 20 },
  button: {
    minHeight: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  buttonText: { color: colors.primaryText, fontSize: 17, fontWeight: '700' },
  hint: { fontSize: 13, color: colors.muted, marginTop: 6, textAlign: 'center' },
});

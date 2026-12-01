import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import type { Tone } from "../logic";
import { c, s, toneColors } from "./theme";

export function Card({
  title,
  children,
  style,
}: {
  title?: string;
  children: ReactNode;
  style?: ViewStyle;
}) {
  return (
    <View style={[st.card, style]}>
      {title ? <Text style={st.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

export function Pill({ label, tone }: { label: string; tone: Tone }) {
  const t = toneColors[tone];
  return (
    <View style={[st.pill, { backgroundColor: t.bg }]}>
      <View style={[st.dot, { backgroundColor: t.fg }]} />
      <Text style={[st.pillText, { color: t.fg }]}>{label}</Text>
    </View>
  );
}

export function Row({
  label,
  value,
  tone,
  testID,
}: {
  label: string;
  value: string;
  tone?: Tone;
  testID?: string;
}) {
  return (
    <View style={st.row}>
      <Text style={st.rowLabel}>{label}</Text>
      <Text
        testID={testID}
        style={[st.rowValue, tone ? { color: toneColors[tone].fg } : null]}
        selectable
      >
        {value}
      </Text>
    </View>
  );
}

export function Banner({
  tone,
  title,
  children,
}: {
  tone: Tone;
  title: string;
  children?: ReactNode;
}) {
  const t = toneColors[tone];
  return (
    <View style={[st.banner, { backgroundColor: t.bg, borderColor: t.fg }]}>
      <Text style={[st.bannerTitle, { color: t.fg }]}>{title}</Text>
      {children ? (
        <Text style={[st.bannerBody, { color: t.fg }]}>{children}</Text>
      ) : null}
    </View>
  );
}

export function Button({
  title,
  onPress,
  disabled,
  busy,
  variant = "primary",
  hint,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: "primary" | "danger" | "ghost";
  hint?: string | null;
}) {
  const off = disabled || busy;
  const bg = off
    ? c.disabled
    : variant === "danger"
      ? c.red
      : variant === "ghost"
        ? "transparent"
        : c.primary;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !!off }}
        disabled={off}
        onPress={onPress}
        style={({ pressed }) => [
          st.btn,
          { backgroundColor: bg, opacity: pressed ? 0.85 : 1 },
          variant === "ghost" && {
            borderWidth: 1,
            borderColor: off ? c.disabled : c.primary,
          },
        ]}
      >
        {busy ? <ActivityIndicator color={c.primaryText} /> : null}
        <Text
          style={[
            st.btnText,
            variant === "ghost" && { color: off ? c.muted : c.primary },
          ]}
        >
          {title}
        </Text>
      </Pressable>
      {hint ? <Text style={st.hint}>{hint}</Text> : null}
    </View>
  );
}

const st = StyleSheet.create({
  card: {
    backgroundColor: c.card,
    borderRadius: 14,
    padding: s.lg,
    borderWidth: 1,
    borderColor: c.border,
    gap: s.sm,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: c.muted,
    textTransform: "uppercase",
    letterSpacing: 0.6,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    gap: 6,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pillText: { fontSize: 14, fontWeight: "700" },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: s.md,
    paddingVertical: 2,
  },
  rowLabel: { fontSize: 15, color: c.muted, flexShrink: 0 },
  rowValue: {
    fontSize: 15,
    color: c.text,
    fontWeight: "600",
    flexShrink: 1,
    textAlign: "right",
  },
  banner: { borderWidth: 1, borderRadius: 12, padding: s.md, gap: 2 },
  bannerTitle: { fontSize: 15, fontWeight: "700" },
  bannerBody: { fontSize: 14, lineHeight: 20 },
  btn: {
    minHeight: 52,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: s.sm,
    paddingHorizontal: s.lg,
  },
  btnText: { color: c.primaryText, fontSize: 17, fontWeight: "700" },
  hint: { fontSize: 13, color: c.muted, marginTop: 6, textAlign: "center" },
});

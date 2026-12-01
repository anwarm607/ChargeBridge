import type { ReactNode } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { spacing } from './theme';

/** The scrolling page layout shared by all screens. */
export function Screen({ children }: { children: ReactNode }) {
  return <ScrollView contentContainerStyle={styles.page}>{children}</ScrollView>;
}

const styles = StyleSheet.create({
  page: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
});

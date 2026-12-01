import { StyleSheet } from 'react-native';
import { colors } from './theme';

/** The few text styles that several screens share. */
export const typography = StyleSheet.create({
  hint: { fontSize: 15, color: colors.muted, lineHeight: 21 },
  note: { fontSize: 13, color: colors.muted, lineHeight: 18 },
  warning: { fontSize: 13, color: colors.warning, lineHeight: 18 },
});

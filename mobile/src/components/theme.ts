export type Tone = 'ok' | 'warn' | 'bad' | 'neutral';

export const colors = {
  background: '#F4F7F6',
  card: '#FFFFFF',
  text: '#0F1B17',
  muted: '#5B6B65',
  border: '#E1E8E5',
  primary: '#0B6B3A',
  primaryText: '#FFFFFF',
  success: '#15803D',
  successBackground: '#DCFCE7',
  warning: '#B45309',
  warningBackground: '#FEF3C7',
  danger: '#B91C1C',
  dangerBackground: '#FEE2E2',
  neutral: '#475569',
  neutralBackground: '#E8EEF1',
  disabled: '#C5CFCB',
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };

/** Foreground and background colors for each tone. */
export const toneColors = {
  ok: { foreground: colors.success, background: colors.successBackground },
  warn: { foreground: colors.warning, background: colors.warningBackground },
  bad: { foreground: colors.danger, background: colors.dangerBackground },
  neutral: { foreground: colors.neutral, background: colors.neutralBackground },
} as const;

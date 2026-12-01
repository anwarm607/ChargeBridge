export const c = {
  bg: "#F4F7F6",
  card: "#FFFFFF",
  text: "#0F1B17",
  muted: "#5B6B65",
  border: "#E1E8E5",
  primary: "#0B6B3A",
  primaryText: "#FFFFFF",
  green: "#15803D",
  greenBg: "#DCFCE7",
  amber: "#B45309",
  amberBg: "#FEF3C7",
  red: "#B91C1C",
  redBg: "#FEE2E2",
  slate: "#475569",
  slateBg: "#E8EEF1",
  disabled: "#C5CFCB",
};
export const s = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };
export const toneColors = {
  ok: { fg: c.green, bg: c.greenBg },
  warn: { fg: c.amber, bg: c.amberBg },
  bad: { fg: c.red, bg: c.redBg },
  neutral: { fg: c.slate, bg: c.slateBg },
} as const;

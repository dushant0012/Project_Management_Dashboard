export const cssVar = (name: string) => `rgb(var(--${name}))`;

export const themeColors = {
  background: cssVar("background"),
  surface: cssVar("surface"),
  surfaceSecondary: cssVar("surface-secondary"),
  surfaceHover: cssVar("surface-hover"),
  border: cssVar("border"),
  borderLight: cssVar("border-light"),
  text: cssVar("text-primary"),
  textSecondary: cssVar("text-secondary"),
  textMuted: cssVar("text-muted"),
  primary: cssVar("primary"),
  primaryHover: cssVar("primary-hover"),
  chartGrid: cssVar("chart-grid"),
  chartAxis: cssVar("chart-axis"),
  chartTooltip: cssVar("chart-tooltip"),
} as const;

export const chartTheme = {
  gridStroke: themeColors.chartGrid,
  axisStroke: themeColors.chartAxis,
  tick: {
    fill: themeColors.chartAxis,
    fontSize: 10,
  },
  tooltipContentStyle: {
    background: themeColors.chartTooltip,
    border: `1px solid ${themeColors.borderLight}`,
    color: themeColors.text,
    borderRadius: 8,
    fontSize: 11,
    boxShadow: "var(--shadow)",
  },
  tooltipLabelStyle: {
    color: themeColors.textSecondary,
    fontSize: 10,
  },
  legendStyle: {
    color: themeColors.textSecondary,
    fontSize: 10,
  },
} as const;

export const themeMetaColor = {
  dark: "#0b0d11",
  light: "#f8f9fa",
} as const;

export const SMARTSTOCK_THEME = {
  colors: {
    bgDark: '#0F241D',
    surfacePrimary: '#0B3B2E',
    surfaceCard: '#134E3D',
    surfaceInput: '#1E3A30',
    border: '#2A4A3E',
    cream: '#FDF6E9',
    muted: '#8AA99B',
    white: '#FFFFFF',
    accentAmber: '#F59E0B',
    accentGreen: '#10B981',
    danger: '#EF4444',
    dangerDark: '#7F1D1D',
  },
  radii: {
    sm: 8,
    md: 12,
    lg: 16,
    pill: 20,
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 14,
    lg: 20,
  },
  typography: {
    title: { fontSize: 22, fontWeight: '800' as const },
    section: { fontSize: 16, fontWeight: '800' as const },
    label: { fontSize: 11, fontWeight: '700' as const, letterSpacing: 0.5 },
    body: { fontSize: 14, lineHeight: 20 },
  },
};

export default SMARTSTOCK_THEME;

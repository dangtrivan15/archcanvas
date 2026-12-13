export interface ThemeTokens {
  // UI tokens
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  muted: string;
  mutedForeground: string;
  border: string;
  input: string;
  ring: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  warning: string;
  warningForeground: string;
  warningBorder: string;
  success: string;
  successForeground: string;
  successBorder: string;
  info: string;
  infoForeground: string;
  infoBorder: string;
  // Canvas tokens
  nodeBg: string;
  nodeBorder: string;
  nodeShadow: string;
  nodeSelectedBorder: string;
  nodeSelectedRing: string;
  nodeRefBg: string;
  nodeRefBorder: string;
  edgeSync: string;
  edgeAsync: string;
  edgeDefault: string;
  canvasDot: string;
  // Zone frame tokens (zoneFrame.css)
  frameStrong: string;
  frameFaint: string;
  frameLabel: string;
  // Namespace tint tokens (bg + border per built-in namespace)
  nsComputeBg: string;
  nsComputeBorder: string;
  nsDataBg: string;
  nsDataBorder: string;
  nsMessagingBg: string;
  nsMessagingBorder: string;
  nsNetworkBg: string;
  nsNetworkBorder: string;
  nsClientBg: string;
  nsClientBorder: string;
  nsIntegrationBg: string;
  nsIntegrationBorder: string;
  nsSecurityBg: string;
  nsSecurityBorder: string;
  nsObservabilityBg: string;
  nsObservabilityBorder: string;
  nsAiBg: string;
  nsAiBorder: string;
  // Diff overlay tokens
  diffAddedBg: string;
  diffAddedBorder: string;
  diffAddedRing: string;
  diffRemovedBg: string;
  diffRemovedBorder: string;
  diffRemovedRing: string;
  diffModifiedBg: string;
  diffModifiedBorder: string;
  diffModifiedRing: string;
}

export interface ThemePalette {
  id: string;
  name: string;
  light: ThemeTokens;
  dark: ThemeTokens;
}

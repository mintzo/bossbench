import { z } from 'zod';
import classic from './themes/classic.json';
import midnight from './themes/midnight.json';
import evergreen from './themes/evergreen.json';
import sandstone from './themes/sandstone.json';

const color = z.string().regex(/^#[a-f\d]{6}$/i, 'Use a six-digit hex color such as #3156dc.');
const themeSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Use up to 64 lowercase letters, digits, or hyphens.'),
  name: z.string().trim().min(1).max(80),
  scheme: z.enum(['light', 'dark']),
  colors: z.strictObject({
    canvas: color, surface: color, ink: color, muted: color, border: color,
    accent: color, 'on-accent': color, sidebar: color, 'sidebar-text': color,
    'sidebar-muted': color, success: color, warning: color, danger: color, violet: color,
  }).partial(),
});

export type Theme = z.infer<typeof themeSchema>;
export type Scheme = Theme['scheme'];
export type Mode = Scheme | 'system';
export interface Appearance {
  mode: Mode;
  light: string;
  dark: string;
  custom: Theme[];
}

export const builtInThemes = [classic, evergreen, sandstone, midnight].map(theme => themeSchema.parse(theme));
export const defaultAppearance: Appearance = { mode: 'system', light: classic.id, dark: midnight.id, custom: [] };
export const appearanceKey = 'bossbench.appearance.v1';

export function parseTheme(json: string): Theme {
  let data: unknown;
  try { data = JSON.parse(json); } catch { throw new Error('The file must contain valid JSON.'); }
  const result = themeSchema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`${issue.path.join('.') || 'Theme'} — ${issue.message}`);
  }
  return result.data;
}

export function themesForScheme(appearance: Appearance, scheme: Scheme) {
  const themes = new Map<string, Theme>();
  for (const theme of [...builtInThemes, ...appearance.custom]) {
    if (theme.scheme === scheme) themes.set(theme.id, theme);
  }
  return Array.from(themes.values());
}

export function resolveTheme(appearance: Appearance, scheme: Scheme) {
  const base = scheme === 'dark' ? midnight : classic;
  const theme = themesForScheme(appearance, scheme).find(item => item.id === appearance[scheme]);
  return { ...(theme ?? base), colors: { ...base.colors, ...theme?.colors } };
}

export function usesClassicColors(scheme: Scheme, colors: typeof classic.colors) {
  return scheme === 'light' && (Object.keys(classic.colors) as (keyof typeof colors)[])
    .every(key => colors[key].toLowerCase() === classic.colors[key]);
}

export function addTheme(appearance: Appearance, theme: Theme): Appearance {
  const existing = appearance.custom.find(item => item.id === theme.id);
  const next = { ...appearance, mode: theme.scheme, [theme.scheme]: theme.id,
    custom: [...appearance.custom.filter(item => item.id !== theme.id), theme] };
  if (existing && existing.scheme !== theme.scheme && appearance[existing.scheme] === theme.id) {
    next[existing.scheme] = defaultAppearance[existing.scheme];
  }
  return next;
}

export function readAppearance(): Appearance {
  try {
    const stored = z.object({
      mode: z.enum(['system', 'light', 'dark']), light: z.string(), dark: z.string(), custom: z.array(themeSchema),
    }).parse(JSON.parse(window.localStorage.getItem(appearanceKey) ?? 'null'));
    return stored;
  } catch { return defaultAppearance; }
}

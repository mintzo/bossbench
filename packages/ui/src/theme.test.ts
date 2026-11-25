import { describe, expect, it } from 'vitest';
import { addTheme, builtInThemes, defaultAppearance, parseTheme, resolveTheme, themesForScheme, usesClassicColors } from './theme';

const ocean = parseTheme('{"id":"ocean","name":"Ocean","scheme":"dark","colors":{"accent":"#87dbed"}}');

describe('workspace themes', () => {
  it('resolves every bundled palette against its own scheme', () => {
    for (const theme of builtInThemes) {
      const resolved = resolveTheme({ ...defaultAppearance, [theme.scheme]: theme.id }, theme.scheme);
      expect(resolved.id).toBe(theme.id);
      expect(resolved.colors).toMatchObject(theme.colors);
      expect(Object.keys(resolved.colors).sort()).toEqual(Object.keys(resolveTheme(defaultAppearance, 'light').colors).sort());
    }
  });

  it('preserves the original shades in a copy of Classic and honors edited colors', () => {
    const classic = resolveTheme(defaultAppearance, 'light');
    const copy = addTheme(defaultAppearance, parseTheme(JSON.stringify({ ...classic, id: 'my-classic' })));
    expect(usesClassicColors('light', resolveTheme(copy, 'light').colors)).toBe(true);
    const edited = addTheme(copy, { ...copy.custom[0], id: 'classic', colors: { accent: '#008181' } });
    expect(usesClassicColors('light', resolveTheme(edited, 'light').colors)).toBe(false);
    expect(usesClassicColors('dark', classic.colors)).toBe(false);
  });

  it('imports partial palettes, updates existing IDs, and preserves the other selection', () => {
    const previous = { ...defaultAppearance, light: 'sandstone' };
    const added = addTheme(previous, ocean);
    expect(added.mode).toBe('dark');
    expect(resolveTheme(added, 'dark').colors).toEqual({ ...resolveTheme(previous, 'dark').colors, ...ocean.colors });
    const updated = addTheme(added, { ...ocean, name: 'Ocean II' });
    expect(updated.custom).toHaveLength(1);
    expect(resolveTheme(updated, 'dark').name).toBe('Ocean II');
    expect(resolveTheme(updated, 'light').id).toBe('sandstone');
    const moved = addTheme(updated, { ...ocean, scheme: 'light' });
    expect(resolveTheme(moved, 'light').id).toBe('ocean');
    expect(resolveTheme(moved, 'dark').id).toBe('midnight');
  });

  it('applies an edited sample file without showing duplicate choices', () => {
    const updated = addTheme(defaultAppearance, { ...ocean, id: 'midnight' });
    expect(resolveTheme(updated, 'dark').colors.accent).toBe(ocean.colors.accent);
    expect(themesForScheme(updated, 'dark').filter(theme => theme.id === 'midnight')).toHaveLength(1);
  });

  it('rejects invalid JSON, arbitrary CSS, and unknown keys', () => {
    expect(() => parseTheme('{')).toThrow(/valid JSON/);
    for (const colors of [{ canvas: 'url(https://example.com)' }, { accent: '#12345' }, { typo: '#fffaaa' }]) {
      expect(() => parseTheme(JSON.stringify({ ...ocean, colors }))).toThrow();
    }
  });
});

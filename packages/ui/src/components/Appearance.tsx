import React, { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { addTheme, appearanceKey, parseTheme, readAppearance, resolveTheme, themesForScheme, usesClassicColors, type Appearance } from '../theme';
import { Modal } from './primitives';

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function subscribeToScheme(listener: () => void) {
  systemDark.addEventListener('change', listener);
  return () => systemDark.removeEventListener('change', listener);
}
const getSystemDark = () => systemDark.matches;

export function useAppearance() {
  const [appearance, setAppearance] = useState(readAppearance);
  const prefersDark = useSyncExternalStore(subscribeToScheme, getSystemDark);
  const scheme = appearance.mode === 'system' ? (prefersDark ? 'dark' : 'light') : appearance.mode;
  const active = useMemo(() => resolveTheme(appearance, scheme), [appearance, scheme]);
  const [storageError, setStorageError] = useState('');

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute('data-classic-colors', usesClassicColors(scheme, active.colors));
    root.style.colorScheme = scheme;
    root.dataset.colorScheme = scheme;
    for (const [key, value] of Object.entries(active.colors)) root.style.setProperty(`--${key}`, value);
  }, [active, scheme]);

  function update(next: Appearance) {
    setAppearance(next);
    try {
      window.localStorage.setItem(appearanceKey, JSON.stringify(next));
      setStorageError('');
    } catch {
      setStorageError('This change applies for this session. Local storage is unavailable or full.');
    }
  }
  return { appearance, scheme, active, update, storageError };
}

export function AppearancePanel({ settings, onClose }: { settings: ReturnType<typeof useAppearance>; onClose: () => void }) {
  const { appearance, scheme, active, update, storageError } = settings;
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const themes = themesForScheme(appearance, scheme);
  const isBuiltIn = !appearance.custom.some(theme => theme.scheme === scheme && theme.id === active.id);
  const template = isBuiltIn ? { ...active, id: `my-${active.id}`, name: `My ${active.name}` } : active;
  async function importFile(file: File) {
    try {
      const theme = parseTheme(await file.text());
      update(addTheme(appearance, theme));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to read the theme file.');
    }
  }
  return <Modal title="Appearance" onClose={onClose}>
    <div className="modal-body appearance-panel">
      <fieldset><legend>Color mode</legend>
        <div className="appearance-modes">
          {(['system', 'light', 'dark'] as const).map(mode => <label key={mode}>
            <input type="radio" name="appearance-mode" checked={appearance.mode === mode}
              onChange={() => update({ ...appearance, mode })}/>
            {mode[0].toUpperCase() + mode.slice(1)}
          </label>)}
        </div>
      </fieldset>
      <label>{scheme === 'dark' ? 'Dark theme' : 'Light theme'}
        <select value={active.id} onChange={event => update({ ...appearance, [scheme]: event.target.value })}>
          {themes.map(theme => <option value={theme.id} key={theme.id}>{theme.name}</option>)}
        </select>
      </label>
      <div className="appearance-files">
        <p>Save a copy of the current theme, edit its colors, then import the JSON file. Import it again to update it.</p>
        <div>
          <button className="secondary-button" onClick={() => fileInput.current?.click()}>Import theme JSON</button>
          <input ref={fileInput} type="file" accept=".json,application/json" aria-label="Theme JSON file" hidden
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void importFile(file);
            }}/>
          <a className="text-button" download={`${template.id}.json`}
            href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(template, null, 2) + '\n')}`}>Save theme JSON</a>
        </div>
      </div>
      {error && <p className="appearance-error" role="alert">{error}</p>}
      {storageError && <p className="appearance-error" role="alert">{storageError}</p>}
    </div>
  </Modal>;
}

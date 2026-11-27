import React, { useEffect, useRef, useState } from 'react';
import type { ProjectView, Task } from '../../../contracts/src/index';
import { bossFileMention } from '../../../domain/src/boss-context';
import { bossDraftMessage, editBossDraft, insertBossMention, type BossDraft } from '../boss-draft';
import { providerNames } from '../model';
import { Icon } from './primitives';

type ReferenceKind = 'task' | 'worker' | 'project' | 'file' | 'decision';
interface ReferenceOption { kind: ReferenceKind; value: string; title: string; detail: string }
const kinds: ReferenceKind[] = ['task', 'worker', 'project', 'file', 'decision'];
const placeholders = { task: 'Search tasks…', worker: 'Search worker runs…', project: 'Search this project…', file: 'Enter a repository-relative path…', decision: 'Search decisions…' };

export function bossMentions(project: ProjectView): ReferenceOption[] {
  const options: ReferenceOption[] = [{ kind: 'project', value: '@project', title: project.name, detail: 'Project context' }];
  const files = new Set<string>();
  for (const task of project.tasks) {
    options.push({ kind: 'task', value: `@task:${task.id}`, title: task.title, detail: task.id });
    for (const run of task.runs) {
      if (run.role === 'worker') options.push({ kind: 'worker', value: `@worker:${run.id}`, title: `${providerNames[run.configuration.provider]} · ${task.title}`, detail: `${run.status} · ${run.id}` });
    }
    if (task.intervention) options.push({ kind: 'decision', value: `@decision:${task.intervention.id}`, title: task.intervention.prompt, detail: task.title });
    task.answers.forEach((answer, i) => options.push({ kind: 'decision', value: `@decision:${task.id}/${i + 1}`, title: answer.question, detail: answer.answer }));
    for (const artifact of task.result?.artifacts ?? []) files.add(artifact.path);
  }
  for (const task of project.archives ?? []) {
    task.answers?.forEach((answer, i) => options.push({ kind: 'decision', value: `@decision:${task.id}/${i + 1}`, title: answer.question, detail: answer.answer }));
  }
  for (const path of files) options.push(fileOption(path));
  return options;
}

function fileOption(path: string): ReferenceOption {
  return { kind: 'file', value: bossFileMention(path), title: path, detail: 'Project file' };
}

export function mentionAtCursor(text: string, end: number) {
  const match = text.slice(0, end).match(/(?:^|\s)([@#])([^\s"']*)$/);
  if (!match) return;
  const [prefix, ...tail] = match[2].split(':');
  const kind = kinds.find(value => value === prefix.toLowerCase());
  return { start: end - match[2].length - 1, end, kind, query: kind ? tail.join(':') : match[2] };
}

interface Props {
  review?: boolean; project: ProjectView; task?: Task; decision?: boolean; active: boolean; busy: boolean; unavailable?: string;
  draft: BossDraft; onChange: (draft: BossDraft) => void; onSend: (message: string) => Promise<boolean>;
  findFiles?: (query: string) => Promise<string[]>;
  onSettings: () => void; onOpenTask: (id: string) => void; input: React.RefObject<HTMLTextAreaElement | null>;
}
export function BossComposer({ review, project, task, decision, active, busy, unavailable, draft, onChange, onSend, onSettings, onOpenTask, input, findFiles }: Props) {
  const [picker, setPicker] = useState<'manual' | 'inline'>();
  const [category, setCategory] = useState<ReferenceKind>('task');
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [sending, setSending] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  const options = React.useMemo(() => picker ? bossMentions(project) : [], [project, picker]);
  const range = mentionAtCursor(draft.text, cursor);
  const selectedKind = picker === 'manual' ? category : range?.kind;
  const term = (picker === 'manual' ? query : range?.query || '').trim();
  const [trackedFiles, setTrackedFiles] = useState<{ term: string; paths: string[] }>();
  useEffect(() => {
    if (!picker || !findFiles || selectedKind !== 'file') return;
    let current = true;
    const timer = window.setTimeout(() => {
      void findFiles(term).then(paths => {
        if (current) setTrackedFiles({ term, paths });
      }).catch(() => { if (current) setTrackedFiles(undefined); });
    }, 120);
    return () => { current = false; window.clearTimeout(timer); };
  }, [findFiles, picker, selectedKind, term]);
  const files = selectedKind === 'file' && trackedFiles?.term === term ? trackedFiles.paths.filter(path => !options.some(option => option.kind === 'file' && option.title === path)).map(fileOption) : [];
  const shown = [...files, ...options].filter(item => (!selectedKind || item.kind === selectedKind) && [item.title, item.value, item.detail].some(value => value.toLowerCase().includes(term.toLowerCase()))).slice(0, 12);
  if (selectedKind === 'file' && term && !/["\u0000-\u001f]/.test(term) && !shown.some(item => item.title === term)) shown.push(fileOption(term));
  const open = picker === 'manual' || (picker === 'inline' && !!range && !draft.mentions.some(item => item.start === range.start));
  const message = bossDraftMessage(draft);
  const disabled = busy || sending || active || !!unavailable || !message.trim() || message.length > 20_000;
  useEffect(() => { if (picker === 'manual') search.current?.focus(); }, [picker]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !composer.current?.contains(event.target)) setPicker(undefined); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function insert(option: ReferenceOption) {
    const field = input.current;
    const start = picker === 'inline' && range ? range.start : field?.selectionStart ?? draft.text.length;
    const end = picker === 'inline' && range ? range.end : field?.selectionEnd ?? start;
    const updated = insertBossMention(draft, start, end, option);
    if (updated.text.length > 20_000 || bossDraftMessage(updated).length > 20_000) return;
    const caret = end + updated.text.length - draft.text.length;
    onChange(updated); setPicker(undefined); setQuery('');
    requestAnimationFrame(() => { field?.focus(); field?.setSelectionRange(caret, caret); });
  }
  function navigate(event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === 'Escape') { event.preventDefault(); setPicker(undefined); input.current?.focus(); return true; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); setHighlight(i => (i + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1)); return true;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (shown[highlight]) insert(shown[highlight]);
      return true;
    }
    return false;
  }
  async function send() {
    if (disabled) return;
    setSending(true); setPicker(undefined);
    try { await onSend(message.trim()); }
    finally { setSending(false); }
  }

  return <form className="chat-composer" ref={composer} onSubmit={e => { e.preventDefault(); void send(); }}>
    {unavailable && <div className="chat-readiness"><Icon name="alert" size={15}/><span>{unavailable} <button type="button" className="text-button" onClick={onSettings}>Open settings</button></span></div>}
    {open && <div className="boss-picker" aria-label="Context picker">
      {picker === 'manual' && <><div className="boss-picker-kinds" role="group" aria-label="Reference type">{kinds.map(kind => <button type="button" key={kind} aria-pressed={kind === category} onClick={() => { setCategory(kind); setQuery(''); setHighlight(0); search.current?.focus(); }}>{kind}</button>)}</div>
        <input ref={search} placeholder={placeholders[category]} aria-label="Search context" value={query} onChange={e => { setQuery(e.target.value); setHighlight(0); }} onKeyDown={navigate}/></>}
      <div className="boss-picker-list" id="boss-references" role="listbox" aria-label="Matching references">
        {shown.map((option, index) => <button type="button" role="option" id={`boss-reference-${index}`} aria-selected={index === highlight} key={option.value} onMouseEnter={() => setHighlight(index)} onClick={() => insert(option)}>
          <span className="boss-ref-kind">{option.kind}</span><span><strong>{option.title}</strong><small>{option.detail}</small></span>
        </button>)}
        {!shown.length && <p>{selectedKind === 'file' ? 'Enter a relative path to attach a file.' : 'No matching references.'}</p>}
      </div>
    </div>}
    <div className="boss-input-box">
      {task && <button type="button" className="boss-context-chip" title={task.id} onClick={() => onOpenTask(task.id)}><Icon name="grid" size={12}/><span>{task.title}</span></button>}
      <label htmlFor="boss-message" className="sr-only">Message Boss</label>
      <textarea id="boss-message" rows={2} ref={input} value={draft.text} maxLength={20_000}
        aria-controls={open ? 'boss-references' : undefined} aria-activedescendant={open && shown.length ? `boss-reference-${highlight}` : undefined}
        placeholder={review ? 'Ask anything about this revision…' : decision ? 'Discuss this decision with Boss…' : task ? 'Ask Boss about this task…' : 'Ask Boss anything, or give an instruction…'}
        onSelect={event => setCursor(event.currentTarget.selectionStart)}
        onChange={event => { const value = event.target.value, end = event.target.selectionStart; onChange(editBossDraft(draft, value, end)); setCursor(end); setHighlight(0); setPicker(mentionAtCursor(value, end) ? 'inline' : undefined); }}
        onKeyDown={event => { if (navigate(event)) return; if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}/>
      <div className="chat-composer-footer">
        <button type="button" className="boss-add-context" aria-expanded={open} onClick={() => { setPicker(picker === 'manual' ? undefined : 'manual'); setQuery(''); setHighlight(0); }}><span aria-hidden="true">@</span> Add context</button>
        <button type="submit" className="boss-send" disabled={disabled} title="Enter to send · Shift + Enter for a new line">Send <Icon name="arrow" size={14}/></button>
      </div>
    </div>
  </form>;
}

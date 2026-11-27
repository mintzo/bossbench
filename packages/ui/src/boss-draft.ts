interface DraftMention {
  start: number;
  end: number;
  value: string;
}

export interface BossDraft {
  text: string;
  mentions: DraftMention[];
}

export const emptyBossDraft: BossDraft = { text: '', mentions: [] };

function replaceRange(draft: BossDraft, start: number, end: number, text: string, mention?: DraftMention): BossDraft {
  const shift = text.length - (end - start);
  return {
    text: draft.text.slice(0, start) + text + draft.text.slice(end),
    mentions: [
      ...draft.mentions.filter(item => item.end <= start),
      ...(mention ? [mention] : []),
      ...draft.mentions.filter(item => item.start >= end).map(item => ({ ...item, start: item.start + shift, end: item.end + shift })),
    ],
  };
}

export function insertBossMention(draft: BossDraft, start: number, end: number, option: { title: string; value: string }): BossDraft {
  const space = start && !/\s/u.test(draft.text[start - 1]) ? ' ' : '';
  const label = '@' + option.title.replace(/\r\n?/g, '\n');
  const labelStart = start + space.length;
  return replaceRange(draft, start, end, space + label + ' ', {
    start: labelStart, end: labelStart + label.length, value: option.value,
  });
}

export function editBossDraft(draft: BossDraft, text: string, caret: number): BossDraft {
  if (text === draft.text) return draft;
  if (!draft.mentions.length) return { text, mentions: [] };
  // Anchor the unchanged suffix at the caret so deleting one of two identical names keeps the other reference.
  let oldEnd = draft.text.length;
  let newEnd = text.length;
  while (oldEnd > 0 && newEnd > caret && draft.text[oldEnd - 1] === text[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  let start = 0;
  while (start < oldEnd && start < newEnd && draft.text[start] === text[start]) start++;
  return replaceRange(draft, start, oldEnd, text.slice(start, newEnd));
}

export function bossDraftMessage(draft: BossDraft): string {
  const parts: string[] = [];
  let from = 0;
  for (const mention of draft.mentions) {
    // Extending a name into another word makes it ordinary text.
    if (/[\p{L}\p{M}\p{N}_-]/u.test(draft.text[mention.start - 1] ?? '') ||
        /[\p{L}\p{M}\p{N}_-]/u.test(draft.text[mention.end] ?? '')) continue;
    parts.push(draft.text.slice(from, mention.start), mention.value);
    from = mention.end;
  }
  return parts.join('') + draft.text.slice(from);
}

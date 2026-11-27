import React, { createContext, memo, useContext } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { findAndReplace } from 'mdast-util-find-and-replace';
import type { Root } from 'mdast';
import type { BossChatMessage, Task } from '../../../contracts/src/index';
import { externalWebLink } from '../../../contracts/src/web-link';

const mention = /(?:^|(?<=[\s([{,]))[@#](?:task:)?([\w-]+)\b/gi;
type TaskLinks = { tasks: Task[]; onOpenTask: (id: string) => void };
const TaskLinkContext = createContext<TaskLinks | undefined>(undefined);

function TaskReference({ id, children }: { id: string; children: React.ReactNode }) {
  const links = useContext(TaskLinkContext);
  const key = id.toLowerCase();
  const task = links?.tasks.find(item => item.id.toLowerCase() === key || item.ticketId.toLowerCase() === key);
  if (!links || !task) return <>{children}</>;
  return <button className="boss-inline-ref" type="button" onClick={() => links.onOpenTask(task.id)} title={task.id}>@{task.title}</button>;
}

function plainMessage(content: string) {
  const parts: React.ReactNode[] = [];
  let start = 0;
  for (const match of content.matchAll(mention)) {
    parts.push(content.slice(start, match.index), <TaskReference key={match.index} id={match[1]}>{match[0]}</TaskReference>);
    start = match.index + match[0].length;
  }
  return [...parts, content.slice(start)];
}

function remarkTaskReferences() {
  return (tree: Root) => findAndReplace(tree, [mention, (text: string, id: string) => ({
    type: 'link', url: '#', data: { hProperties: { dataBossTask: id } }, children: [{ type: 'text', value: text }],
  })], { ignore: ['link', 'linkReference'] });
}

const components: Components = {
  a({ node, href, title, children }) {
    const task = node?.properties.dataBossTask;
    if (typeof task === 'string') return <TaskReference id={task}>{children}</TaskReference>;
    const url = externalWebLink(href);
    if (!url) return <>{children}</>;
    return <a href={url} title={title} target="bossbench-web-link" rel="noopener noreferrer">{children}</a>;
  },
  img: ({ alt }) => <>{alt}</>,
  table: ({ children }) => <div className="chat-table-scroll"><table>{children}</table></div>,
};

// The board clock ticks every second. Parse a saved reply only when its text changes.
const MarkdownReply = memo(function MarkdownReply({ content }: { content: string }) {
  return <Markdown remarkPlugins={[remarkGfm, remarkTaskReferences]} components={components}>{content}</Markdown>;
});

export function BossMessageContent({ message, tasks, onOpenTask }: { message: BossChatMessage } & TaskLinks) {
  const assistant = message.role === 'assistant';
  return <TaskLinkContext.Provider value={{ tasks, onOpenTask }}>
    <div className={assistant ? 'chat-message-content chat-markdown' : 'chat-message-content'}>
      {assistant ? <MarkdownReply content={message.content}/> : plainMessage(message.content)}
    </div>
  </TaskLinkContext.Provider>;
}

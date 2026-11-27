import React, { memo } from 'react';
import { common, createLowlight } from 'lowlight';

const syntax = createLowlight(common);
syntax.registerAlias({typescript: ['mts', 'cts', 'tsx'], javascript: ['mjs', 'cjs', 'jsx']});
type Token = ReturnType<typeof syntax.highlight>['children'][number];

function renderToken(token: Token, index: number): React.ReactNode {
  if (token.type === 'text') return token.value;
  if (token.type !== 'element') return null;
  const classes = token.properties.className;
  return <span key={index} className={Array.isArray(classes) ? classes.join(' ') : undefined}>{token.children.map(renderToken)}</span>;
}

export default memo(function ReviewDiff({ path, patch }: { path: string; patch: string }) {
  const extension = path.split('.').at(-1)?.toLowerCase();
  const language = extension && syntax.registered(extension) ? extension : undefined;
  let inHunk = false;
  return <pre className="review-diff" tabIndex={0} aria-label={'Diff for ' + path}>{patch.split('\n').map((line, index) => {
    const hunkStart = line.startsWith('@@');
    if (hunkStart) inHunk = true;
    else if (line.startsWith('diff --git ')) inHunk = false;
    const isSource = inHunk && /^[ +\-]/.test(line);
    const kind = hunkStart ? 'hunk' : !isSource ? undefined : line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : undefined;
    return <span key={index} data-kind={kind}>{isSource && language && line.length < 8192
      ? <>{line[0]}{syntax.highlight(language, line.slice(1)).children.map(renderToken)}</> : line}{'\n'}</span>;
  })}</pre>;
});

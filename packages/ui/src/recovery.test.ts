import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Task, TaskRecovery } from '../../contracts/src/index';
import { RecoveryPanel } from './components/RecoveryPanel';

function buttons(node:React.ReactNode):React.ReactElement<{children?:React.ReactNode;onClick?:()=>void;disabled?:boolean}>[] {
  if(Array.isArray(node))return node.flatMap(buttons);
  if(!React.isValidElement<{children?:React.ReactNode;onClick?:()=>void;disabled?:boolean}>(node))return [];
  return [...(node.type==='button'?[node]:[]),...buttons(node.props.children)];
}
function panel(recovery:TaskRecovery,busy=false) {
  const onResolve=vi.fn(),onSettings=vi.fn();
  const task={intervention:{kind:'recovery',prompt:recovery.details,recovery}} as Task;
  const tree=RecoveryPanel({task,busy,instructions:'  Preserve the existing UI.  ',onInstructions:vi.fn(),onResolve,onSettings});
  const click=(label:string)=>buttons(tree).find(button=>renderToStaticMarkup(button).includes(label))!.props.onClick!();
  return {tree,html:renderToStaticMarkup(tree),click,onResolve,onSettings};
}
describe('task recovery prompt',()=>{
  it('offers distinct timeout, repair, and manual actions instead of a generic retry',()=>{
    const p=panel({kind:'timeout',summary:'A command ran out of time.',details:'npm run test exceeded 120s',actions:['extend-timeout','repair','resume'],nextTimeoutMs:30*60_000});
    expect(p.html).toContain('What is blocking this?');expect(p.html).toContain('What I need from you');expect(p.html).toContain('Technical failure details');
    p.click('Allow 30 minutes');expect(p.onResolve).toHaveBeenLastCalledWith('extend-timeout');
    p.click('Continue with agent');expect(p.onResolve).toHaveBeenLastCalledWith('repair','Preserve the existing UI.');
    p.click('Project settings');expect(p.onSettings).toHaveBeenCalledOnce();
    p.click('Recheck after my fix');expect(p.onResolve).toHaveBeenLastCalledWith('resume');
  });
  it('offers agent repair for check failures, and disables actions while a request is being sent',()=>{
    const p=panel({kind:'checks',summary:'A required check failed.',details:'Expected true, received false',actions:['repair','resume']},true);
    expect(p.html).toContain('Your reply or guidance');expect(p.html).not.toContain('minutes and continue');
    expect(buttons(p.tree).every(button=>button.props.disabled)).toBe(true);
  });
  it('does not offer agent repairs for access or ownership blockers',()=>{
    const p=panel({kind:'blocked',summary:'Sign in before continuing.',details:'Authentication expired',actions:['resume']});
    expect(p.html).not.toContain('Continue with agent');expect(p.html).not.toContain('Your reply or guidance');expect(p.html).toContain('Recheck after my fix');
  });
  it('shows the reviewer’s specific issue and request outside the technical disclosure',()=>{
    const guidance={issue:'Window dragging after scrolling has not been verified.',userRequest:'Share the macOS verification steps the agent should use, then choose Continue with agent.'};
    const p=panel({kind:'review',summary:'Review found an issue.',details:'Review needs changes: raw diagnosis',actions:['repair','resume'],guidance});
    const visible=p.html.slice(0,p.html.indexOf('<details'));
    expect(visible).toContain(guidance.issue);expect(visible).toContain(guidance.userRequest);
    expect(visible).not.toContain('raw diagnosis');
    p.click('Continue with agent');expect(p.onResolve).toHaveBeenCalledExactlyOnceWith('repair','Preserve the existing UI.');
  });
  it('shows the actual diagnosis for saved reviews without new guidance',()=>{
    const p=panel({kind:'review',summary:'Review found an issue.',details:'Review needs changes: Native dragging verification is missing.',actions:['repair','resume']});
    expect(p.html.slice(0,p.html.indexOf('<details'))).toContain('Native dragging verification is missing.');
    expect(p.html).toContain('Add any missing information');
  });
});

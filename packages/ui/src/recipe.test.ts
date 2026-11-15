import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RecipeEditor, validRecipe } from './components/RecipeEditor';
import type { ProjectRecipe } from '../../contracts/src/index';

function findInput(node:React.ReactNode):React.ReactElement<{onChange:(event:{target:{value:string}})=>void}>|undefined {
  if(Array.isArray(node))return node.map(findInput).find(Boolean);
  if(!React.isValidElement<{children?:React.ReactNode;'aria-label'?:string}>(node))return undefined;
  if(node.props['aria-label']==='Command timeout (minutes)')return node as ReturnType<typeof findInput>;
  return findInput(node.props.children);
}
describe('project command timeout setting',()=>{
  it('requires a preview for browser checks and displays the local execution setting',()=>{
    const browserCheck=[{command:'node',args:['browser-smoke.cjs']}];
    expect(validRecipe({check:[],browserCheck})).toBe(false);
    const value={check:[],browserCheck,preview:{command:'npm',args:['run','preview','--','--port','{port}']}};
    expect(validRecipe(value)).toBe(true);
    const html=renderToStaticMarkup(RecipeEditor({value,onChange:vi.fn()}));
    expect(html).toContain('Browser checks');expect(html).toContain('BOSSBENCH_PREVIEW_URL');
  });
  it('shows the default and saves minutes as a duration without losing configured commands',()=>{
    const value:ProjectRecipe={check:[{command:'npm',args:['test']}],dependencySetup:'manual'};
    const onChange=vi.fn();const tree=RecipeEditor({value,onChange});
    const html=renderToStaticMarkup(tree);expect(html).toContain('Command timeout (minutes)');expect(html).toContain('value="30"');
    findInput(tree)!.props.onChange({target:{value:'10'}});expect(onChange).toHaveBeenCalledWith({...value,commandTimeoutMs:600_000});
    expect(renderToStaticMarkup(RecipeEditor({value:{...value,commandTimeoutMs:600_000},onChange}))).toContain('value="10"');
  });
  it('prevents saving empty, fractional, or out-of-range minute limits',()=>{
    for(const commandTimeoutMs of [undefined,60000,600000,7200000])expect(validRecipe({check:[],commandTimeoutMs})).toBe(true);
    for(const commandTimeoutMs of [0,-1,30000,90000,7200001,NaN])expect(validRecipe({check:[],commandTimeoutMs})).toBe(false);
    const html=renderToStaticMarkup(RecipeEditor({value:{check:[],commandTimeoutMs:0},onChange:vi.fn()}));expect(html).toContain('Choose a whole number from 1 to 120 minutes.');
  });
});

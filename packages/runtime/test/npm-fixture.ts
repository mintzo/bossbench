import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../../git/src/index.js';

export async function npmFixture(repo: string): Promise<void> {
  await mkdir(join(repo,'vendor','tool'),{recursive:true});
  await writeFile(join(repo,'vendor','tool','package.json'),JSON.stringify({name:'fixture-tool',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(repo,'vendor','tool','index.js'),'export default "installed";\n');
  await writeFile(join(repo,'package.json'),JSON.stringify({name:'fixture',version:'1.0.0',private:true,type:'module',scripts:{postinstall:'node setup.mjs'},devDependencies:{'fixture-tool':'file:vendor/tool'}}));
  await writeFile(join(repo,'package-lock.json'),JSON.stringify({name:'fixture',version:'1.0.0',lockfileVersion:3,requires:true,packages:{'':{name:'fixture',version:'1.0.0',hasInstallScript:true,devDependencies:{'fixture-tool':'file:vendor/tool'}},'node_modules/fixture-tool':{resolved:'vendor/tool',link:true},'vendor/tool':{name:'fixture-tool',version:'1.0.0'}}}));
  await writeFile(join(repo,'setup.mjs'),`import {appendFileSync,writeFileSync,existsSync} from 'node:fs';
appendFileSync('.setup-count','installed\\n');
writeFileSync('.setup-cache',process.env.npm_config_cache || '');
if(existsSync('.fail-setup'))throw new Error('fixture installation failed');\n`);
  const ignore=await readFile(join(repo,'.gitignore'),'utf8').catch(()=> '');
  await writeFile(join(repo,'.gitignore'),ignore+'\nnode_modules/\n.setup-count\n.setup-cache\n.fail-setup\n');
  await git(repo,['add','.']);
  await git(repo,['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgSign=false','commit','-m','Prepare npm fixture']);
}

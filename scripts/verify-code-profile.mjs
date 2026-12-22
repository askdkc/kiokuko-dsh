import { selectedCodeHost, assertCodeHost, assertCodeConsumerHost } from './code-intelligence-host.mjs'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(import.meta.dirname,'..'),profile=join(root,'.artifacts/code-intelligence/profile'),packages=join(profile,'node_modules')
const selected=selectedCodeHost(root)
assertCodeHost(profile,selected)
for(const name of ['kiokuko-dsh','@askdkc/dsh-lsp-server'])assertCodeConsumerHost(join(packages,name),selected)
const [boot,cordis]=await Promise.all(['dsh-app-boot','cordis'].map(name=>import(pathToFileURL(join(packages,'@deepseek-ai',name,'lib/index.js')).href)))
const config=boot.loadProfileDirectory('dsh',profile,join(profile,'package.json'),{userLayer:false})
assert.equal(config.skippedBundles.length,0)
const rows=boot.composeEntries(config.layers.map(layer=>layer.patches)),ctx=new cordis.Context()
ctx.provide('profileContext',{dir:profile})
try{
 const entries=boot.prepareProfileEntries(ctx,rows,pathToFileURL(profile+'/').href)
 assert.ok(entries.every(entry=>!entry.disabled),JSON.stringify(entries))
 assert.ok(entries.some(entry=>entry.name==='kiokuko-dsh'))
 assert.deepEqual(entries.filter(entry=>entry.name.startsWith('kiokuko-dsh/lsp/')).map(entry=>entry.id),
   ['lsp','lsp-webstack-provider','tool-lsp','tool-lsp-extra'])
 assert.ok(!entries.some(entry=>entry.name.startsWith('@askdkc/dsh-lsp-server/')))
 for(const name of ['kiokuko-dsh','@askdkc/dsh-lsp-server']){
  const manifest=JSON.parse(await readFile(join(packages,name,'package.json'),'utf8'))
  assert.equal(boot.evaluatePluginCompatibility(manifest,{},boot.getDshRuntimeVersion()),undefined)
 }
 const contract=await import(pathToFileURL(join(packages,'@askdkc/dsh-lsp-server/lib/code-intelligence-contracts.js')).href)
 assert.equal(contract.CODE_INTELLIGENCE_VERSION,1);assert.equal(contract.CODE_INTELLIGENCE_SERVICE,'codeIntelligence')
 console.log('Packed CLI profile bundle discovery and installed DSH API preflight passed.')
}finally{await ctx.fiber.dispose()}

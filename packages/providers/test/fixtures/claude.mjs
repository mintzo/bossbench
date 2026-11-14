#!/usr/bin/env node
import { createInterface } from 'node:readline';
if (process.argv.includes('--version')) { console.log('test Claude'); process.exit(0); }
if (process.argv.includes('auth')) { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
const mode = process.env.CLAUDE_MOCK_MODE ?? 'success';
const send = object => process.stdout.write(JSON.stringify(object) + '\n');
const respond = (id, response) => send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
const models = [{value:'default',resolvedModel:'test-model',displayName:'Test model',description:'Test only',supportedEffortLevels:['low']}];
const finish = structured => send({type:'result',subtype:mode==='error'?'error_during_execution':'success',is_error:mode==='error',errors:['Authentication expired'],result:'Mock result',structured_output: mode==='invalid'?undefined:structured,session_id:'session',duration_ms:1,duration_api_ms:1,num_turns:1,total_cost_usd:0.01,modelUsage:{'test-model':{inputTokens:12,outputTokens:4,cacheReadInputTokens:2,cacheCreationInputTokens:1,costUSD:0.01}},usage:{input_tokens:12,output_tokens:4},permission_denials:[]});
for await (const line of createInterface({input:process.stdin})) {
  const message=JSON.parse(line);
  if(message.type==='control_request') {
    const type=message.request.subtype;
    if(type==='initialize') respond(message.request_id,{models,account:{apiProvider:mode.startsWith('quota')?'firstParty':'bedrock'},commands:[],agents:[],output_style:'default',available_output_styles:[],claude_code_version:'test'});
    else if(type==='set_model') respond(message.request_id,{});
    else if(type==='get_usage') { if(mode==='quota-hang')continue;respond(message.request_id,{session:{},rate_limits_available:mode==='quota',rate_limits:mode==='quota'?{five_hour:{utilization:42,resets_at:'2030-01-01T00:00:00.000Z'}}:null}); }
    else respond(message.request_id,{});
  }
  if(message.type==='user') {
    const args=process.argv; const settings=JSON.parse(args[args.indexOf('--settings')+1]);
    if(!settings.permissions.ask.includes('Edit') || !settings.permissions.deny.includes('Bash') || settings.disableAllHooks!==true) throw Error('Missing safe permission configuration');
    send({type:'system',subtype:'init',session_id:'session',model:'test-model',effort:'low',claude_code_version:'test',permissionMode:'default',tools:[],mcp_servers:[],apiKeySource:'none',cwd:process.cwd()});
    if(mode==='hang') { send({type:'assistant',session_id:'session',message:{role:'assistant',content:[{type:'text',text:`waiting:${process.pid}`}]}}); continue; }
    if(mode==='approval') { send({type:'control_request',request_id:'permission',request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:'/outside-assigned-workspace/file.txt',content:'bad'},tool_use_id:'tool'}}); continue; }
    if(mode==='activity') {
      send({type:'assistant',session_id:'session',message:{role:'assistant',content:[{type:'tool_use',id:'read',name:'Read',input:{file_path:'README.md'}}]}});
      send({type:'user',session_id:'session',message:{role:'user',content:[{type:'tool_result',tool_use_id:'read',content:'Private file contents',is_error:false}]}});
    }
    finish({summary:'ok'});
  }
  if(message.type==='control_response'&&message.response.request_id==='permission') finish({decision:message.response.response.behavior});
}

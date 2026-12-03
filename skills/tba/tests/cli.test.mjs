import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TbaClient, checkSql, main } from '../scripts/tba.mjs';
import { sqlParameters, dateTime } from '../scripts/parameters.mjs';
import { explore, nativeConfig, basicConfig } from '../scripts/explore.mjs';

const projects=[{projectId:12590,appid:'fixture',bundleId:'fixture.bundle'}];
const params=[{paramName:'project_id',paramType:'Variable',paramExpress:'12590'},{paramName:'count',paramType:'Number',quota:'C00',paramExpress:[3]}];
const sql='SELECT \'${project_id}\' AS project, 3 ${Number:count} AS matched';

test('native SQL parameters match placeholders exactly and preserve wire order',()=>{
  const result=sqlParameters(sql,[...params].reverse());
  assert.deepEqual(result.sqlViewParams.map(p=>p.paramName),['project_id','count']);
  assert.deepEqual(result.sqlVoParams[0],{paramName:'project_id',paramType:'Variable',paramDisplay:'',paramRemark:''});
  checkSql(sql,params);
  assert.throws(()=>checkSql(sql));
  assert.throws(()=>sqlParameters(sql,[...params,params[0]]));
  assert.throws(()=>sqlParameters(sql,params.slice(0,1)));
  assert.throws(()=>sqlParameters('SELECT 1',params));
});

test('parameter values cannot turn Variables into SQL fragments',()=>{
  for(const value of ['1; DROP TABLE x','x--','x/*','x\'','${x}','x y']) assert.throws(()=>sqlParameters('SELECT ${v}',[{paramName:'v',paramType:'Variable',paramExpress:value}]));
  for(const input of ['DELETE FROM t','SELECT 1; SELECT 2','WITH q AS (SELECT 1) INSERT INTO t SELECT * FROM q']) assert.throws(()=>checkSql(input));
  assert.throws(()=>sqlParameters('SELECT ${Number:n}',[{paramName:'n',paramType:'Number',quota:'C00',paramExpress:['1 OR 1=1']}]));
  assert.throws(()=>sqlParameters('SELECT ${Text:x}',[{paramName:'x',paramType:'Text',quota:'UNKNOWN',paramExpress:['x']}]));
});

test('dates are real calendar dates and native PartDate ranges are explicit',()=>{
  assert.equal(dateTime('2026-11-03 12:30'),'2026-11-03 12:30');
  for(const d of ['2026-02-30','2026-11-03 24:00','2026/11/03']) assert.throws(()=>dateTime(d));
  const p={paramName:'d',paramType:'PartDate',startTime:'2026-11-01',endTime:'2026-11-03',recentDay:''};
  assert.equal(sqlParameters('SELECT ${PartDate:d}',[p]).sqlViewParams.length,1);
  assert.throws(()=>sqlParameters('SELECT ${PartDate:d}',[{...p,recentDay:'0-7'}]));
  assert.throws(()=>sqlParameters('SELECT ${PartDate:d}',[{...p,endTime:'2026-10-01'}]));
});

test('native configurations preserve schemas and reject mismatched models/projects',()=>{
  const value={projectId:12590,model:'retention',events:[{eventName:'app_start'}],eventView:{groupBy:[]}};
  assert.equal(nativeConfig(value,12590).model,1);
  assert.deepEqual(nativeConfig({reportModel:2,events:'[]',eventView:'{}'},12590).events,[]);
  assert.throws(()=>nativeConfig(value,11769));
  assert.throws(()=>nativeConfig(value,12590,'funnel'));
  assert.throws(()=>nativeConfig({...value,events:[{projectId:11769}]},12590));
  assert.throws(()=>nativeConfig({...value,model:'clusterAdd'},12590));
  assert.throws(()=>nativeConfig({...value,events:{sql:'SELECT 1'}},12590));
});

test('basic analysis templates validate events and make metric defaults explicit',()=>{
  const dates={startTime:'2026-11-01 00:00:00',endTime:'2026-11-01 23:59:59'};
  const events=[{eventName:'app_start',eventType:'event'},{eventName:'comic_click',eventType:'event'}];
  const retention=basicConfig('retention',12590,['app_start','app_start'],dates,events);
  assert.equal(retention.eventView.unitNum,1);assert.equal(retention.events[1].type,1);
  const funnel=basicConfig('funnel',12590,['app_start','comic_click'],dates,events);
  assert.equal(funnel.eventView.windows_gap_tu,'day');assert.equal(funnel.eventView.windows_gap_ms,'1');
  const path=basicConfig('path',12590,['app_start','comic_click'],dates,events);
  assert.equal(path.eventView.row_limit,7);assert.equal(path.eventView.session_interval,30);assert.equal(path.events.source_event.event_name,'app_start');
  assert.throws(()=>basicConfig('retention',12590,['app_start'],dates,events));
  assert.throws(()=>basicConfig('funnel',12590,['app_start','missing'],dates,events));
  assert.throws(()=>basicConfig('path',12590,['app_start','app_start'],dates,events));
});

test('history filters revoked projects and denies unrelated result downloads',async()=>{
  const calls=[];
  const client={request:async endpoint=>{calls.push(endpoint);return [{projectId:12590,queryId:'yes'},{projectId:11769,queryId:'no'}];}};
  assert.equal((await explore('history',{},client,projects)).length,1);
  await assert.rejects(()=>explore('query-result',{'query-id':'no'},client,projects));
  assert.equal(calls.some(c=>c.includes('getUserQueryHistoryResult')),false);
  await assert.rejects(()=>explore('tracking',{project:'11769'},client,projects));
});

test('realtime output distinguishes server snapshot, filtered rows and pagination',async()=>{
  let endpoint;
  const client={request:async e=>{endpoint=e;return {num:1000,data:[{data_name:'app_start'},{data_name:'comic_click'},{data_name:'app_start'}]};}};
  const result=await explore('realtime',{project:'12590',event:'app_start',limit:'1',offset:'1'},client,projects);
  assert.equal(result.serverTotal,1000);assert.equal(result.sourceRowCount,3);assert.equal(result.filteredRowCount,2);assert.equal(result.data.length,1);assert.equal(result.hasMore,false);
  assert.match(endpoint,/getRecentCorrectData/);
  for(const opts of [{kind:'unknown'},{limit:'0'},{offset:'-1'},{kind:'error',event:'app_start'}]) await assert.rejects(()=>explore('realtime',{project:'12590',...opts},client,projects));
});

test('tracking filters event rows without presenting project totals as event totals',async()=>{
  let endpoint;
  const data={total:{receive_num:100},list:[{data_name:'app_start'},{data_name:'other'}]};
  const result=await explore('tracking',{project:'12590',start:'2026-11-01 00:00',end:'2026-11-02 00:00',event:'app_start'},{request:async e=>(endpoint=e,data)},projects);
  assert.equal(result.list.length,1);assert.equal(result.totalScope,'project');assert.equal(result.total.receive_num,100);assert.match(endpoint,/startTime=2026-11-01/);
  await assert.rejects(()=>explore('tracking',{project:'12590',start:'2026-11-03',end:'2026-11-01'},{},projects));
});

test('groups use pagination and project scope from the selected permission',async()=>{
  let body;
  await explore('groups',{project:'12590',page:'2','page-size':'5'},{request:async(e,b)=>{assert.match(e,/projectId=12590/);body=b;return {}; }},projects);
  assert.deepEqual(body.data.pagerHeader,{pageNum:2,pageSize:5});assert.equal(body.data.commonHeader.projectId,12590);
});

test('native WebSocket uses model correlation and accepts native results without SQL isSuccess',async()=>{
  const original=globalThis.WebSocket;
  let sent;
  try {
    globalThis.WebSocket=class {
      constructor(){queueMicrotask(()=>this.onopen());}
      send(text){sent=JSON.parse(text);queueMicrotask(()=>{this.onmessage({data:JSON.stringify(['data',{requestId:'other',result:{return_code:1}}])});this.onmessage({data:JSON.stringify(['data',{requestId:sent[1].requestId,progress:100,result:{return_code:0,data:{x:[1],y:[2]}}}])});});}
      close(){}
    };
    const result=await new TbaClient('fixture',100).runModel(12590,2,{events:[],eventView:{}});
    assert.deepEqual(result.data,{x:[1],y:[2]});assert.match(result.requestId,/^WS_FUNNEL@@/);assert.equal(sent[1].querySource,'module');assert.equal(sent[1].eventModel,2);
  } finally {globalThis.WebSocket=original;}
});

test('native failures and timeout fail once without silently retrying',async()=>{
  const original=globalThis.WebSocket;
  try {
    for(const mode of ['business','unsuccessful','no-result','timeout']) {
      let sends=0;
      globalThis.WebSocket=class {
        constructor(){queueMicrotask(()=>this.onopen());}
        send(text){sends++;const requestId=JSON.parse(text)[1].requestId;if(mode==='timeout')return;queueMicrotask(()=>this.onmessage({data:JSON.stringify(['data',{requestId,progress:100,...(mode==='no-result'?{}:{result:mode==='business'?{return_code:-1,return_message:'fixture denied'}:{return_code:0,data:{isSuccess:false}}})}])}));}
        close(){}
      };
      await assert.rejects(()=>new TbaClient('fixture',20).runModel(12590,1,{events:[],eventView:{}}));assert.equal(sends,1);
    }
  } finally {globalThis.WebSocket=original;}
});

test('parameterized report save re-queries, persists params and verifies readback without a real write',async()=>{
  const originalFetch=globalThis.fetch,originalWs=globalThis.WebSocket,originalEnv=process.env.TBA_TOKEN;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tba-params-test-'));
  let saves=0,queries=0,savedQp,stored=false;
  const reply=data=>new Response(JSON.stringify({return_code:0,data}));
  try {
    process.env.TBA_TOKEN='fixture';
    globalThis.WebSocket=class {
      constructor(){queueMicrotask(()=>this.onopen());}
      send(text){queries++;const frame=JSON.parse(text);assert.equal(JSON.parse(frame[1].qp).eventView._sqlViewParams.length,2);queueMicrotask(()=>this.onmessage({data:JSON.stringify(['data',{requestId:frame[1].requestId,result:{return_code:0,data:{isSuccess:true,headers:['matched'],rows:[['true']],queryId:'fixture',elapsedTimeMillis:42}}}])}));}
      close(){}
    };
    globalThis.fetch=async(url,init)=>{
      if(url.includes('/oauth/check'))return reply({projectInfoList:projects});
      if(url.includes('searchMetaEvent'))return reply({events:[]});
      if(url.includes('reportlist'))return reply(stored?[{reportName:'fixture-param-report',reportId:1}]:[]);
      if(url.includes('reportsave')){saves++;assert.equal(queries,2);assert.equal(init.body.get('queryDurationMs'),'42');savedQp=JSON.parse(init.body.get('qp'));stored=true;return reply({reportId:1});}
      if(url.includes('reportsearch')) {
        const reorder=p=>Object.fromEntries(Object.entries(p).reverse());
        return reply({events:JSON.stringify({...savedQp.events,sqlVoParams:savedQp.events.sqlVoParams.map(reorder)}),eventView:JSON.stringify({...savedQp.eventView,sqlViewParams:savedQp.eventView.sqlViewParams.map(reorder)})});
      }
      throw Error('Unexpected fixture endpoint');
    };
    const sqlFile=path.join(dir,'query.sql'),paramFile=path.join(dir,'params.json'),planFile=path.join(dir,'plan.json');
    fs.writeFileSync(sqlFile,sql);fs.writeFileSync(paramFile,JSON.stringify(params));
    await main(['report-plan','--project','12590','--sql-file',sqlFile,'--params-file',paramFile,'--name','fixture-param-report','--description','fixture','--out',planFile]);
    assert.equal(saves,0);
    await main(['report-save','--plan',planFile,'--apply','--out',path.join(dir,'receipt.json')]);
    assert.equal(saves,1);assert.equal(savedQp.eventView.sqlViewParams.length,2);
  } finally {
    globalThis.fetch=originalFetch;globalThis.WebSocket=originalWs;
    if(originalEnv===undefined)delete process.env.TBA_TOKEN;else process.env.TBA_TOKEN=originalEnv;
    for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {dashboards} from '../scripts/dashboards.mjs';
import {TbaClient} from '../scripts/tba.mjs';

const projects=[{projectId:13407}];
const raw={projectId:13407,reportId:11,reportName:'Reading',reportModel:10,events:JSON.stringify({sql:'SELECT 1',sqlVoParams:[]}),eventView:JSON.stringify({requiredEvents:[],sqlViewParams:[]})};
function fixture({failAt,alterReadback}={}) {
  const writes=[];
  let created=false,attached=false,settings=false;
  const tree=()=>({privateFolders:[{folderId:1,folderType:'folder_default',dashboards:created?[{dashbordId:22,dashbordName:'Comparison'}]:[]},{folderId:2,folderType:'folder_share',dashboards:[]}],spaces:[]});
  const board=()=>({projectId:13407,dashbordId:22,dashbordName:'Comparison',dashboardDesc:'A/B',reportsVersion:attached?1:0,eventReportList:attached?[{reportId:11}]:[],uiConfig:JSON.stringify({layout:attached?[{i:'11',x:0,y:0,w:4,h:4}]:[]}),zoneOffset:settings?8:88,approximateOn:false,refreshType:0,refreshSchedule:'01',shareMembers:{authUsers:[],authUserGroups:[]}});
  const client={report:async()=>structuredClone(raw),request:async(endpoint,body,method)=>{
    if(endpoint.includes('/dashboard-tree'))return tree();
    if(endpoint.includes('/dashbordsearch')){const result=board();if(settings&&alterReadback)alterReadback(result);return result;}
    writes.push(endpoint);
    if(endpoint.includes('/create-dashboard')){assert.equal(method,'POST');assert.equal(body,undefined);created=true;if(failAt==='create')throw Error('network error');return {dashbord_id:22};}
    if(endpoint.includes('/update-dashboard?')){assert.equal(body.reportsVersion,0);assert.equal(body.dashboardId,22);assert.deepEqual(body.reports,[{reportId:11,reportModel:10,reportName:'Reading',reportWidth:0}]);if(failAt==='attach')throw Error('network error');attached=true;return {};}
    if(endpoint.includes('/saveDashboard')){assert.equal(body.get('reportsVersion'),'1');assert.equal(body.get('zoneOffset'),'8');if(failAt==='settings')throw Error('network error');settings=true;return {};}
    throw Error('Unexpected endpoint');
  }};
  return {client,writes};
}
async function planned(dir,client,overrides={}) {
  return dashboards('dashboard-plan',{project:'13407','report-ids':'11',name:'Comparison',description:'A/B','zone-offset':'8',out:path.join(dir,'plan.json'),...overrides},client,projects);
}
async function withTemp(action) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tba-dashboard-'));
  try {await action(dir);}finally {for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);}
}
test('dashboard inspection parses native formulas and SQL without calculating',async()=>{
  const client={request:async()=>({dashbordId:22,projectId:13407,eventReportList:[{reportId:11},{reportId:12}]}),report:async(pid,id)=>id===11?raw:{...raw,reportId:12,reportModel:0,events:JSON.stringify([{customEvent:'api_result.A100/api_result.A100',customFilters:[{index:0,filts:[{columnName:'duration_ms',calcuSymbol:'C020',ftv:['1000']}]}]}])}};
  const result=await dashboards('dashboard-inspect',{project:'13407','dashboard-id':'22'},client,projects);
  assert.equal(result.calculated,false);assert.equal(result.reports[0].storedSql,'SELECT 1');assert.equal(result.reports[1].kind,'native');assert.equal(result.reports[1].events[0].customFilters[0].index,0);
  await assert.rejects(()=>dashboards('dashboard',{project:'12590','dashboard-id':'22'},client,projects));
});
test('dashboard plan is read-only; save attaches reports and checks fresh version, layout and privacy',()=>withTemp(async dir=>{
  const {client,writes}=fixture(),plan=await planned(dir,client);
  assert.equal(writes.length,0);
  // JSON object key order is not part of the report's meaning.
  client.report=async()=>({...raw,eventView:JSON.stringify({sqlViewParams:[],requiredEvents:[]})});
  const file=path.join(dir,'plan.json'),out=path.join(dir,'receipt.json');fs.writeFileSync(file,JSON.stringify(plan));
  const result=await dashboards('dashboard-save',{plan:file,apply:true,out},client,projects);
  assert.equal(writes.length,3);assert.equal(result.verified,true);assert.equal(result.dashboardId,22);assert.equal(JSON.parse(fs.readFileSync(out)).stage,'verified');
  await assert.rejects(()=>dashboards('dashboard-save',{plan:file,apply:true,out},client,projects));assert.equal(writes.length,3);
}));
test('partial or uncertain dashboard creation never retries and journals the last phase',()=>withTemp(async dir=>{
  for(const failAt of ['create','attach','settings']) {
    const {client,writes}=fixture({failAt}),plan=await planned(dir,client),file=path.join(dir,failAt+'-plan.json'),out=path.join(dir,failAt+'-receipt.json');
    fs.writeFileSync(file,JSON.stringify(plan));
    await assert.rejects(()=>dashboards('dashboard-save',{plan:file,apply:true,out},client,projects),/unknown outcome/);
    assert.equal(writes.length,{create:1,attach:2,settings:3}[failAt]);
    const receipt=JSON.parse(fs.readFileSync(out));assert.equal(receipt.stage,{create:'create_pending',attach:'attach_pending',settings:'settings_pending'}[failAt]);assert.equal(receipt.verified,false);
    if(failAt!=='create')assert.equal(receipt.dashboardId,22);
  }
}));
test('stale reports, shared folders, absent timezone and overlapping layout fail before writes',()=>withTemp(async dir=>{
  const {client,writes}=fixture();
  await assert.rejects(()=>planned(dir,client,{'folder-id':'2'}),/private folder/);
  await assert.rejects(()=>planned(dir,client,{'zone-offset':undefined}),/zone offset/);
  const plan=await planned(dir,client),file=path.join(dir,'plan.json'),out=path.join(dir,'receipt.json');
  fs.writeFileSync(file,JSON.stringify(plan));client.report=async()=>({...raw,events:JSON.stringify({sql:'SELECT 2',sqlVoParams:[]})});
  await assert.rejects(()=>dashboards('dashboard-save',{plan:file,apply:true,out},client,projects),/changed since planning/);assert.equal(writes.length,0);assert.equal(fs.existsSync(out),false);
  const overlap={...plan,reportDefinitions:[...plan.reportDefinitions,{...plan.reportDefinitions[0],reportId:12}],layout:[...plan.layout,{i:'12',x:0,y:1,w:4,h:4}]};fs.writeFileSync(file,JSON.stringify(overlap));
  await assert.rejects(()=>dashboards('dashboard-save',{plan:file,apply:true,out},client,projects),/overlaps/);assert.equal(writes.length,0);
}));
test('saved dashboard with unexpected members or layout never reports verified',()=>withTemp(async dir=>{
  for(const mode of ['sharing','layout']) {
    const {client}=fixture({alterReadback:r=>{if(mode==='sharing')r.shareMembers.authUsers=[{id:99}];else r.uiConfig=JSON.stringify({layout:[]});}});
    const plan=await planned(dir,client),file=path.join(dir,mode+'-plan.json'),out=path.join(dir,mode+'-receipt.json');fs.writeFileSync(file,JSON.stringify(plan));
    await assert.rejects(()=>dashboards('dashboard-save',{plan:file,apply:true,out},client,projects));const receipt=JSON.parse(fs.readFileSync(out));assert.equal(receipt.dashboardId,22);assert.equal(receipt.verified,false);assert.equal(receipt.stage,'settings_saved');
  }
}));
test('query-parameter POST keeps project headers and sends no invented request body',async()=>{
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async(url,init)=>{assert.equal(init.method,'POST');assert.equal(init.body,undefined);assert.equal(init.headers['X-App-Id'],'fixture-app');return new Response(JSON.stringify({return_code:0,data:{dashbord_id:22}}));};
    const client=new TbaClient('fixture');client.permittedProjects=[{projectId:13407,appid:'fixture-app',bundleId:'fixture.bundle'}];
    assert.equal((await client.request('/v1/ta/dashboard/create-dashboard?projectId=13407',undefined,'POST')).dashbord_id,22);
  } finally {globalThis.fetch=original;}
});

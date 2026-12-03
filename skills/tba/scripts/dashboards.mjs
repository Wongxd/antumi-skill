import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const DASHBOARD_COMMANDS = new Set(['dashboard-tree','dashboard','dashboard-inspect','dashboard-plan','dashboard-save']);
export const DASHBOARD_HELP = `
dashboard-tree --project ID [--out PATH]
dashboard --project ID --dashboard-id ID [--out PATH]
dashboard-inspect --project ID --dashboard-id ID [--out PATH]  Read dashboard and parsed report definitions; no calculation
dashboard-plan --project ID --report-ids ID1,ID2 --name NAME --description TEXT --zone-offset HOURS [--folder-id ID] --out PLAN
dashboard-save --plan PLAN --apply --out RECEIPT             Create a new private dashboard from existing reports
Dashboard writes never retry. RECEIPT must be a new file; partial writes record the created dashboard ID.
`;
const ORIGIN='https://ntba.gte666.com';
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function positive(value,label) {
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<=0)throw Error(`Invalid ${label}`);
  return n;
}
function parsed(value,label) {
  try { const obj=typeof value==='string'?JSON.parse(value):value; if(!obj||typeof obj!=='object')throw Error(); return obj; }
  catch { throw Error(`Invalid ${label} JSON`); }
}
function privateFolders(tree) {
  if(!Array.isArray(tree?.privateFolders))throw Error('Invalid dashboard tree');
  return tree.privateFolders.filter(f=>f.folderType!=='folder_share');
}
function definition(report,projectId,reportId) {
  if(report.projectId!==undefined&&Number(report.projectId)!==projectId)throw Error('Report belongs to another project');
  if(Number(report.reportId)!==reportId)throw Error('Report ID readback differs');
  const events=parsed(report.events,'report events'),eventView=parsed(report.eventView,'report eventView');
  const reportModel=Number(report.reportModel);
  if(!Number.isSafeInteger(reportModel)||typeof report.reportName!=='string')throw Error('Invalid report definition');
  return {reportId,reportModel,reportName:report.reportName,events,eventView};
}
function validatePlan(plan,projectId) {
  if(plan?.origin!==ORIGIN||plan.kind!=='new-private-dashboard'||plan.projectId!==projectId)throw Error('Invalid dashboard plan scope');
  positive(plan.folderId,'folder ID');
  if(typeof plan.name!=='string'||!plan.name.trim()||plan.name.length>80||typeof plan.description!=='string'||plan.description.length>80)throw Error('Dashboard name/description must be <=80 characters');
  if(!Number.isInteger(plan.zoneOffset)||!((plan.zoneOffset>=-12&&plan.zoneOffset<=14)||plan.zoneOffset===88))throw Error('Use an explicit zone offset -12..14 or 88 (viewer timezone)');
  if(!Array.isArray(plan.reportDefinitions)||!plan.reportDefinitions.length)throw Error('Dashboard needs reports');
  const ids=plan.reportDefinitions.map(r=>positive(r.reportId,'report ID'));
  if(new Set(ids).size!==ids.length)throw Error('Duplicate report IDs');
  if(!Array.isArray(plan.layout)||plan.layout.length!==ids.length)throw Error('Layout must contain each report once');
  const seen=new Set();
  for(const cell of plan.layout) {
    const id=positive(cell.i,'layout report ID');
    if(!ids.includes(id)||seen.has(id)||!['x','y','w','h'].every(k=>Number.isInteger(cell[k]))||cell.x<0||cell.y<0||cell.w<1||cell.h<1||cell.x+cell.w>4)throw Error('Invalid dashboard layout');
    seen.add(id);
  }
  for(let i=0;i<plan.layout.length;i++)for(let j=0;j<i;j++) {
    const a=plan.layout[i],b=plan.layout[j];
    if(a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h)throw Error('Dashboard layout overlaps');
  }
}
const layoutOf=dashboard=>parsed(dashboard.uiConfig,'dashboard uiConfig').layout?.map(({i,x,y,w,h})=>({i:String(i),x,y,w,h}));

export async function dashboards(command,opts,client,projects) {
  const plan=command==='dashboard-save'?readJson(opts.plan):undefined;
  const projectId=positive(plan?.projectId??opts.project,'project ID');
  if(opts.project!==undefined&&Number(opts.project)!==projectId)throw Error('Project differs from dashboard plan');
  if(!projects.some(p=>p.projectId===projectId))throw Error('Select a permitted project ID from projects');
  const get=(endpoint,params)=>client.request('/v1/'+endpoint+'?'+new URLSearchParams({projectId,...params}));
  const tree=()=>get('ta/dashboard/dashboard-tree',{});
  const read=async dashboardId=>{
    const result=await get('ta/dashbord/dashbordsearch',{dashbordId:dashboardId,useCache:false});
    if(Number(result?.dashbordId)!==dashboardId||(result.projectId!==undefined&&Number(result.projectId)!==projectId)||!Array.isArray(result.eventReportList))throw Error('Dashboard scope or definition readback differs');
    return result;
  };
  if(command==='dashboard-tree')return tree();
  if(command==='dashboard'||command==='dashboard-inspect') {
    const dashboard=await read(positive(opts['dashboard-id'],'dashboard ID'));
    if(command==='dashboard')return dashboard;
    const reports=[];
    for(const item of dashboard.eventReportList) {
      const reportId=positive(item.reportId,'report ID');
      const raw=await client.report(projectId,reportId),config=definition(raw,projectId,reportId);
      reports.push({...config,kind:config.reportModel===10?'sql':'native',...(config.reportModel===10?{storedSql:config.events.sql}:{sqlStatus:'No stored SQL; derive an equivalent query and reconcile with the native model'}),raw});
    }
    return {projectId,dashboard,reports,fetchedAt:new Date().toISOString(),calculated:false};
  }
  if(command==='dashboard-plan') {
    if(!opts.out)throw Error('dashboard-plan requires --out');
    const folders=privateFolders(await tree());
    const folder=opts['folder-id']?folders.find(f=>Number(f.folderId)===positive(opts['folder-id'],'folder ID')):folders.find(f=>f.folderType==='folder_default');
    if(!folder)throw Error('Select a private folder from dashboard-tree; shared folders/spaces are not supported');
    if((folder.dashboards||[]).some(d=>d.dashbordName===opts.name))throw Error('A dashboard with this name exists in the target folder');
    const ids=String(opts['report-ids']||'').split(',').map(v=>positive(v.trim(),'report ID'));
    const reportDefinitions=[];
    for(const reportId of ids)reportDefinitions.push(definition(await client.report(projectId,reportId),projectId,reportId));
    const result={origin:ORIGIN,kind:'new-private-dashboard',projectId,folderId:Number(folder.folderId),name:opts.name,description:opts.description??'',zoneOffset:opts['zone-offset']===undefined?null:Number(opts['zone-offset']),reportDefinitions,layout:ids.map((id,index)=>({i:String(id),x:0,y:index*4,w:4,h:4})),preparedAt:new Date().toISOString()};
    validatePlan(result,projectId);
    return result;
  }
  if(command!=='dashboard-save')throw Error('Unsupported dashboard command');
  if(!opts.apply||!opts.out)throw Error('dashboard-save requires --apply and --out RECEIPT');
  validatePlan(plan,projectId);
  if(fs.existsSync(opts.out))throw Error('Receipt already exists; inspect it and dashboard-tree instead of repeating creation');
  const folder=privateFolders(await tree()).find(f=>Number(f.folderId)===plan.folderId);
  if(!folder)throw Error('Target private folder is no longer available');
  if((folder.dashboards||[]).some(d=>d.dashbordName===plan.name))throw Error('A dashboard with this name exists; inspect it before creating another');
  for(const expected of plan.reportDefinitions) {
    const current=definition(await client.report(projectId,expected.reportId),projectId,expected.reportId);
    if(!isDeepStrictEqual(current,expected))throw Error('Report changed since planning; rebuild the dashboard plan');
  }
  const receipt={projectId,dashboardName:plan.name,folderId:plan.folderId,verified:false,stage:'create_pending'};
  fs.mkdirSync(path.dirname(path.resolve(opts.out)),{recursive:true});
  // Preserve the journal even if a later HTTP request fails. Never retry mutations.
  fs.writeFileSync(opts.out,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  const checkpoint=stage=>{receipt.stage=stage;fs.writeFileSync(opts.out,JSON.stringify(receipt,null,2)+'\n');};
  const mutation=async(endpoint,body,method)=>{
    try {return await client.request(endpoint,body,method);}
    catch {throw Error(`Dashboard write failed or has an unknown outcome at ${receipt.stage}; inspect receipt and dashboard-tree, do not repeat creation`);}
  };
  const created=await mutation('/v1/ta/dashboard/create-dashboard?'+new URLSearchParams({projectId,folderId:plan.folderId,dashboardName:plan.name,dashboardDesc:plan.description,type:'0'}),undefined,'POST');
  receipt.dashboardId=positive(created?.dashbord_id,'created dashboard ID');
  receipt.url=`${ORIGIN}/#/dashboard/${projectId}_${receipt.dashboardId}`;
  checkpoint('created');
  let current=await read(receipt.dashboardId);
  if(current.eventReportList.length)throw Error('New dashboard is not empty; inspect receipt before continuing');
  if(!Number.isSafeInteger(current.reportsVersion))throw Error('Missing dashboard reportsVersion');
  checkpoint('attach_pending');
  await mutation('/v1/ta/dashboard/update-dashboard?'+new URLSearchParams({projectId}),{
    dashboardId:receipt.dashboardId,reports:plan.reportDefinitions.map(({reportId,reportModel,reportName})=>({reportId,reportModel,reportName,reportWidth:0})),reportsVersion:current.reportsVersion,uiConfig:JSON.stringify({layout:plan.layout})
  });
  checkpoint('reports_attached');
  current=await read(receipt.dashboardId);
  if(!Number.isSafeInteger(current.reportsVersion))throw Error('Missing current dashboard reportsVersion');
  const settings=new FormData();
  for(const [key,value] of Object.entries({projectId,dashbordId:receipt.dashboardId,reportsVersion:current.reportsVersion,zoneOffset:plan.zoneOffset,approximateOn:false,refreshType:current.refreshType,refreshSchedule:current.refreshSchedule})) {
    if(value===undefined||value===null)throw Error('Missing dashboard setting: '+key);
    settings.append(key,String(value));
  }
  checkpoint('settings_pending');
  await mutation('/v1/ta/dashbord/saveDashboard',settings);
  checkpoint('settings_saved');
  current=await read(receipt.dashboardId);
  const actualIds=current.eventReportList.map(r=>Number(r.reportId)).sort((a,b)=>a-b),expectedIds=plan.reportDefinitions.map(r=>r.reportId).sort((a,b)=>a-b);
  if(!isDeepStrictEqual(actualIds,expectedIds)||!isDeepStrictEqual(layoutOf(current),plan.layout)||Number(current.zoneOffset)!==plan.zoneOffset||current.approximateOn!==false||current.dashbordName!==plan.name||current.dashboardDesc!==plan.description)throw Error('Dashboard created but readback differs; inspect receipt, do not recreate');
  const share=current.shareMembers;
  if(!share||!Array.isArray(share.authUsers)||!Array.isArray(share.authUserGroups)||share.authUsers.length||share.authUserGroups.length||share.allAuthUserAuthority)throw Error('Dashboard created but private sharing state was not verified; inspect receipt');
  receipt.verified=true;receipt.readback=current;
  checkpoint('verified');
  return receipt;
}

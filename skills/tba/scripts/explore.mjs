import fs from 'node:fs';
import path from 'node:path';
import { dateTime } from './parameters.mjs';

export const MODELS = Object.freeze({event:0, retention:1, funnel:2, property:3, path:4, distribution:7, interval:12});
export const EXTRA_COMMANDS = new Set(['history','query-result','bookmarks','tracking','tracking-errors','realtime','groups','analysis-models','analysis-config','analysis-template','analyze']);
export const EXTRA_HELP = `
history [--project ID] [--out PATH]                 Current user's recent SQL history
query-result --query-id ID [--csv PATH] [--out PATH] Read a result from permitted recent history
bookmarks [--out PATH]                            Read current user's SQL bookmarks
tracking --project ID --start DATETIME --end DATETIME [--event NAME] [--out PATH]
tracking-errors --project ID --event NAME --start DATETIME --end DATETIME [--out PATH]
realtime --project ID [--kind correct|error] [--event NAME] [--search TEXT] [--limit 20] [--offset 0] [--out PATH]
groups --project ID [--page 1] [--page-size 100] [--out PATH]
analysis-models                                   List supported native models
analysis-config --project ID --report-id ID --out CONFIG_JSON
analysis-template --project ID --model retention|funnel|path --events NAME1,NAME2 --start DATETIME --end DATETIME --out CONFIG_JSON
analyze --project ID [--model NAME] (--qp-file CONFIG_JSON | --report-id ID) [--start DATETIME --end DATETIME] [--out PATH]
analyze --project ID --model retention|funnel|path --events NAME1,NAME2 --start DATETIME --end DATETIME [--out PATH]
analyze recomputes native event/retention/funnel/property/path/distribution/interval models without saving reports.
query and report-plan accept --params-file PATH (native SQL parameter array).
`;
const readJson = filename => JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
export function integer(value, defaultValue, min, max) {
  const n = value === undefined ? defaultValue : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error(`Expected an integer in ${min}..${max}`);
  return n;
}
function windowParams(opts) {
  const startTime = dateTime(opts.start), endTime = dateTime(opts.end);
  if (startTime > endTime) throw Error('Time range is reversed');
  return {startTime,endTime};
}
function writeText(filename, text) { fs.mkdirSync(path.dirname(path.resolve(filename)), {recursive:true}); fs.writeFileSync(filename,text); }
function parseField(v) { return typeof v === 'string' ? JSON.parse(v) : v; }
export function basicConfig(model, projectId, names, dates, knownEvents) {
  if (!['retention','funnel','path'].includes(model)) throw Error('Basic templates support retention, funnel and path; other models require a native configuration');
  if (!Array.isArray(names) || names.length<2 || names.some(name=>!name) || (model==='retention' && names.length!==2) || (model==='path' && (names.length>20 || new Set(names).size!==names.length))) throw Error('Choose two start/return events for retention, at least two funnel steps, or 2..20 unique path events');
  const events=names.map((name,type)=>{
    const known=knownEvents.find(e=>e.eventName===name);
    if (!known) throw Error('Event not found in selected project: '+name);
    if (model==='path' && known.eventType!=='event') throw Error('Path templates require real events');
    return {eventName:name,eventType:known.eventType || 'event',eventDesc:known.eventDesc || '',eventNameDisplay:'',relation:1,filts:[],relationUser:1,type};
  });
  const view={...dates,recentDay:'',groupBy:[],filts:[],relation:1,startToNow:-1,tableSorts:[],chartSort:'num-desc',uiCommonConfig:'{}'};
  if (model==='retention') Object.assign(view,{useRoi:false,observePointNum:0,retentionLineType:'rate',graphShape:'L4',timeParticleSize:'T1',unitNum:1,statType:'retention',rtnRateOrNum:'R1',simStatDisplay:false});
  if (model==='funnel') Object.assign(view,{projectId,compareStartToNow:-1,comparedByTime:false,comparedRecentDay:'',simStatDisplay:false,step_begin:0,step_end:0,windows_gap_ms:'1',windows_gap_tu:'day'});
  if (model==='path') return {projectId,model:4,events:{by_fields:[],event_names:names,source_event:{event_name:names[0],event_desc:events[0].eventDesc,event_alias:'',filter:{conditions:[],relation:1}},source_type:0,user_filter:{relation:1,conditions:[]}},eventView:{from_date:dates.startTime,to_date:dates.endTime,recent_day:'',session_interval:30,session_type:'minute',col_limit:10,row_limit:7,uiCommonConfig:'{"result_type":"user"}'}};
  return {projectId,model:MODELS[model],events,eventView:view};
}
export function nativeConfig(value, projectId, selectedModel) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid native analysis configuration');
  if (value.projectId !== undefined && Number(value.projectId) !== projectId) throw Error('Analysis configuration belongs to another project');
  const declared = value.model ?? value.reportModel;
  const resolve = m => typeof m === 'string' && Object.hasOwn(MODELS,m) ? MODELS[m] : Number(m);
  const model = resolve(selectedModel ?? declared);
  if (!Object.values(MODELS).includes(model)) throw Error('Select a supported native analysis model; use analysis-models');
  if (selectedModel !== undefined && declared !== undefined && model !== resolve(declared)) throw Error('Selected model differs from analysis configuration');
  const source = value.qp ? parseField(value.qp) : value;
  const events = parseField(source.events), eventView = parseField(source.eventView);
  if (!events || typeof events !== 'object' || !eventView || typeof eventView !== 'object' || Array.isArray(eventView)) throw Error('Native configuration requires events and eventView');
  if (events.sql !== undefined) throw Error('Use query for SQL analysis');
  // Keep the original model schema; refuse explicit cross-project scopes.
  function checkScope(node) {
    if (!node || typeof node !== 'object') return;
    for (const [key, v] of Object.entries(node)) {
      if (key === 'projectId' && Number(v) !== projectId) throw Error('Cross-project native analysis is not supported');
      checkScope(v);
    }
  }
  checkScope({events,eventView});
  return {projectId,model,events,eventView};
}
export async function explore(command, opts, client, projects) {
  if (command === 'analysis-models') return MODELS;
  const id = Number(opts.project);
  const permitted = projects.some(p => p.projectId === id);
  if (opts.project !== undefined && !permitted) throw Error('Select a permitted project ID from projects');
  const accountCommand = ['history','query-result','bookmarks'].includes(command);
  if (!accountCommand && !permitted) throw Error('Select a permitted project ID from projects');
  const get = (endpoint, params = {}) => client.request('/v1/' + endpoint + '?' + new URLSearchParams(params));
  switch (command) {
    case 'history': {
      const rows = await get('ta/taIde/auth/listUserQueryHistory');
      if (!Array.isArray(rows)) throw Error('Invalid query history response');
      return rows.filter(r => projects.some(p => p.projectId === Number(r.projectId)) && (opts.project === undefined || Number(r.projectId) === id));
    }
    case 'query-result': {
      if (!opts['query-id']) throw Error('Provide --query-id');
      const rows = await get('ta/taIde/auth/listUserQueryHistory');
      const entry = rows.find(r => r.queryId === opts['query-id']);
      if (!entry || !projects.some(p => p.projectId === Number(entry.projectId)) || (opts.project !== undefined && Number(entry.projectId) !== id)) throw Error('Query not found in permitted recent history');
      const data = await get('ta/taIde/auth/getUserQueryHistoryResult',{queryId:entry.queryId,reportId:''});
      if (!Array.isArray(data?.rows)) throw Error('Historical query result has no rows');
      const returnedRowCount = data.rows.length;
      const result = {projectId:entry.projectId,...data,returnedRowCount,resultTruncated:Number(data.lineNumber)>returnedRowCount};
      if (opts.csv) { writeText(opts.csv,await client.downloadQueryResult(entry.queryId)); result.csvIsComplete=true; }
      return result;
    }
    case 'bookmarks': return get('ta/taIde/auth/bookmarkList');
    case 'tracking': {
      const data = await get('ta/bury/manage/info/count',{projectId:id,...windowParams(opts)});
      if (!Array.isArray(data?.list)) throw Error('Invalid tracking count response');
      return {projectId:id,...windowParams(opts),totalScope:'project',...data,list:opts.event ? data.list.filter(e=>e.data_name === opts.event) : data.list};
    }
    case 'tracking-errors': {
      if (!opts.event) throw Error('Provide --event (use #user for user attributes)');
      return {projectId:id,event:opts.event,...windowParams(opts),errors:await get('ta/bury/manage/info/getErrorDetail',{projectId:id,dataName:opts.event,...windowParams(opts)})};
    }
    case 'realtime': {
      const kind = opts.kind ?? 'correct';
      if (!['correct','error'].includes(kind)) throw Error('Realtime kind must be correct or error');
      if (kind==='error' && opts.event) throw Error('Realtime error rows aggregate multiple events; use --search or tracking-errors --event');
      const limit=integer(opts.limit,20,1,1000), offset=integer(opts.offset,0,0,1000);
      const response=await get('ta/bury/manage/live/' + (kind==='correct'?'getRecentCorrectData':'getLiveErrorData'),{projectId:id});
      if (!Array.isArray(response?.data)) throw Error('Invalid realtime data response');
      let rows=response.data;
      if (opts.event) rows=rows.filter(r=>r.data_name===opts.event);
      if (opts.search) rows=rows.filter(r=>JSON.stringify(r).toLowerCase().includes(opts.search.toLowerCase()));
      return {projectId:id,kind,fetchedAt:new Date().toISOString(),snapshotWindow:'recent up to 1000 records; error statistics refresh about every 10 minutes',serverTotal:response.num,sourceRowCount:response.data.length,filteredRowCount:rows.length,offset,limit,hasMore:offset+limit<rows.length,data:rows.slice(offset,offset+limit)};
    }
    case 'groups': {
      const pageNum=integer(opts.page,1,1,100000),pageSize=integer(opts['page-size'],100,1,1000);
      return client.request('/v1/ta/user/clusters/query?'+new URLSearchParams({projectId:id}),{data:{clusterTypes:['cluster_by_dynamic_condition','cluster_by_static_condition','cluster_by_result','cluster_by_import'],commonHeader:{projectId:id},pagerHeader:{pageNum,pageSize}}});
    }
    case 'analysis-config':
    case 'analysis-template':
    case 'analyze': {
      if ([opts['qp-file'],opts['report-id'],opts.events].filter(Boolean).length!==1) throw Error('Choose exactly one of --qp-file, --report-id or --events');
      if (command==='analysis-config' && (!opts.out || !opts['report-id'])) throw Error('analysis-config requires --report-id and --out');
      if (command==='analysis-template' && (!opts.out || !opts.events)) throw Error('analysis-template requires --events and --out');
      const raw=opts.events ? basicConfig(opts.model,id,opts.events.split(',').map(s=>s.trim()),windowParams(opts),(await client.events(id)).events) : opts['qp-file'] ? readJson(opts['qp-file']) : await client.report(id,opts['report-id']);
      const config=nativeConfig(raw,id,opts.model);
      if (opts.start !== undefined || opts.end !== undefined) {
        const dates=windowParams(opts);
        if (config.model===4) Object.assign(config.eventView,{from_date:dates.startTime,to_date:dates.endTime,recent_day:''});
        else Object.assign(config.eventView,dates,{recentDay:''});
      }
      if (command!=='analyze') return config;
      return {...config,fetchedAt:new Date().toISOString(),result:await client.runModel(id,config.model,{events:config.events,eventView:config.eventView})};
    }
  }
}

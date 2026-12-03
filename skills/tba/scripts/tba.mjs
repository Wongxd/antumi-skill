#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { sqlParameters } from './parameters.mjs';
import { EXTRA_COMMANDS, EXTRA_HELP, explore } from './explore.mjs';
import { DASHBOARD_COMMANDS, DASHBOARD_HELP, dashboards } from './dashboards.mjs';
import { isDeepStrictEqual } from 'node:util';

const ORIGIN = 'https://ntba.gte666.com';
function parse(argv) {
  const opts = {}, flags = new Set(['full-props', 'apply', 'help', 'resume']);
  const command = argv.shift() || 'help';
  while (argv.length) {
    const key = argv.shift();
    if (!key.startsWith('--')) throw Error(`Unexpected argument: ${key}`);
    if (key.slice(2) in opts) throw Error(`Duplicate option: ${key}`);
    opts[key.slice(2)] = flags.has(key.slice(2)) ? true : argv.shift();
    if (opts[key.slice(2)] === undefined) throw Error(`Missing value: ${key}`);
  }
  return { command, opts };
}
function emit(value, output) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (output) { fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true }); fs.writeFileSync(output, text); console.log(JSON.stringify({ saved: path.resolve(output) })); }
  else console.log(text);
}
export function checkSql(sql, parameters = []) {
  if (typeof sql !== 'string' || !sql.trim()) throw Error('SQL is empty');
  sqlParameters(sql, parameters);
  // Preserve quoted identifier tokens; discard only literals and comments.
  const code = sql.replace(/\$\{[^{}]+\}/g, '0').replace(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"/g, ' ');
  if (!/^\s*(SELECT|WITH)\b/i.test(code)) throw Error('Only SELECT/WITH queries are supported');
  if (code.trim().replace(/;\s*$/, '').includes(';')) throw Error('Only one SQL statement is supported');
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|MERGE|CALL|EXECUTE|GRANT|REVOKE|COPY|UNLOAD|INTO)\b/i.test(code)) throw Error('SQL must be read-only');
  if (sql.replace(/\$\{[^{}]+\}/g, '').includes('${')) throw Error('Invalid SQL placeholder');
  return sql.trim();
}
export function csvText(headers, rows) {
  const cell = x => '"' + String(x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : x).replaceAll('"', '""') + '"';
  return '\uFEFF' + [headers, ...rows].map(r => (Array.isArray(r) ? r : headers.map(h => r[h])).map(cell).join(',')).join('\r\n') + '\r\n';
}
function eventTableQuery(sql) { return /\bv_event_/i.test(sql); }
async function mapLimit(items, count, task) {
  const results = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, async () => {
    for (;;) { const i = next++; if (i >= items.length) return; results[i] = await task(items[i], i); }
  }));
  return results;
}
export class TbaClient {
  constructor(token, timeoutMs = 90000) { this.token = token; this.timeoutMs = timeoutMs; }
  async request(endpoint, body, method) {
    const response = await fetch(ORIGIN + endpoint, {
      method: method || (body ? 'POST' : 'GET'), redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Authorization: `bearer ${this.token}`, ...this.projectHeaders(endpoint, body), ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error(`TBA HTTP ${response.status}: ${endpoint.split('?')[0]}`);
    let result; try { result = await response.json(); } catch { throw Error('TBA returned non-JSON; check login/session'); }
    if (result.return_code !== 0) throw Error(`TBA code ${result.return_code}: ${result.return_message || 'request failed'}`);
    return result.data;
  }
  projectHeaders(endpoint, body) {
    const id = Number(new URL(endpoint, ORIGIN).searchParams.get('projectId') || (body instanceof FormData ? body.get('projectId') : body?.id));
    const project = this.permittedProjects?.find(p => p.projectId === id);
    return project ? { 'X-App-Id': project.appid, 'X-Bundle-Id': project.bundleId } : {};
  }
  async projects() { this.permittedProjects = (await this.request('/v1/oauth/check', { unused: 0 })).projectInfoList; return this.permittedProjects; }
  async readMetadata(endpoint, body) {
    for (let attempt = 0; ; attempt++) {
      try { return await this.request(endpoint, body); }
      catch (error) {
        if (attempt >= 2 || !/^TBA HTTP (429|502|503|504):/.test(error.message)) throw error;
        console.error(`Retry metadata read (${attempt + 1}/2): ${endpoint.split('?')[0]}`);
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }
  events(id) { return this.readMetadata(`/v1/ta/meta/searchMetaEvent?projectId=${id}`, { id, data: { commonHeader: { projectId: id } } }); }
  props(id, event) { return this.readMetadata(`/v1/ta/meta/listMetaEventProp?projectId=${id}`, { id, data: { commonHeader: { projectId: id }, eventId: event.eventId, eventName: event.eventName, eventType: event.eventType } }); }
  tables(id) { return this.readMetadata(`/v1/ta/taIde/auth/listProjectTable?projectId=${id}`); }
  columns(id, table) { return this.readMetadata('/v1/ta/taIde/auth/tableColumns?' + new URLSearchParams({ projectId: id, catalog: table.catalog, schema: table.schema, table: table.table })); }
  reports(id) { return this.request(`/v1/ta/event/reportlist?projectId=${id}`); }
  report(id, reportId) { return this.request('/v1/ta/event/reportsearch?' + new URLSearchParams({ projectId: id, reportId, searchSource: 'model_search' })); }
  async downloadQueryResult(queryId) {
    if (!/^[A-Za-z0-9_-]+$/.test(queryId || '')) throw Error('Invalid queryId');
    const response = await fetch(ORIGIN + '/v1/ta/taIde/auth/downloadUserQueryHistoryResult?queryId=' + encodeURIComponent(queryId), {
      headers: { Authorization: `bearer ${this.token}` }, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/csv')) throw Error(`TBA full-result download failed (HTTP ${response.status}); do not treat preview rows as complete`);
    return '\uFEFF' + (await response.text()).replace(/^\uFEFF/, '');
  }
  async query(id, sql, parameters = []) {
    checkSql(sql, parameters);
    const {sqlVoParams,sqlViewParams}=sqlParameters(sql,parameters);
    return this.runModel(id,10,{events:{sql,sqlVoParams},eventView:{_sqlViewParams:sqlViewParams}});
  }
  async runModel(id, model, qp) {
    const prefixes={0:'EVENT',1:'RETENTION',2:'FUNNEL',3:'PROPERTY',4:'TRACE',7:'SCATTER',10:'SQLIDE',12:'INTERVAL'};
    if (!Object.hasOwn(prefixes,model)) throw Error('Unsupported analysis model');
    return new Promise((resolve, reject) => {
      const requestId = 'WS_' + prefixes[model] + '@@' + crypto.randomUUID().replaceAll('-', '');
      const ws = new WebSocket(ORIGIN.replace('https:', 'wss:') + '/v1/ta-websocket/query/' + encodeURIComponent(this.token));
      let settled = false;
      const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); ws.close(); error ? reject(error) : resolve(value); };
      const timer = setTimeout(() => finish(Error('Query timed out; it may still run on TBA. Check history/status before resubmitting.')), this.timeoutMs);
      ws.onopen = () => ws.send(JSON.stringify(['data', { eventModel: model, projectId: id, qp: JSON.stringify(qp), querySource: model===10?'sqlIde':'module', requestId, searchSource: 'model_search' }, { channel: 'ta' }]));
      ws.onmessage = e => {
        let frame; try { frame = JSON.parse(e.data); } catch { return; }
        if (!Array.isArray(frame) || frame[0] !== 'data' || frame[1]?.requestId !== requestId) return;
        const message = frame[1], result = message.result;
        if (result) {
          if (result.return_code !== 0 || result.data == null || result.data?.isSuccess === false || (model===10 && result.data?.isSuccess !== true)) return finish(Error(`Query failed (${result.return_code}): ${result.data?.errorMsg || result.return_message || message.hintMsg || message.status}`));
          if (model!==10) return finish(null,{data:result.data,requestId});
          const returnedRowCount = result.data.rows?.length ?? 0;
          return finish(null, { ...result.data, requestId, returnedRowCount, resultTruncated: Number(result.data.lineNumber) > returnedRowCount });
        }
        if (message.progress === 100 || ['failed', 'error', 'fail', 'cancelled', 'canceled', 'success'].includes(message.status)) finish(Error(`Query ended without results: ${message.hintMsg || message.status}`));
      };
      ws.onerror = () => finish(Error('TBA WebSocket connection failed; check session and network'));
      ws.onclose = () => { if (!settled) finish(Error('TBA WebSocket closed before a final result')); };
    });
  }
}
export function tokenFrom(opts = {}) {
  const explicit = ['credentials-file', 'token-file', 'credentials-md'].filter(key => Object.hasOwn(opts, key));
  if (explicit.length > 1) throw Error('Select only one credential source');
  if (explicit.some(key => typeof opts[key] !== 'string' || !opts[key].trim())) throw Error('Selected credential source requires a file path');
  let token;
  if (opts['token-file']) token = fs.readFileSync(opts['token-file'], 'utf8');
  if (opts['credentials-md']) {
    const match = fs.readFileSync(opts['credentials-md'], 'utf8').match(/Authorization:\s*bearer\s+([^'\s]+)/i);
    if (!match) throw Error('No bearer token found in the selected credentials document');
    token = match[1];
  }
  if (!explicit.length && process.env.TBA_TOKEN !== undefined) token = process.env.TBA_TOKEN;
  if (token === undefined) {
    const filename = opts['credentials-file'] || path.join(os.homedir(), '.config', 'tba', 'credentials.json');
    let credentials;
    try { credentials = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')); }
    catch { throw Error('Cannot read selected TBA credentials JSON; expected ~/.config/tba/credentials.json or --credentials-file PATH'); }
    if (credentials.baseUrl !== ORIGIN) throw Error('Credentials baseUrl does not match this TBA instance');
    token = credentials.accessToken;
  }
  if (typeof token !== 'string' || !token.replace(/^bearer\s+/i, '').trim()) throw Error('Selected TBA credential source contains no access token');
  return token.replace(/^bearer\s+/i, '').trim();
}
const HELP = `TBA helper (Node.js 22+ with fetch and WebSocket)\n
Authentication: ~/.config/tba/credentials.json by default; TBA_TOKEN or --credentials-file PATH, --token-file PATH, --credentials-md PATH can select another source. The selected source failing never triggers a switch.\n
projects [--out PATH]\n
events --project ID [--out PATH]\n
props --project ID --event EXACT_NAME [--out PATH]\n
tables --project ID [--out PATH]\n
columns --project ID --table EXACT_NAME [--out PATH]\n
catalog --project ID|all [--full-props] [--resume] --out PATH\n
query --project ID --sql-file PATH [--out JSON_PATH] [--csv CSV_PATH]\n
reports --project ID [--out PATH]\n
report --project ID --report-id ID [--out PATH]\n
report-plan --project ID --sql-file PATH --name NAME --description TEXT [--events EVENT1,EVENT2] --out PLAN_JSON\n
report-save --plan PLAN_JSON --apply [--out RECEIPT_JSON]\n
report-plan executes SELECT to validate it but does not save a remote report.\n
report-save creates a new report and verifies it by reading it back; it never overwrites.\n
--timeout-seconds N (default 90, max 600). Metadata retries transient HTTP failures at most twice; queries and report saves never retry.
${EXTRA_HELP}${DASHBOARD_HELP}`;
export async function main(argv) {
  const { command, opts } = parse([...argv]);
  if (command === 'help' || opts.help) { console.log(HELP); return; }
  const allowed = new Set(['projects','events','props','tables','columns','catalog','query','reports','report','report-plan','report-save',...EXTRA_COMMANDS,...DASHBOARD_COMMANDS]);
  if (!allowed.has(command)) throw Error('Unknown command; use help');
  if (command === 'analysis-models') { emit(await explore(command,opts,undefined,[]),opts.out); return; }
  const seconds = Number(opts['timeout-seconds'] || 90);
  if (!(seconds >= 1 && seconds <= 600)) throw Error('Timeout must be 1..600 seconds');
  if (command === 'report-save' && !opts.apply) throw Error('report-save requires --apply');
  if (command === 'dashboard-save' && (!opts.apply || !opts.out)) throw Error('dashboard-save requires --apply and --out RECEIPT');
  let plan;
  if (command === 'report-save') { plan = JSON.parse(fs.readFileSync(opts.plan, 'utf8')); opts.project = plan.projectId; }
  const client = new TbaClient(tokenFrom(opts), seconds * 1000), projects = await client.projects();
  if (!Array.isArray(projects)) throw Error('Project permission response is invalid');
  if (command === 'projects') { emit(projects, opts.out); return; }
  if (DASHBOARD_COMMANDS.has(command)) { emit(await dashboards(command,opts,client,projects),opts.out); return; }
  if (EXTRA_COMMANDS.has(command)) { emit(await explore(command,opts,client,projects),opts.out); return; }
  const all = command === 'catalog' && opts.project === 'all';
  const id = Number(opts.project);
  if (!all && (!Number.isSafeInteger(id) || !projects.some(p => p.projectId === id))) throw Error('Select a permitted project ID from projects');
  const parameters = opts['params-file'] ? JSON.parse(fs.readFileSync(opts['params-file'],'utf8').replace(/^\uFEFF/,'')) : [];
  const sql = ['query','report-plan'].includes(command) ? checkSql(fs.readFileSync(opts['sql-file'], 'utf8'),parameters) : undefined;
  let result;
  switch (command) {
    case 'events': result = await client.events(id); break;
    case 'props': {
      const events = (await client.events(id)).events, event = events.find(e => e.eventName === opts.event);
      if (!event) throw Error('Event not found; use the exact eventName from events');
      result = { projectId: id, event, properties: await client.props(id, event) }; break;
    }
    case 'tables': result = await client.tables(id); break;
    case 'columns': {
      const table = (await client.tables(id)).find(t => t.table === opts.table);
      if (!table) throw Error('Table not found in permitted project tables');
      result = { table, columns: await client.columns(id, table) }; break;
    }
    case 'catalog': {
      if (!opts.out) throw Error('catalog requires --out to preserve progress');
      const selected = all ? projects : projects.filter(p => p.projectId === id);
      const checkpoints = path.resolve(opts.out) + '.projects'; fs.mkdirSync(checkpoints, { recursive: true });
      result = { origin: ORIGIN, fetchedAt: new Date().toISOString(), fullEventProperties: Boolean(opts['full-props']), projects: await mapLimit(selected, 3, async project => {
        const pid = project.projectId;
        const checkpoint = path.join(checkpoints, `${pid}.json`);
        if (opts.resume && fs.existsSync(checkpoint)) {
          const prior = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
          if (prior.origin === ORIGIN && prior.projectId === pid && prior.fullEventProperties === Boolean(opts['full-props']) && prior.complete === true) {
            console.error(`Resumed ${pid} from ${prior.fetchedAt}`); return prior;
          }
        }
        try {
        const [eventData, tables] = await Promise.all([client.events(pid), client.tables(pid)]);
        if (!Array.isArray(eventData.events) || !Array.isArray(tables)) throw Error(`Invalid metadata for project ${pid}`);
        const tableSchemas = await mapLimit(tables, 1, async table => ({ ...table, columns: await client.columns(pid, table) }));
        const events = opts['full-props'] ? await mapLimit(eventData.events, 2, async event => ({ ...event, properties: await client.props(pid, event) })) : eventData.events;
        console.error(`Indexed ${pid}: ${events.length} events, ${tables.length} tables${opts['full-props'] ? ', with event properties' : ''}`);
        const completed = { ...project, origin: ORIGIN, fetchedAt: new Date().toISOString(), fullEventProperties: Boolean(opts['full-props']), complete: true, events, tables: tableSchemas };
        fs.writeFileSync(checkpoint, JSON.stringify(completed, null, 2)); return completed;
        } catch (error) { console.error(`Project ${pid} incomplete: ${error.message}`); return { ...project, complete: false, error: error.message }; }
      }) };
      result.complete = result.projects.every(p => p.complete);
      if (!result.complete) process.exitCode = 1;
      break;
    }
    case 'query': {
      result = { projectId: id, projectName: projects.find(p => p.projectId === id).projectName, sql, fetchedAt: new Date().toISOString(), ...(await client.query(id, sql,parameters)) };
      if (result.resultTruncated) console.error(`TBA preview contains ${result.returnedRowCount} of ${result.lineNumber} rows. Use --csv for the full result.`);
      if (opts.csv) {
        const csv = result.resultTruncated ? await client.downloadQueryResult(result.queryId) : csvText(result.headers, result.rows);
        fs.mkdirSync(path.dirname(path.resolve(opts.csv)), { recursive: true }); fs.writeFileSync(opts.csv, csv); result.csvIsComplete = true;
      }
      break;
    }
    case 'reports': result = await client.reports(id); break;
    case 'report': result = await client.report(id, opts['report-id']); break;
    case 'report-plan': {
      if (!opts.out || !opts.name || !opts.description) throw Error('Provide --out, --name and --description');
      if (opts.name.length > 80 || opts.description.length > 80) throw Error('Report name/description must be <=80 characters');
      const requiredEvents = [...new Set((opts.events || '').split(',').map(s => s.trim()).filter(Boolean))];
      const known = (await client.events(id)).events.map(e => e.eventName);
      if ((eventTableQuery(sql) && !requiredEvents.length) || requiredEvents.some(e => !known.includes(e))) throw Error('Event-table reports require verified event names in --events; user-table-only reports may use an empty list');
      const data = await client.query(id, sql,parameters);
      const {sqlVoParams,sqlViewParams}=sqlParameters(sql,parameters);
      const qp = { events: { sql, sqlVoParams }, eventView: { requireReferredProjectPrivilege: null, requiredEvents, sqlViewParams } };
      result = { origin: ORIGIN, projectId: id, projectName: projects.find(p => p.projectId === id).projectName, reportModel: 10, reportName: opts.name, reportDesc: opts.description, cacheSeconds: 0, queryDurationMs: data.elapsedTimeMillis, qp, verifiedQueryId: data.queryId, preparedAt: new Date().toISOString(), headers: data.headers, rowCount: data.rows.length };
      break;
    }
    case 'report-save': {
      if (plan.origin !== ORIGIN || plan.reportModel !== 10 || !plan.reportName || !plan.reportDesc || plan.reportName.length > 80 || plan.reportDesc.length > 80 || plan.cacheSeconds !== 0) throw Error('Invalid report plan');
      const events = (await client.events(id)).events.map(e => e.eventName), required = plan.qp?.eventView?.requiredEvents;
      if (!Array.isArray(required) || (eventTableQuery(plan.qp?.events?.sql || '') && !required.length) || required.some(e => !events.includes(e))) throw Error('Report plan requiredEvents are invalid');
      const planParameters=plan.qp?.eventView?.sqlViewParams;
      const normalized=sqlParameters(plan.qp?.events?.sql || '',planParameters);
      if (JSON.stringify(normalized.sqlVoParams.map(p=>[p.paramName,p.paramType])) !== JSON.stringify(plan.qp?.events?.sqlVoParams?.map(p=>[p.paramName,p.paramType]))) throw Error('Report parameter definitions differ from their values');
      checkSql(plan.qp.events.sql,planParameters);
      const existing = await client.reports(id);
      if (existing.some(r => r.reportName === plan.reportName)) throw Error('A report with this name exists; refusing to create a duplicate');
      const verification = await client.query(id, plan.qp.events.sql,planParameters);
      const form = new FormData();
      for (const [key, value] of Object.entries({ projectId: id, reportModel: 10, reportName: plan.reportName, reportDesc: plan.reportDesc, cacheSeconds: 0, queryDurationMs: verification.elapsedTimeMillis, qp: JSON.stringify(plan.qp) })) form.append(key, String(value));
      const saved = await client.request('/v1/ta/event/reportsave', form);
      // If verification fails, do not retry the mutation: inspect reportlist first.
      const matches = (await client.reports(id)).filter(r => r.reportName === plan.reportName);
      if (matches.length !== 1) throw Error('Report save returned success but readback is ambiguous. Do not resave; inspect reports.');
      const readback = await client.report(id, matches[0].reportId);
      const storedEvents = typeof readback.events === 'string' ? JSON.parse(readback.events) : readback.events;
      if (storedEvents?.sql !== plan.qp.events.sql) throw Error('Report created but SQL readback differs. Do not resave; inspect report.');
      if (planParameters.length) {
        const storedView=typeof readback.eventView==='string'?JSON.parse(readback.eventView):readback.eventView;
        if (!isDeepStrictEqual(storedEvents.sqlVoParams,plan.qp.events.sqlVoParams) || !isDeepStrictEqual(storedView?.sqlViewParams,planParameters)) throw Error('Report created but parameter readback differs. Do not resave; inspect report.');
      }
      result = { projectId: id, reportId: matches[0].reportId, reportName: plan.reportName, verified: true, saved }; break;
    }
  }
  emit(result, opts.out);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    const message = String(error.message).replace(/(\/query\/)[^\s/?]+/g, '$1[REDACTED]').replace(/bearer\s+[^\s]+/gi, 'bearer [REDACTED]');
    console.error(message); process.exitCode = 1;
  });
}

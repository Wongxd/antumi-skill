// TBA SQL editor parameter wire format. Values stay in the query payload.
const TYPES = new Set(['Variable', 'PartDate', 'Number', 'Text', 'Time']);
const QUOTAS = new Set(['C00','C01','C02','C020','C03','C030','C04','C05','C06','C07','C08','C11','C12','C30','C31']);
export function dateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/.test(value) || !Number.isFinite(Date.parse(value.replace(' ', 'T') + (value.length === 10 ? 'T00:00:00Z' : 'Z')))) throw Error('Expected an explicit date/time: YYYY-MM-DD [HH:mm[:ss]]');
  const canonical=new Date(value.replace(' ','T')+(value.length===10?'T00:00:00Z':'Z')).toISOString().replace('T',' ');
  if (canonical.slice(0,value.length)!==value) throw Error('Invalid calendar date/time');
  return value;
}
export function sqlParameters(sql, values = []) {
  if (!Array.isArray(values)) throw Error('SQL params file must contain an array of parameter objects');
  const tokens = [...sql.matchAll(/\$\{([^{}]+)\}/g)].map(m => {
    const parts = m[1].split(':');
    const [type, name] = parts.length === 1 ? ['Variable', parts[0]] : parts;
    if (parts.length > 2 || !TYPES.has(type) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw Error('Invalid SQL parameter placeholder');
    return `${type}:${name}`;
  });
  const unique = [...new Set(tokens)];
  const byKey = new Map();
  for (const p of values) {
    if (!p || typeof p !== 'object' || !TYPES.has(p.paramType) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.paramName)) throw Error('Invalid SQL parameter definition');
    const key = `${p.paramType}:${p.paramName}`;
    if (byKey.has(key)) throw Error('Duplicate SQL parameter');
    if (p.paramType === 'Variable') {
      // Variables can appear in identifiers; never accept arbitrary SQL fragments.
      if (typeof p.paramExpress !== 'string' || !/^[A-Za-z0-9_]+(?:[.:-][A-Za-z0-9_]+)*$/.test(p.paramExpress)) throw Error('Variable values must be identifier/number/date tokens, not SQL fragments');
    } else if (p.paramType === 'PartDate') {
      dateTime(p.startTime); dateTime(p.endTime);
      if (p.startTime > p.endTime) throw Error('Parameter date range is reversed');
      if (p.recentDay) throw Error('Use explicit parameter dates and recentDay=""; relative-date UI expansion is not implicit');
    } else {
      if (!QUOTAS.has(p.quota)) throw Error('Unsupported SQL parameter quota');
      if (p.paramType === 'Time') {
        if (!['C020','C030','C06','C04','C05'].includes(p.quota)) throw Error('Unsupported Time quota');
        if (['C020','C06'].includes(p.quota)) dateTime(p.startTime);
        if (['C030','C06'].includes(p.quota)) dateTime(p.endTime);
        if (p.quota === 'C06' && p.startTime > p.endTime) throw Error('Parameter time range is reversed');
      } else if (!['C04','C05'].includes(p.quota)) {
        const expressions = Array.isArray(p.paramExpress) ? p.paramExpress : [p.paramExpress];
        if (!expressions.length || expressions.some(v => p.paramType === 'Number' ? !/^-?\d+(?:\.\d+)?$/.test(String(v)) : typeof v !== 'string')) throw Error('Invalid typed SQL parameter value');
        if (p.paramType === 'Number' && !['C00','C01','C02','C020','C03','C030','C06'].includes(p.quota)) throw Error('Unsupported Number quota');
        if (p.quota === 'C06' && expressions.length !== 2) throw Error('Range parameters require exactly two values');
      }
    }
    const {paramName, paramType, paramExpress, quota, startTime, endTime, recentDay, startToNow} = p;
    byKey.set(key, {paramName, paramType, ...(paramExpress !== undefined ? {paramExpress} : {}), ...(quota !== undefined ? {quota} : {}), ...(startTime !== undefined ? {startTime} : {}), ...(endTime !== undefined ? {endTime} : {}), ...(recentDay !== undefined ? {recentDay} : {}), ...(startToNow !== undefined ? {startToNow} : {})});
  }
  if (unique.length !== byKey.size || unique.some(key => !byKey.has(key))) throw Error('SQL placeholders and parameter definitions must match exactly');
  const sqlVoParams = unique.map(key => { const p = values.find(p => `${p.paramType}:${p.paramName}` === key); return {paramName:p.paramName,paramType:p.paramType,paramDisplay:p.paramDisplay || '',paramRemark:p.paramRemark || ''}; });
  return { sqlVoParams, sqlViewParams: unique.map(key => byKey.get(key)) };
}

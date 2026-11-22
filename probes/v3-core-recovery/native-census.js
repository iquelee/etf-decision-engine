'use strict';
// Analyze already-collected, redacted native pages. No fetching or effects.
const assert=require('assert'),{timestamp}=require('../v3-core-platform/parse-provider-logs');
const {environment,producers}=require('./quiescence-plan');
const localTime=ms=>new Date(ms+8*3600000).toISOString().slice(0,19).replace('T',' ');
function query(functionName,start,end,context=null){return {EnvId:environment,StartTime:localTime(start),EndTime:localTime(end),
  QueryString:'(src:app OR src:system) AND function_name:"'+functionName+'"',Limit:100,Sort:'asc',UseLucene:true,Context:context||''};}
function redact(row){
  const r={};for(const k of ['functionName','namespace','functionId','requestId','retryNum','providerSrc','requestSource','statusCode','retCode','timestamp','eventType'])r[k]=row[k];
  const id=row.requestId,log=row.log;assert(typeof id==='string'&&/^[A-Za-z0-9_:-]{1,200}$/.test(id)&&typeof log==='string');
  r.log='[REDACTED_NON_LIFECYCLE]';
  if(row.providerSrc==='system'){
    if(log==='START RequestId: '+id||log==='END RequestId: '+id)r.log=log;
    else if(log.startsWith('Report RequestId: '+id+' '))r.log='Report RequestId: '+id+' [SYSTEM_REPORT]';
    else if(log.startsWith('Init Report RequestId: '+id+' '))r.log='Init Report RequestId: '+id+' [SYSTEM_INIT_REPORT]';
  }return r;
}
function collect({pages,functions,cutoffMs,nowMs}){
  assert(Array.isArray(pages)&&pages.length>=14&&pages.length<=256&&Array.isArray(functions)&&functions.length===14);
  assert(Number.isSafeInteger(cutoffMs)&&Number.isSafeInteger(nowMs)&&nowMs>=cutoffMs);
  const names=producers.flatMap(p=>[p,p+'Node24']);assert.deepStrictEqual(functions.map(f=>f.FunctionName).sort(),[...names].sort());
  assert(pages.every(p=>names.includes(p.functionName)));
  const queryIds=new Set(),rows=[];
  for(const name of names){const own=pages.filter(p=>p.functionName===name);assert(own.length>0);
    const windows=[...new Set(own.map(p=>p.windowStartMs+':'+p.windowEndMs))].map(key=>{
      const [start,end]=key.split(':').map(Number);return{start,end,pages:own.filter(p=>p.windowStartMs===start&&p.windowEndMs===end)};
    }).sort((a,b)=>a.start-b.start);
    assert(windows[0].start<=cutoffMs-900000&&windows.at(-1).end>=nowMs-1000);
    for(let w=0;w<windows.length;w++){const {start,end,pages:group}=windows[w];
      assert(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&end>=start&&end-start<=86400000&&end<=nowMs);
      if(w)assert(start<=windows[w-1].end&&start>=windows[w-1].end-1000,'no query-window gaps or broad overlap');
      let cursor=null;
      for(let i=0;i<group.length;i++){const p=group[i];assert(p.success===true&&p.environment===environment&&p.context_in===cursor);
        assert.deepStrictEqual(p.query,query(name,start,end,cursor),'no status/request-id/source narrowing of census query');
        assert(typeof p.queryRequestId==='string'&&p.queryRequestId&&!queryIds.has(p.queryRequestId));queryIds.add(p.queryRequestId);
        assert(p.data&&Array.isArray(p.data.logs)&&p.data.count===p.data.logs.length&&p.data.count<=100);
        assert(p.data.hasMore===(i<group.length-1));if(p.data.hasMore){assert(typeof p.data.context==='string'&&p.data.context&&p.data.context!==cursor);cursor=p.data.context;}
        for(const r of p.data.logs){assert(r.functionName===name&&r.namespace===environment&&r.functionId===functions.find(f=>f.FunctionName===name).FunctionId);
          assert(typeof r.requestId==='string'&&/^[A-Za-z0-9_:-]{1,200}$/.test(r.requestId));
          assert(typeof r.retryNum==='string'&&/^\d+$/.test(r.retryNum)&&Number.isSafeInteger(Number(r.retryNum)));
          assert(['app','system'].includes(r.providerSrc)&&typeof r.requestSource==='string'&&r.requestSource.length<=80);
          assert(typeof r.statusCode==='string'&&/^\d+$/.test(r.statusCode)&&typeof r.retCode==='string'&&/^-?\d+$/.test(r.retCode));
          const ms=timestamp(r.timestamp);assert(ms>=start&&ms<=end+1000);
          assert(typeof r.log==='string'&&(r.log==='[REDACTED_NON_LIFECYCLE]'||
            (r.providerSrc==='system'&&['START RequestId: '+r.requestId,'END RequestId: '+r.requestId,
              'Report RequestId: '+r.requestId+' [SYSTEM_REPORT]','Init Report RequestId: '+r.requestId+' [SYSTEM_INIT_REPORT]'].includes(r.log))),
            'business responses/events must be redacted before persistence');
          if(r.requestSource==='')assert(r.providerSrc==='system'&&r.eventType==='0'&&r.log.startsWith('Init Report RequestId: '+r.requestId+' '));
          rows.push(r);
        }
      }
    }
  }
  const attempts=new Map();for(const r of rows){const key=[r.functionName,r.requestId,r.retryNum].join('|');if(!attempts.has(key))attempts.set(key,[]);attempts.get(key).push(r);}
  const terminals=[];
  for(const list of attempts.values()){
    const id=list[0].requestId,one=kind=>{const found=list.filter(r=>kind==='Report'?r.log.startsWith('Report RequestId: '+id+' '):r.log===kind+' RequestId: '+id);assert(found.length===1);return found[0];};
    const start=one('START'),end=one('END'),report=one('Report');assert(timestamp(end.timestamp)>=timestamp(start.timestamp)&&timestamp(report.timestamp)>=timestamp(end.timestamp));
    assert(end.statusCode===report.statusCode&&end.retCode===report.retCode&&end.statusCode!=='202');
    const sources=new Set(list.filter(r=>r.requestSource!=='').map(r=>r.requestSource));assert(sources.size===1);
    terminals.push({function_name:list[0].functionName,request_id:id,retry_num:Number(list[0].retryNum),
      start_ms:timestamp(start.timestamp),end_ms:timestamp(end.timestamp),status:end.statusCode,ret:end.retCode});
  }
  return{full_pagination:true,all_executions_terminal:true,nonterminal_count:0,full_rows:rows.length,
    terminal_attempts:terminals,query_request_ids:[...queryIds],window_start_ms:Math.min(...pages.map(p=>p.windowStartMs)),
    window_end_ms:Math.min(...names.map(n=>Math.max(...pages.filter(p=>p.functionName===n).map(p=>p.windowEndMs))))};
}
module.exports={collect,redact,query};

'use strict';
const assert=require('assert'),{EventEmitter}=require('events');
const t=require('../probes/v3-core-recovery/upload-transport'),old=require('../probes/v3-core-recovery/continuation-policy').legacy;
const {fixture,copy}=require('./helpers/core-upload-fixture');
async function main(){let cases=0,requests=0;const f=fixture();
  const p=t.prepare(f);assert.equal(p.headers['x-cos-security-token'],f.token);assert.equal(p.public.header_format,'KEY_VALUE_ARRAY');cases++;
  const object={...f,capability:{...f.capability,uploadHeaders:{'X-Cos-Security-Token':f.token}}};
  assert.equal(t.prepare(object).headers['x-cos-security-token'],f.token);cases++;
  const permanent={...f,capability:{...f.capability,uploadHeaders:[]}};const u=new URL(permanent.capability.uploadUrl);
  u.searchParams.set('q-header-list','host');permanent.capability.uploadUrl=u.href;assert.deepStrictEqual(t.prepare(permanent).public.header_names,[]);cases++;
  // Exact original defect, before any https.request can be constructed.
  assert.throws(()=>old.put(f));cases++;
  for(const change of [
    x=>{x.capability.uploadHeaders.push({...x.capability.uploadHeaders[0]});},
    x=>{x.capability.uploadHeaders[0].Value+='\r\ninjected: yes';},x=>{x.capability.uploadHeaders=[{Key:'Host',Value:'other'}];},
    x=>{x.capability.uploadHeaders=[{Key:'x-cos-security-token',Value:5}];},x=>{x.capability.uploadHeaders=null;},
    x=>{x.capability.uploadHeaders=[];},x=>{x.capability.extra=true;},x=>{x.bucketFull='wrong-1234';},
    x=>{x.selection.cosBucketRegion='ap-guangzhou';},x=>{x.selection.cosObjectName+='x';},x=>{x.receipt.zip_bytes++;},
    x=>{x.nowMs+=241000;},x=>{x.nowMs-=3000;},
    x=>{const u=new URL(x.capability.uploadUrl);u.searchParams.append('q-ak','duplicate');x.capability.uploadUrl=u.href;},
    x=>{const u=new URL(x.capability.uploadUrl);u.searchParams.set('q-signature','invalid');x.capability.uploadUrl=u.href;},
    x=>{const u=new URL(x.capability.uploadUrl);u.username='user';x.capability.uploadUrl=u.href;},
    x=>{const u=new URL(x.capability.uploadUrl);u.hash='fragment';x.capability.uploadUrl=u.href;},
  ]){const x={...f,capability:copy(f.capability),selection:copy(f.selection),receipt:copy(f.receipt)};change(x);assert.throws(()=>t.prepare(x));cases++;}
  function request(mode,inspect=()=>{}){return(url,options,callback)=>{requests++;inspect(url,options);
    const req=new EventEmitter();req.setTimeout=(ms,fn)=>{assert.equal(ms,60000);req.timeout=fn;};
    req.destroy=e=>queueMicrotask(()=>req.emit('error',e));
    req.end=bytes=>{assert(bytes.equals(f.bytes));queueMicrotask(()=>{req.emit('finish');
      if(mode==='timeout'){req.timeout();return;}if(mode==='socket'){const e=Error(f.token+' '+f.capability.uploadUrl);e.code='ECONNRESET';req.emit('error',e);return;}
      const res=new EventEmitter();res.statusCode=mode==='403'?403:200;
      res.headers={etag:mode==='bad-etag'?f.token:'"'+f.receipt.zip_md5+'"','x-cos-request-id':'cos:offline:request'};
      res.resume=()=>queueMicrotask(()=>{if(mode==='403')res.emit('data',Buffer.from('<Code>AccessDenied</Code><Message>'+f.token+'</Message>'));
        res.emit('end');if(mode==='double')req.emit('error',Error('late'));});callback(res);
    });};return req;};}
  for(const mode of ['200','403','bad-etag','double','socket','timeout']){const records=[],before=requests;
    const upload=t.createUploader({request:request(mode,(_,options)=>assert.equal(options.headers['x-cos-security-token'],f.token)),record:r=>records.push(r),now:()=>f.nowMs});
    if(['socket','timeout'].includes(mode))await assert.rejects(upload(f));else{const r=await upload(f);assert.equal(r.http_status,mode==='403'?403:200);
      if(mode==='403')assert.equal(r.error_code,'AccessDenied');if(mode==='bad-etag')assert.equal(r.etag,null);}
    assert.equal(requests,before+1);assert.equal(records.length,1);const text=JSON.stringify(records);
    assert(!text.includes(f.token)&&!text.includes(f.capability.uploadUrl)&&!text.includes('q-signature'));cases++;
  }
  let before=requests;await assert.rejects(t.createUploader({request:request('200'),record:()=>{throw Error('disk');},now:()=>f.nowMs})(f));assert.equal(requests,before+1);cases++;
  const rejected=[];before=requests;await assert.rejects(t.createUploader({request:request('200'),record:r=>rejected.push(r),now:()=>f.nowMs+301000})(f));
  assert.equal(requests,before);assert.equal(rejected[0].request_created,false);cases++;
  console.log(JSON.stringify({status:'PASS_OFFLINE_UPLOAD_TRANSPORT',cases,mocked_puts:requests,real_network_calls:0,raw_capabilities_persisted:false,runtime:process.version}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});

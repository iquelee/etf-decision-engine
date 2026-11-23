'use strict';
// Host-side COS PUT only. Capabilities stay in RAM; observations are enums,
// public object identity, HTTP status/ETag/request ID and byte counts only.
const assert=require('assert'),crypto=require('crypto'),https=require('https');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
class UploadError extends Error{constructor(reason,detail={}){super(reason);this.reason=reason;this.safe={reason,...detail};}}
function demand(value,reason){if(!value)throw new UploadError(reason);}
function headers(input){
  const list=Array.isArray(input)?input:Object.entries(input||{}).map(([Key,Value])=>({Key,Value}));
  demand(Array.isArray(input)||input&&Object.getPrototypeOf(input)===Object.prototype,'HEADER_CONTAINER_INVALID');
  const found=new Set(),out=Object.create(null);
  for(const row of list){demand(row&&Object.keys(row).sort().join(',')==='Key,Value','HEADER_ROW_INVALID');
    demand(typeof row.Key==='string'&&typeof row.Value==='string','HEADER_TYPE_INVALID');const key=row.Key.toLowerCase();
    demand(key==='x-cos-security-token','HEADER_NAME_NOT_ALLOWED');demand(!found.has(key),'HEADER_DUPLICATE');found.add(key);
    demand(row.Value.length>0&&row.Value.length<=16384&&!/[\r\n\x00]/.test(row.Value),'HEADER_VALUE_INVALID');out[key]=row.Value;
  }return out;
}
function prepare({capability,selection,receipt,bytes,bucketFull,nowMs=Date.now(),minimumRemainingSeconds=60}){
  demand(capability&&Object.keys(capability).every(k=>['step','uploadUrl','uploadHeaders'].includes(k)),'CAPABILITY_SHAPE_INVALID');
  let url;try{url=new URL(capability.uploadUrl);}catch(_){throw new UploadError('UPLOAD_URL_INVALID');}
  demand(url.protocol==='https:'&&url.username===''&&url.password===''&&url.hash===''&&url.port==='','UPLOAD_URL_AUTHORITY_INVALID');
  demand(url.hostname===bucketFull+'.cos.ap-shanghai.myqcloud.com','UPLOAD_HOST_MISMATCH');
  demand(selection&&selection.cosBucketRegion==='ap-shanghai'&&selection.cosBucketName===bucketFull.replace(/-\d+$/,''),'UPLOAD_SELECTION_MISMATCH');
  demand(decodeURIComponent(url.pathname)==='/'+selection.cosObjectName,'UPLOAD_KEY_MISMATCH');
  demand(/^fnzip-upload\/\d{10}-[a-f0-9]{16}\/[A-Za-z0-9_-]{1,64}\.zip$/.test(selection.cosObjectName),'UPLOAD_KEY_INVALID');
  const allowed=['q-sign-algorithm','q-ak','q-sign-time','q-key-time','q-header-list','q-url-param-list','q-signature'];
  demand([...url.searchParams.keys()].length===allowed.length&&allowed.every(k=>url.searchParams.getAll(k).length===1),'SIGNED_QUERY_SHAPE_INVALID');
  demand(url.searchParams.get('q-sign-algorithm')==='sha1'&&url.searchParams.get('q-url-param-list')==='','SIGNED_QUERY_POLICY_INVALID');
  demand(/^[A-Za-z0-9]{8,200}$/.test(url.searchParams.get('q-ak'))&&/^[a-f0-9]{40}$/.test(url.searchParams.get('q-signature')),'SIGNED_QUERY_VALUES_INVALID');
  const time=url.searchParams.get('q-sign-time'),keyTime=url.searchParams.get('q-key-time');demand(time===keyTime&&/^\d{10};\d{10}$/.test(time),'SIGNED_TIME_INVALID');
  const [from,to]=time.split(';').map(Number),now=Math.floor(nowMs/1000);
  demand(from<=now&&to>from&&to-from<=301,'SIGNED_TIME_RANGE_INVALID');
  demand(to-now>=minimumRemainingSeconds,'CAPABILITY_EXPIRED_OR_TOO_SHORT');
  const normalized=headers(capability.uploadHeaders),signed=url.searchParams.get('q-header-list').split(';');
  demand(signed.length>0&&signed[0]==='host'&&new Set(signed).size===signed.length&&signed.every(k=>['host','x-cos-security-token'].includes(k)),'SIGNED_HEADER_POLICY_INVALID');
  demand(signed.includes('x-cos-security-token')===Object.hasOwn(normalized,'x-cos-security-token'),'SIGNED_TOKEN_HEADER_MISMATCH');
  demand(Buffer.isBuffer(bytes)&&bytes.length===receipt.zip_bytes&&sha(bytes)===receipt.zip_sha256&&crypto.createHash('md5').update(bytes).digest('hex')===receipt.zip_md5,'LOCAL_PACKAGE_MISMATCH');
  return{url,headers:{...normalized,'Content-Type':'application/zip','Content-Length':String(bytes.length)},
    public:{header_format:Array.isArray(capability.uploadHeaders)?'KEY_VALUE_ARRAY':'OBJECT',header_names:Object.keys(normalized),hostname:url.hostname,
      object_key:selection.cosObjectName,expires_at:new Date(to*1000).toISOString(),remaining_seconds:to-now,zip_bytes:bytes.length}};
}
const safeCode=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,100}$/.test(x)?x:null;
function createUploader({request=https.request,record,now=()=>Date.now()}){
  assert(typeof request==='function'&&typeof record==='function');
  return async input=>{
    let p;try{p=prepare({...input,nowMs:now()});}catch(e){const safe=e instanceof UploadError?e.safe:{reason:'CAPABILITY_PREFLIGHT_REJECTED'};
      await record({phase:'PREFLIGHT_REJECTED',request_created:false,...safe});throw new UploadError(safe.reason);}
    return new Promise((resolve,reject)=>{let created=false,finished=false,settled=false,deadline;
      const finish=async(error,value)=>{if(settled)return;settled=true;clearTimeout(deadline);
        const observation={phase:error?'TRANSPORT_ERROR':'HTTP_RESPONSE',request_created:created,request_body_finished:finished,...p.public,
          ...(error?{error_code:safeCode(error.code)||'UNCLASSIFIED_TRANSPORT_ERROR'}:value)};
        try{await record(observation);}catch(_){reject(new UploadError('TRANSPORT_OBSERVATION_PERSIST_FAILED'));return;}
        if(error)reject(new UploadError('UPLOAD_OUTCOME_UNKNOWN',observation));else resolve(value);
      };
      try{const req=request(p.url,{method:'PUT',headers:p.headers},res=>{let responseBytes=0,small='';
          res.on('data',b=>{responseBytes+=b.length;if(small.length<8192)small+=b.toString('utf8').slice(0,8192-small.length);});
          res.on('error',e=>finish(e));res.on('end',()=>{
            const match=/<Code>([A-Za-z0-9_.:-]{1,100})<\/Code>/.exec(small);
            const etag=String(res.headers.etag||'').replace(/"/g,'').toLowerCase();
            finish(null,{http_status:res.statusCode,etag:/^[a-f0-9]{32}$/.test(etag)?etag:null,
              provider_request_id:safeCode(res.headers['x-cos-request-id']),error_code:match?match[1]:null,response_bytes:responseBytes});
          });res.resume();
        });created=true;const timeout=()=>{const error=Error('UPLOAD_TIMEOUT');error.code='UPLOAD_TIMEOUT';req.destroy(error);};
        deadline=setTimeout(timeout,60000);req.setTimeout(60000,timeout);
        req.on('finish',()=>{finished=true;});req.on('error',e=>finish(e));req.end(input.bytes);
      }catch(e){finish(e);}
    });
  };
}
module.exports={UploadError,headers,prepare,createUploader};

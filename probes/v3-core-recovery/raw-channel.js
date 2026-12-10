'use strict';
const assert=require('assert');
function channel(input,output){
  assert(input.isTTY===true&&typeof input.setRawMode==='function','RAW_TTY_REQUIRED_BEFORE_INTENT');input.setRawMode(true);input.resume();
  let buffer='',pending=null,waiter=null,failure=null,count=0;
  const reject=()=>{failure=Error('INPUT_ENDED_OR_INVALID');if(waiter){waiter.reject(failure);waiter=null;}};
  const data=bytes=>{const text=bytes.toString('utf8');if(/[\x03\x04]/.test(text)){reject();return;}buffer+=text;if(Buffer.byteLength(buffer)>65536){reject();return;}
    const i=buffer.search(/[\r\n]/);if(i<0)return;const line=buffer.slice(0,i);buffer=buffer.slice(i).replace(/^[\r\n]+/,'');
    if(++count!==1||buffer.trim()){reject();return;}
    try{const value=JSON.parse(line);if(waiter){waiter.resolve(value);waiter=null;}else pending=value;}catch(_){reject();}};
  input.on('data',data);input.on('end',reject);input.on('close',reject);input.on('error',reject);
  return {send:value=>output.write(JSON.stringify(value)+'\n'),check:()=>{if(failure)throw failure;},
    receive:()=>{if(failure)return Promise.reject(failure);if(pending){const p=pending;pending=null;return Promise.resolve(p);}assert(!waiter);return new Promise((resolve,reject)=>{waiter={resolve,reject};});},
    close:()=>{input.removeListener('data',data);for(const e of ['end','close','error'])input.removeListener(e,reject);input.pause();try{input.setRawMode(false);}catch(_){}}};
}
module.exports={channel};

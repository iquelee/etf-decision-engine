'use strict';
const crypto=require('crypto');
const now=Date.parse('2026-11-23T12:00:00.000Z'),bucketFull='7472-tradingview-etf-d0fa42yy57cbc11b-1253568636';
function fixture(){const bytes=Buffer.from('offline package, not production code'),target='materializeIndicatorsNode24';
  const selection={cosBucketName:bucketFull.replace(/-\d+$/,''),cosBucketRegion:'ap-shanghai',cosObjectName:'fnzip-upload/1795435200-0123456789abcdef/'+target+'.zip'};
  const receipt={target,zip_bytes:bytes.length,zip_sha256:crypto.createHash('sha256').update(bytes).digest('hex'),zip_md5:crypto.createHash('md5').update(bytes).digest('hex')};
  const token='OFFLINE_SENTINEL_NOT_A_REAL_TOKEN',sec=Math.floor(now/1000),query=new URLSearchParams({
    'q-sign-algorithm':'sha1','q-ak':'OfflineFixtureId1234','q-sign-time':(sec-1)+';'+(sec+300),'q-key-time':(sec-1)+';'+(sec+300),
    'q-header-list':'host;x-cos-security-token','q-url-param-list':'','q-signature':'0'.repeat(40)});
  return{bytes,selection,receipt,bucketFull,nowMs:now,capability:{step:'upload_materializeIndicators',
    uploadUrl:'https://'+bucketFull+'.cos.ap-shanghai.myqcloud.com/'+selection.cosObjectName+'?'+query,
    uploadHeaders:[{Key:'x-cos-security-token',Value:token}]},token};
}
const copy=x=>JSON.parse(JSON.stringify(x));
module.exports={fixture,now,bucketFull,copy};

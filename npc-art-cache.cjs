const {createHash}=require('node:crypto');
const MAX_IMAGE=2*1024*1024,MAX_CACHE=100*1024*1024;
function imageType(b){
 if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';
 if(b.length>=8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
 if(b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
 if(b.length>=6&&['GIF87a','GIF89a'].includes(b.toString('ascii',0,6)))return 'image/gif';
 return null;
}
function createArtCache({maxBytes=MAX_CACHE,maxImage=MAX_IMAGE}={}){
 const entries=new Map();let bytes=0;
 const key=(campaign,url)=>createHash('sha256').update(JSON.stringify([campaign,url])).digest('hex');
 function get(campaign,url){const k=key(campaign,url),e=entries.get(k);if(!e)return null;entries.delete(k);entries.set(k,e);return e;}
 function put(campaign,url,data,type){
  if(typeof data!=='string'||data.length>Math.ceil(maxImage/3)*4||! /^[A-Za-z0-9+/]+={0,2}$/.test(data))throw Error('Invalid image data');
  const buffer=Buffer.from(data,'base64');if(buffer.length>maxImage||buffer.length>maxBytes||!buffer.length||buffer.toString('base64')!==data)throw Error('Invalid image size or encoding');
  if(imageType(buffer)!==type||!imageType(buffer))throw Error('Unsupported image bytes');
  const k=key(campaign,url);if(entries.has(k)){bytes-=entries.get(k).buffer.length;entries.delete(k);}
  while(bytes+buffer.length>maxBytes){const oldest=entries.keys().next().value;bytes-=entries.get(oldest).buffer.length;entries.delete(oldest);}
  const entry={buffer,type,etag:createHash('sha256').update(buffer).digest('hex')};entries.set(k,entry);bytes+=buffer.length;return entry;
 }
 return {get,put,key,clear(){entries.clear();bytes=0;}};
}
module.exports={createArtCache,imageType,MAX_IMAGE};

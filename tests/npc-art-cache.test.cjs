const test=require('node:test'),assert=require('node:assert/strict');const {createArtCache}=require('../npc-art-cache.cjs');
const webp=Buffer.from('RIFF0000WEBP0000'),png=Buffer.from([137,80,78,71,13,10,26,10]);
const put=(c,campaign,url,b=webp,type='image/webp')=>c.put(campaign,url,b.toString('base64'),type);
test('cache separates campaigns and checks signatures',()=>{const c=createArtCache();put(c,'a','u');assert.deepEqual(c.get('a','u').buffer,webp);assert.equal(c.get('b','u'),null);assert.throws(()=>put(c,'a','bad',Buffer.from('<html>'),'image/webp'));assert.throws(()=>put(c,'a','bad',png,'image/webp'));});
test('bounded cache evicts least recently used and clears',()=>{const c=createArtCache({maxBytes:32,maxImage:16});put(c,'a','1');put(c,'a','2');c.get('a','1');put(c,'a','3');assert.equal(c.get('a','2'),null);assert.ok(c.get('a','1'));assert.throws(()=>put(c,'a','4',Buffer.alloc(17)));c.clear();assert.equal(c.get('a','1'),null);});

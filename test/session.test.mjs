import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateOwnProfile } from '../session.mjs';
import { ownerNumber, keyMatches, localRequest } from '../guard.mjs';

const PHONE = '255700000000';
function fake({ mismatch=false, unlinkError=false, restart=false, pair=true, updateError=false }={}) {
  const calls=[]; let identity=false, listener, codeRequests=0, socketCount=0;
  const driver={
    open(callback) {
      calls.push('open'); listener=callback; socketCount++;
      const s={id:socketCount};
      if (identity) setImmediate(()=>callback({connection:'open'}));
      return s;
    },
    hasIdentity(){ return identity; },
    requestCode(_s,phone) {
      assert.equal(phone,PHONE); calls.push('requestCode'); codeRequests++;
      if (pair) setImmediate(()=>{
        identity=true;
        if (restart) listener({connection:'close',lastDisconnect:{error:{output:{statusCode:515}}}});
        else listener({connection:'open'});
      });
      return Promise.resolve('ABCD1234');
    },
    isOwner(_s,phone){return !mismatch && phone===PHONE;},
    async updatePhoto(_s,buffer) { assert.equal(buffer.toString(),'photo'); calls.push('update'); if(updateError) throw Error('mock'); },
    async logout(){calls.push('logout'); if(unlinkError) throw Error('mock');},
    async close(){calls.push('close');},
    release(){calls.push('release');}
  };
  return {driver,calls,get codeRequests(){return codeRequests}};
}
async function run(opts={},signal) {
  const mock=fake(opts), phases=[], codes=[], photo=Buffer.from('photo');
  const result=await updateOwnProfile({driver:mock.driver,phone:PHONE,photo,signal,onPhase:p=>phases.push(p),displayCode:c=>codes.push(c),pairTimeout:50});
  assert.deepEqual(photo, Buffer.alloc(5));
  return {result,mock,phases,codes};
}
test('generates one code, updates only the owner, requests logout and releases in-memory state',async()=>{
  const {result,mock,phases,codes}=await run();
  assert.deepEqual(codes,['ABCD1234']);
  assert.deepEqual(mock.calls,['open','requestCode','update','logout','close','release']);
  assert.equal(result.phase,'complete');
  assert.equal(result.updateCompleted,true);
  assert.equal(result.unlinkRequested,true);
  assert.equal(result.verifyLinkedDevices,true);
  assert.ok(!JSON.stringify(result).includes('ABCD1234'));
  assert.ok(phases.includes('waiting_for_phone'));
});
test('expected post-pair restart reconnects without requesting a second code',async()=>{
  const {result,mock}=await run({restart:true});
  assert.equal(result.updateCompleted,true);
  assert.equal(mock.codeRequests,1);
  assert.deepEqual(mock.calls,['open','requestCode','open','update','logout','close','release']);
});
test('wrong account is never updated; cleanup still runs',async()=>{
  const {result,mock}=await run({mismatch:true});
  assert.equal(result.phase,'failed');
  assert.equal(result.updateCompleted,false);
  assert.equal(mock.calls.includes('update'),false);
  assert.equal(mock.calls.includes('logout'),true);
});
test('logout failure gives explicit manual removal state',async()=>{
  const {result}=await run({unlinkError:true});
  assert.equal(result.updateCompleted,true);
  assert.equal(result.unlinkRequested,false);
  assert.equal(result.phase,'manual_unlink_required');
});
test('profile update failure still attempts to unlink',async()=>{
  const {result,mock}=await run({updateError:true});
  assert.equal(result.updateCompleted,false);
  assert.equal(result.unlinkRequested,true);
  assert.ok(mock.calls.includes('logout'));
});
test('unpaired timeout closes and releases without profile changes',async()=>{
  const {result,mock}=await run({pair:false});
  assert.equal(result.phase,'failed');
  assert.deepEqual(mock.calls,['open','requestCode','close','release']);
});
test('user cancellation before pairing closes and releases',async()=>{
  const c=new AbortController();
  setImmediate(()=>c.abort(new Error('Cancelled')));
  const {result,mock}=await run({pair:false},c.signal);
  assert.equal(result.phase,'cancelled');
  assert.deepEqual(mock.calls,['open','requestCode','close','release']);
});
test('owner/key validation and strict direct-loopback request guard',()=>{
  const key='a'.repeat(64);
  assert.equal(ownerNumber('+255 700-000-000'),PHONE);
  assert.equal(ownerNumber('abc'),'');
  assert.equal(keyMatches(key,key),true);
  assert.equal(keyMatches('b'.repeat(64),key),false);
  const request=(headers={},address='127.0.0.1',method='POST')=>({socket:{remoteAddress:address},headers:{host:'127.0.0.1:8787',origin:'http://127.0.0.1:8787',...headers},method});
  assert.equal(localRequest(request()),true);
  assert.equal(localRequest(request({},'192.168.1.4')),false);
  assert.equal(localRequest(request({host:'example.com'})),false);
  assert.equal(localRequest(request({origin:'https://example.com'})),false);
  assert.equal(localRequest(request({'x-forwarded-for':'1.2.3.4'})),false);
  assert.equal(localRequest(request({origin:undefined})),false);
});

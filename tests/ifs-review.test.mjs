import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reviewKey, reviewStore } from '../ifs/lib/review.mjs';

test('local notes and dismissals have stable IDs across graph generations and serialize concurrent edits', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ifs-review-'));
  t.after(() => fs.rm(folder,{recursive:true,force:true}));
  const index={roots:{Cust:'root'}}, file={id:0,layer:'Cust',path:'Order-Cust.plsql'};
  const issue={code:'DEMO',kind:'call',name:'Operation',line:4,severity:'warning'};
  const a=reviewKey(index,file), b=reviewKey(index,file,issue);
  const start=await reviewStore(folder);
  await Promise.all([start.set(a,'Validation note'),start.set(b,'')]);
  const reopened=await reviewStore(folder);
  assert.equal(reopened.get(a),'Validation note');
  assert.equal(reopened.get(b),'');
  assert.equal(reviewKey(index,{...file,id:55},issue),b);
  assert.notEqual(reviewKey(index,file,{...issue,severity:'error'}),b);
  await reopened.set(b,null);
  assert.equal(reopened.get(b),undefined);
});

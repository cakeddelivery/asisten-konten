import assert from 'node:assert/strict';
import test from 'node:test';
import {chooseLocalFlowProfile} from '../src/lib/local-flow-connector';

test('local connector chooses the connected profile with enough credits',()=>{
  const chosen=chooseLocalFlowProfile([
    {id:'a',email:'a@example.com',credits:20,connected:true,lastSeen:'2026-11-26T01:00:00Z'},
    {id:'b',email:'b@example.com',credits:50,connected:true,lastSeen:'2026-11-26T01:01:00Z'},
    {id:'c',email:'c@example.com',credits:90,connected:false,lastSeen:'2026-11-26T01:02:00Z'},
  ],30);
  assert.equal(chosen?.id,'b');
});

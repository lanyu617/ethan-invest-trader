import test from 'node:test';
import assert from 'node:assert/strict';
import {alertHit, shouldNotify, defaultAlerts, parseAlerts} from '../src/lib/alert-rules.ts';
import {decodeState, freshState} from '../src/core.ts';

test('alerts are opt-in filters, validated on save and compatible with old preferences',()=>{
  const state=freshState();
  assert.deepEqual(decodeState(JSON.stringify(state)),state);
  assert.equal(shouldNotify(defaultAlerts,'',false,false),true);
  for(const rules of [{mode:'hits'},{...defaultAlerts,mode:'bad'},{...defaultAlerts,above:10,below:10},
    {...defaultAlerts,below:-1},{...defaultAlerts,mode:'hits'},{...defaultAlerts,move:'3'}]){
    state.preferences.alerts=rules;
    assert.throws(()=>decodeState(JSON.stringify(state)));
  }
  state.preferences.alerts={...defaultAlerts,mode:'edges',above:100,below:90,move:3};
  assert.deepEqual(decodeState(JSON.stringify(state)),state);
});

test('price and absolute percentage thresholds are inclusive and require the relevant quote',()=>{
  const rules=parseAlerts({mode:'edges',above:120,below:80,move:3});
  assert.equal(alertHit(rules,103,100),'涨跌幅达标');
  assert.equal(alertHit(rules,97,100),'涨跌幅达标');
  assert.equal(alertHit(rules,97,null),'');
  assert.equal(alertHit(rules,120,null),'达到上方价格');
  assert.equal(alertHit(rules,80,0),'达到下方价格');
  assert.equal(alertHit(rules,null,100),'');
  assert.equal(shouldNotify(rules,'',false,true),true);
  assert.equal(shouldNotify(rules,'',true,false),true);
  assert.equal(shouldNotify(rules,'',false,false),false);
  assert.equal(shouldNotify({...rules,mode:'hits'},'',true,true),false);
  assert.equal(shouldNotify(rules,'达到上方价格',false,false),true);
});

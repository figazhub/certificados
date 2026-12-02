import fs from 'node:fs';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// Tests the actual HTML and inline UI script with an in-memory DOM.
// Firebase is stubbed so no production account is accessed.
const html=fs.readFileSync('index.html','utf8');
const js=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(js,'Expected inline app script');
const dom=new JSDOM(html,{runScripts:'outside-only',url:'https://certificados.test/',pretendToBeVisual:true});
const w=dom.window,d=w.document;
const errors=[];
w.console.error=(...args)=>errors.push(args.map(String).join(' '));
w.firebaseConfig={apiKey:'test-only',projectId:'demo-certificates-tests'};
w.firebase={
  initializeApp:()=>({}),
  auth:()=>({
    onAuthStateChanged:(callback)=>{Promise.resolve(callback(null)).catch(e=>errors.push(String(e)));},
    signInWithEmailAndPassword:async()=>{},
    signOut:async()=>{}
  }),
  firestore:()=>({}),
  functions:()=>({})
};
w.scrollTo=()=>{};
w.HTMLElement.prototype.scrollIntoView=function(){};
w.HTMLCanvasElement.prototype.getContext=function(){return {clearRect:()=>{},fillRect:()=>{},drawImage:()=>{},measureText:s=>({width:(s||'').length*8})}};
w.document.fonts={ready:Promise.resolve()};
w.eval(js + '\nwindow.__certificateTestHooks = { state, renderHistory };');
d.dispatchEvent(new w.Event('DOMContentLoaded',{bubbles:true}));
await new Promise(resolve=>setTimeout(resolve,50));
const $=x=>d.querySelector(x);
assert.equal(errors.length,0,'App initialization should not log errors: '+errors.join('; '));
assert.equal($('#authStatus')?.textContent||'', '', 'UI initialized without generic error');
assert.equal($('#firstAccessScreen'),null,'Legacy first-login screen was removed');
assert.doesNotMatch(html,/mustChangePassword|completeFirstAccess|firstAccessScreen/,'Legacy mandatory password flow must not be referenced');
assert.ok($('#openProfileBtn') && $('#forgotPasswordBtn') && $('#profileDialog'),
  'New self-service password management is still present');
const history=d.querySelector('[data-page-target="historyPage"]');
assert.ok(history,'History navigation control exists');
history.click();
assert.ok($('#historyPage').classList.contains('active'), 'Clicking History must activate history page');
assert.equal($('#historyList').textContent, 'Histórico indisponível.','Guest history must not show private data');
const queue=$('#certificateQueueButton');
assert.ok(queue,'Approval queue control exists');
queue.click();
assert.ok($('#pendingPage').classList.contains('active'),'Approval button must navigate to queue');
assert.equal($('#loginPassword').type,'password');
$('#toggleLoginPassword').click();
assert.equal($('#loginPassword').type,'text','Show password button must work');
$('#toggleLoginPassword').click();
assert.equal($('#loginPassword').type,'password');
const before=d.querySelectorAll('.prof-card').length;
$('#addProfessor').click();
assert.equal(d.querySelectorAll('.prof-card').length,before+1,'Add signature must work');
const remove=d.querySelector('[data-remove]');
assert.ok(remove,'Remove signature button must exist');
remove.click();
assert.equal(d.querySelectorAll('.prof-card').length,before,'Remove signature must work');
$('#student').value='ALUNO TESTE DOM';
$('#student').dispatchEvent(new w.Event('input',{bubbles:true}));
assert.equal($('#studentPreview').textContent,'ALUNO TESTE DOM','Certificate preview must update name');
const qrCode=$('#authCodePreview');
assert.ok(qrCode,'QR-only preview element exists');
assert.equal(qrCode.style.display,'none','Text below QR is hidden');
assert.match(html,/\$\$\('\[data-page-target\]'\)\.forEach/,'All navigation buttons must be bound');
assert.doesNotMatch(html,/(?<!\$)\$\('\[data-page-target\]'\)\.forEach/,'Single-element selector must not be treated as a collection');
const {state,renderHistory}=w.__certificateTestHooks;
Object.assign(state, {
  user: {email: 'gestor@teste.local'},
  profile: {email: 'gestor@teste.local', role: 'admin', unit: 'Extremo Norte', name: 'Professor Admin'},
  historyProfileLookup: {
    'professor-historico@teste.local': {name: 'Professor Histórico', unit: 'Polo de Teste'}
  },
  historyCache: [
    {id:'historic-1', student:'ATLETA EXEMPLO', issuerEmail:'professor-historico@teste.local',
      issuerName:'Professor Antigo', unit:'Extremo Norte', date:'2026-01-15', beltLabel:'FAIXA AZUL',
      status:'approved', authCode:'EXT-2026-HIST12345', requiresApproval:false},
    {id:'historic-2', student:'ATLETA ANTIGO', issuerEmail:'professor-historico@teste.local',
      issuerName:'Professor Antigo', unit:'Polo Original', date:'2026-01-10', beltLabel:'FAIXA ROXA',
      status:'approved', authCode:'EXT-2026-HIST12346', requiresApproval:false}
  ],
  correctionsCache: {}
});
renderHistory();
const rows=$('#historyList').querySelectorAll('tbody tr');
assert.equal(rows.length,2);
assert.match(rows[0].textContent,/Professor Histórico/,'Admin history resolves display name by issuer email');
assert.match(rows[0].textContent,/Polo de Teste/,'Legacy record uses professor profile polo');
assert.match(rows[1].textContent,/Polo Original/,'Explicit historical polo remains unchanged');
console.log('PASS: History resolves professor names/polos without modifying historical issuer');
console.log('PASS: DOM app initializes and no startup errors');
console.log('PASS: history and approvals navigation clicks');
console.log('PASS: toggle password, add/remove signatory, live student preview');
console.log('PASS: QR code without visible identification and multi-element navigation binding');
dom.window.close();

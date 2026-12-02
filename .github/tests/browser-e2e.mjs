import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp, getDoc, getDocs, collection } from 'firebase/firestore';

const project='demo-certificates-tests';
const htmlOriginal=fs.readFileSync('index.html','utf8');
const bundled=await build({
  stdin:{contents:"import firebase from 'firebase/compat/app'; import 'firebase/compat/auth'; import 'firebase/compat/firestore'; import 'firebase/compat/functions'; window.firebase=firebase;",resolveDir:process.cwd(),sourcefile:'firebase-browser-entry.js'},
  bundle:true,platform:'browser',format:'iife',write:false,minify:true
});
const firebaseJs=bundled.outputFiles[0].contents;
const loginConfig='window.firebaseConfig='+JSON.stringify({
  apiKey:'fake-key',authDomain:project+'.firebaseapp.com',projectId:project,
  appId:'1:123456:web:fake-demo-app-id'
})+';';
let html=htmlOriginal
  .replaceAll('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js','/vendor/html2canvas.min.js')
  .replaceAll('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js','/vendor/jspdf.umd.min.js')
  .replaceAll('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js','/vendor/qrcode.min.js')
  .replace(/<script defer src="https:\/\/www.gstatic.com\/firebasejs\/10\.12\.5\/firebase-[^"]+"><\/script>\s*/g,'')
  .replace('<script defer src="./assets/js/firebase-config.js"></script>',
           '<script defer src="/vendor/firebase-compat-bundle.js"></script><script defer src="/vendor/test-firebase-config.js"></script>')
  .replace('state.auth = firebase.auth();','state.auth = firebase.auth(); state.auth.useEmulator("http://127.0.0.1:9099");')
  .replace('state.db = firebase.firestore();','state.db = firebase.firestore(); state.db.useEmulator("127.0.0.1", 8080);');
assert.ok(html.includes('state.db.useEmulator'), 'Do not access production Firestore');
assert.ok(html.includes('state.auth.useEmulator'), 'Do not access production Auth');
assert.ok(!html.includes('src="./assets/js/firebase-config.js"'),'Production Firebase script must not be loaded');
const served={
  '/':{body:Buffer.from(html),type:'text/html; charset=utf-8'},
  '/index.html':{body:Buffer.from(html),type:'text/html; charset=utf-8'},
  '/vendor/firebase-compat-bundle.js':{body:firebaseJs,type:'text/javascript'},
  '/vendor/test-firebase-config.js':{body:Buffer.from(loginConfig),type:'text/javascript'},
  '/vendor/html2canvas.min.js':{body:fs.readFileSync('node_modules/html2canvas/dist/html2canvas.min.js'),type:'text/javascript'},
  '/vendor/jspdf.umd.min.js':{body:fs.readFileSync('node_modules/jspdf/dist/jspdf.umd.min.js'),type:'text/javascript'},
  '/vendor/qrcode.min.js':{body:fs.readFileSync('node_modules/qrcodejs/qrcode.min.js'),type:'text/javascript'}
};
function mime(p){
  if(p.endsWith('.png'))return 'image/png';
  if(p.endsWith('.jpg')||p.endsWith('.jpeg'))return 'image/jpeg';
  if(p.endsWith('.svg'))return 'image/svg+xml';
  if(p.endsWith('.ttf'))return 'font/ttf';
  if(p.endsWith('.woff2'))return 'font/woff2';
  if(p.endsWith('.js'))return 'text/javascript';
  if(p.endsWith('.css'))return 'text/css';
  return 'application/octet-stream';
}
const server=http.createServer((req,res)=>{
 try{
  const url=new URL(req.url,'http://127.0.0.1:8123');
  const pathname=url.pathname;
  const known=served[pathname];
  if(known){res.writeHead(200,{'content-type':known.type});res.end(known.body);return}
  const p=path.resolve(process.cwd(),'.'+pathname);
  if(!p.startsWith(process.cwd()+path.sep)){res.writeHead(403);res.end();return}
  const bytes=fs.readFileSync(p);
  res.writeHead(200,{'content-type':mime(p)});res.end(bytes);
 } catch(err){res.writeHead(404);res.end('not found')}
});
await new Promise(resolve=>server.listen(8123,'127.0.0.1',resolve));
const env=await initializeTestEnvironment({projectId:project,firestore:{rules:fs.readFileSync('firestore.rules','utf8')}});
const profEmail='professor-browser@teste.local';
const adminEmail='admin-browser@teste.local';
const password='TesteProfessor2026!';
async function register(email){
 const response=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key',{
   method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({email,password,returnSecureToken:true})
 });
 const data=await response.json();
 if(!response.ok)throw new Error('Cannot seed Auth emulator: '+JSON.stringify(data));
 return data.localId;
}
const uidProf=await register(profEmail);
const uidAdmin=await register(adminEmail);
await env.withSecurityRulesDisabled(async ctx=>{
 const db=ctx.firestore();
 for (const [email,uid,name,role] of [
  [profEmail,uidProf,'Professor Navegador','professor'],
  [adminEmail,uidAdmin,'Professor Admin Navegador','admin']
 ]) await setDoc(doc(db,'usersByEmail',email),{
  uid,email,name,role,graduation:'Faixa Preta',unit:'Extremo Norte',
  status:'active',mustChangePassword:false,updatedAt:Timestamp.now()
 });
});
const chrome=process.env.CHROME_BIN||'/usr/bin/google-chrome';
if(!fs.existsSync(chrome))throw new Error('Chrome not available at '+chrome);
const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
const page=await browser.newPage({acceptDownloads:true,viewport:{width:1440,height:900}});
const pageErrors=[];
page.on('pageerror',e=>pageErrors.push(e.message));
page.on('console',msg=>{if(msg.type()==='error')console.log('BROWSER CONSOLE:',msg.text().slice(0,350));});
await page.addInitScript(()=>{window.print=()=>{};});
try{
  await page.goto('http://127.0.0.1:8123/',{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('#loginEmail').fill(profEmail);
  await page.locator('#loginPassword').fill(password);
  await page.locator('#emailLoginBtn').click();
  await page.locator('#appRoot:not(.hidden)').waitFor({timeout:20000});
  const role=await page.locator('#userRoleLabel').textContent();
  assert.equal(role,'Professor');
  console.log('PASS: Real Chromium login as Professor via Firebase Auth emulator');

  await page.locator('#student').fill('ALUNO TESTE NAVEGADOR');
  await page.locator('#belt').selectOption('azul');
  await page.locator('#date').fill('2026-12-01');
  await page.locator('[data-prof-name="0"]').fill('PROFESSOR TESTE');
  await page.locator('[data-prof-role="0"]').fill('FAIXA PRETA');

  const pdfClick=page.locator('.actions [data-pdf]');
  const [download]=await Promise.all([
    page.waitForEvent('download',{timeout:30000}),
    pdfClick.click()
  ]);
  const file=await download.path();
  const size=fs.statSync(file).size;
  assert.ok(size>10000,'Actual generated PDF must not be empty');
  assert.match(download.suggestedFilename(),/certificado-aluno-teste-navegador/i);
  assert.equal(await page.locator('#authCodePreview').evaluate(e=>getComputedStyle(e).display),'none');
  console.log('PASS: Chromium generated PDF file, size '+size+' bytes, QR code only');

  await page.locator('[data-page-target="historyPage"]').click();
  await page.locator('#historyList .history-table tbody tr').first().waitFor({timeout:20000});
  const current=await page.locator('#historyList').innerText();
  assert.match(current,/ALUNO TESTE NAVEGADOR/);
  console.log('PASS: Certificate saved remotely, visible in authenticated history');

  await page.locator('#historyList [data-edit-cert]').first().click();
  console.log('EDIT DEBUG', await page.evaluate(()=>({id:state.editingCertificateId,mode:state.editingOriginalStatus,button:document.querySelector('.actions [data-pdf]')?.innerText,status:document.querySelector('#status')?.textContent})));
  await page.locator('#student').fill('ALUNO TESTE CORRIGIDO');
  console.log('EDIT DEBUG after field',await page.evaluate(()=>({id:state.editingCertificateId,button:document.querySelector('.actions [data-pdf]')?.innerText})));
  const [correctedDownload]=await Promise.all([
    page.waitForEvent('download',{timeout:30000}),
    page.locator('.actions [data-pdf]').click()
  ]);
  assert.ok(fs.statSync(await correctedDownload.path()).size>10000);
  console.log('PASS: Edit existing normal certificate and regenerate PDF');

  // The updated certificate must also be visible from a new session.
  let certQuery;
  await env.withSecurityRulesDisabled(async ctx=>{
    certQuery=await getDocs(collection(ctx.firestore(),'certificates'));
  });
  const rows=certQuery.docs.map(d=>d.data());
  console.log('EDIT DEBUG records',rows.map(x=>({student:x.student,status:x.status,belt:x.beltKey,authCode:x.authCode})));
  console.log('EDIT DEBUG final status',await page.locator('#status').innerText());
  const updated=rows.find(x=>x.student==='ALUNO TESTE CORRIGIDO');
  assert.ok(updated && updated.authCode,'Corrected certificate was not saved in Firestore');
  let pub;
  await env.withSecurityRulesDisabled(async ctx=>{
    pub=await getDoc(doc(ctx.firestore(),'publicCertificates',updated.authCode));
  });
  assert.equal(pub.data().student,updated.student);
  console.log('PASS: Firestore persistence and updated public certificate mirror');

  await page.locator('#belt').selectOption('preta');
  await page.locator('#student').fill('ALUNO TESTE FAIXA PRETA');
  await page.locator('.actions [data-pdf]').click();
  await page.waitForFunction(()=>document.querySelector('#status')?.textContent?.includes('enviada para aprovação'),{timeout:20000});
  console.log('PASS: Professor submits black belt for approval from browser');

  const adminPage=await browser.newPage({viewport:{width:1440,height:900}});
  adminPage.on('pageerror',e=>pageErrors.push(e.message));
  await adminPage.goto('http://127.0.0.1:8123/',{waitUntil:'domcontentloaded',timeout:30000});
  await adminPage.locator('#loginEmail').fill(adminEmail);
  await adminPage.locator('#loginPassword').fill(password);
  await adminPage.locator('#emailLoginBtn').click();
  await adminPage.locator('#appRoot:not(.hidden)').waitFor({timeout:20000});
  assert.equal(await adminPage.locator('#userRoleLabel').textContent(),'Professor Admin');
  await adminPage.locator('#certificateQueueButton').click();
  await adminPage.locator('#pendingList [data-approve-cert]').first().waitFor({timeout:20000});
  await adminPage.locator('#pendingList [data-approve-cert]').first().click();
  await adminPage.waitForFunction(()=>document.querySelector('#status')?.textContent?.includes('Certificado aprovado'),{timeout:20000});
  console.log('PASS: Professor Admin approves black belt from a second browser session');
  await adminPage.close();

  // Self-service password change: current password reauthentication is required.
  await page.locator('#openProfileBtn').click();
  await page.locator('#profileDialog[open]').waitFor({timeout:10000});
  assert.match(await page.locator('#profileDisplayEmail').innerText(), /professor-browser@teste.local/);
  await page.locator('#currentAccountPassword').fill('senha-errada');
  await page.locator('#newAccountPassword').fill('NovaSenha2026@');
  await page.locator('#confirmAccountPassword').fill('NovaSenha2026@');
  await page.locator('#saveAccountPasswordBtn').click();
  await page.locator('#profileFeedback').getByText(/senha atual está incorreta/i).waitFor({timeout:15000});
  console.log('PASS: Incorrect current password is rejected');

  await page.locator('#currentAccountPassword').fill(password);
  await page.locator('#saveAccountPasswordBtn').click();
  await page.locator('#profileFeedback').getByText(/senha alterada com sucesso/i).waitFor({timeout:15000});
  console.log('PASS: Professor reauthenticated and changed own password without Functions');

  await page.locator('#closeProfileBtn').click();
  await page.locator('#logoutBtn').click();
  await page.locator('#authScreen:not(.hidden)').waitFor({timeout:10000});
  await page.locator('#loginEmail').fill(profEmail);
  await page.locator('#loginPassword').fill(password);
  await page.locator('#emailLoginBtn').click();
  await page.locator('#authStatus').getByText(/Falha no login/i).waitFor({timeout:12000});
  await page.locator('#loginPassword').fill('NovaSenha2026@');
  await page.locator('#emailLoginBtn').click();
  await page.locator('#appRoot:not(.hidden)').waitFor({timeout:15000});
  console.log('PASS: Previous password rejected and new password accepted in a new login');

  await page.locator('#logoutBtn').click();
  await page.locator('#authScreen:not(.hidden)').waitFor({timeout:10000});
  await page.locator('#loginEmail').fill(profEmail);
  await page.locator('#forgotPasswordBtn').click();
  await page.locator('#authStatus').getByText(/receberá um link/i).waitFor({timeout:15000});
  const resetResponse = await fetch('http://127.0.0.1:9099/emulator/v1/projects/'+project+'/oobCodes');
  assert.ok(resetResponse.ok, 'Auth emulator must expose password recovery codes');
  const recoveryCodes = await resetResponse.json();
  const resetCodes = recoveryCodes.oobCodes || [];
  assert.ok(resetCodes.some(item=>item.email===profEmail && item.requestType==='PASSWORD_RESET'),
    'Firebase Auth emulator must have emitted a password reset email');
  console.log('PASS: Forgot password triggers Firebase Auth reset email without Functions');

  assert.equal(pageErrors.length,0,'Browser page JS errors: '+pageErrors.join('; '));
  console.log('RESULT: Browser login, PDF, QR, history, edit, approval, password change and reset passed');
} finally {
  await browser.close();
  await env.cleanup();
  await new Promise(resolve=>server.close(resolve));
}

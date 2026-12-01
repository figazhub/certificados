import fs from 'node:fs';
import assert from 'node:assert/strict';
import {initializeTestEnvironment, assertFails, assertSucceeds} from '@firebase/rules-unit-testing';
import {
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  writeBatch, serverTimestamp, deleteField, Timestamp
} from 'firebase/firestore';

// These tests use the local Firestore emulator (project ID starts with demo-).
// They do not touch production accounts, certificates, billing or Firestore.
const html = fs.readFileSync('index.html', 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'Main inline script must exist');
new Function(script);
assert.match(html, /admin:\s*"Professor Admin"/);
assert.match(html, /data-edit-cert/);
assert.match(html, /data-approve-correction/);
assert.match(html, /data-return-correction/);
assert.match(html, /data-reject-correction/);
assert.match(html, /id="authCodePreview" style="display:none"/);
assert.match(html, /Por faixa/);
assert.match(html, /Por data/);
console.log('PASS: HTML / JavaScript syntax, buttons, QR-only display and sorting');

const testEnv = await initializeTestEnvironment({
  projectId: 'demo-certificates-tests',
  firestore: {rules: fs.readFileSync('firestore.rules', 'utf8')}
});
const adminEmail = 'admin@teste.local';
const professorEmail = 'professor@teste.local';
const otherEmail = 'outro@teste.local';
const adminName = 'Professor Admin Teste';
const professorName = 'Professor Teste';
const admin = testEnv.authenticatedContext('admin-uid', {email:adminEmail}).firestore();
const prof = testEnv.authenticatedContext('prof-uid', {email:professorEmail}).firestore();
const other = testEnv.authenticatedContext('other-uid', {email:otherEmail}).firestore();
const publicDb = testEnv.unauthenticatedContext().firestore();
const codes = {normal:'EXT-2026-TESTNORMAL01', black:'EXT-2026-TESTBLACK001'};
const signature = [{name:'Professor Responsável',role:'Faixa Preta'}];
const makeCert = ({student='ALUNO TESTE',belt='azul',status='approved',authCode='',issuerEmail=professorEmail,issuerName=professorName}={}) => {
  const black=belt==='preta';
  const key='ALUNO-'+student.replace(/[^A-Z0-9]+/g,'-');
  const result={
    student, studentUpper:student, studentLockKey:key,
    beltKey:belt,beltLabel:black?'FAIXA PRETA':'FAIXA AZUL',
    mainLogo:'logo1',date:'2026-12-01', professors:signature,
    unit:'Extremo Norte',issuerEmail,issuerName,issuerRole:'professor',
    status,requiresApproval:black,snapshot:JSON.stringify({student}),
    authCode,createdAt:Timestamp.now()
  };
  if(status==='approved')Object.assign(result,{approvedAt:Timestamp.now(),approvedByEmail:adminEmail,approvedByName:adminName});
  if(status==='pending')result.requestedAt=Timestamp.now();
  return result;
};
const publicData=(id,code,cert)=>({
  certificateId:id,authCode:code,student:cert.student,beltLabel:cert.beltLabel,
  date:cert.date,professors:cert.professors,unit:cert.unit,
  issuerName:cert.issuerName,approvedByName:adminName,status:'valid',issuedAt:Timestamp.now()
});
const normal=makeCert({student:'ALUNO COMUM',authCode:codes.normal});
const blackApproved=makeCert({student:'ALUNO PRETA',belt:'preta',authCode:codes.black});
const pending=makeCert({student:'ALUNO PENDENTE',belt:'preta',status:'pending'});
const rejectPending=makeCert({student:'ALUNO REJEITADO',belt:'preta',status:'pending'});
await testEnv.withSecurityRulesDisabled(async ctx => {
  const db=ctx.firestore();
  for(const [email,name,role] of [
    [adminEmail,adminName,'admin'],
    [professorEmail,professorName,'professor'],
    [otherEmail,'Outro Professor','professor']])
    await setDoc(doc(db,'usersByEmail',email),{email,name,role,unit:'Extremo Norte',status:'active',mustChangePassword:false,updatedAt:Timestamp.now()});
  for(const [id,cert] of [['normal',normal],['black',blackApproved],['pending',pending],['reject',rejectPending]])
    await setDoc(doc(db,'certificates',id),cert);
  await setDoc(doc(db,'publicCertificates',codes.normal),publicData('normal',codes.normal,normal));
  await setDoc(doc(db,'publicCertificates',codes.black),publicData('black',codes.black,blackApproved));
});

let passed=0,failed=0;
async function test(name,fn){
  try{await fn(); console.log('PASS:',name); passed++}
  catch(err){console.error('FAIL:',name,'\n',err?.message||err); failed++}
}
const normalRef=doc(prof,'certificates','normal');
const normalPublic=doc(prof,'publicCertificates',codes.normal);
const blackRef=doc(prof,'certificates','black');
const blackPublic=doc(prof,'publicCertificates',codes.black);
const pendingRef=doc(prof,'certificates','pending');

await test('Professor can read own records, not other accounts or all profiles', async()=>{
  await assertSucceeds(getDoc(normalRef));
  await assertFails(getDocs(collection(prof,'usersByEmail')));
  await assertFails(getDoc(doc(other,'certificates','normal')));
});
await test('Unauthenticated public can validate QR but not list certificates',async()=>{
  const p=await assertSucceeds(getDoc(doc(publicDb,'publicCertificates',codes.normal)));
  assert.equal(p.data().student,'ALUNO COMUM');
  await assertFails(getDocs(collection(publicDb,'publicCertificates')));
});
await test('Professor cannot approve a black-belt request',async()=>{
  await assertFails(updateDoc(pendingRef,{status:'approved',authCode:'EXT-2026-FAKEAUTH01',approvedAt:serverTimestamp(),approvedByEmail:professorEmail,approvedByName:professorName}));
});
await test('Professor edits ordinary certificate and QR lookup updates atomically',async()=>{
  const batch=writeBatch(prof);
  batch.update(normalRef,{student:'ALUNO COMUM CORRIGIDO',studentUpper:'ALUNO COMUM CORRIGIDO',
    studentLockKey:'ALUNO-ALUNO-COMUM-CORRIGIDO', snapshot:'{"student":"ALUNO COMUM CORRIGIDO"}',
    correctedAt:serverTimestamp(),correctedByEmail:professorEmail});
  batch.update(normalPublic,{student:'ALUNO COMUM CORRIGIDO',correctedAt:serverTimestamp(),correctedByEmail:professorEmail});
  await assertSucceeds(batch.commit());
  const cert=await getDoc(normalRef), p=await getDoc(normalPublic);
  assert.equal(cert.data().student,p.data().student);
  assert.equal(p.data().authCode,codes.normal);
});
await test('Professor cannot edit ordinary certificate without updating public QR',async()=>{
  await assertFails(updateDoc(normalRef,{student:'DADO SEM ESPELHO',studentUpper:'DADO SEM ESPELHO',studentLockKey:'ALUNO-DADO-SEM-ESPELHO',snapshot:'{"student":"DADO SEM ESPELHO"}',correctedAt:serverTimestamp(),correctedByEmail:professorEmail}));
});
await test('Admin returns black-belt request without creating rejection lock',async()=>{
  await assertSucceeds(updateDoc(doc(admin,'certificates','pending'),{
    status:'returned',returnReason:'Corrigir nome do atleta',returnedAt:serverTimestamp(),returnedByEmail:adminEmail
  }));
  const result=await getDoc(pendingRef);
  assert.equal(result.data().status,'returned');
  const lock=await getDoc(doc(prof,'rejectedStudentLocks',pending.studentLockKey));
  assert.equal(lock.exists(),false);
});
await test('Professor corrects returned request and resubmits to admin',async()=>{
  await assertSucceeds(updateDoc(pendingRef,{
    status:'pending', student:'ALUNO PENDENTE CORRIGIDO',studentUpper:'ALUNO PENDENTE CORRIGIDO',
    studentLockKey:'ALUNO-ALUNO-PENDENTE-CORRIGIDO',
    snapshot:'{"student":"ALUNO PENDENTE CORRIGIDO"}',editedAt:serverTimestamp(),
    editedByEmail:professorEmail, returnReason:deleteField()
  }));
});
await test('Admin can approve corrected pending black-belt request with public QR',async()=>{
  const ref=doc(admin,'certificates','pending');
  const existing=(await getDoc(ref)).data();
  const code='EXT-2026-NEWBLACK0001';
  const batch=writeBatch(admin);
  batch.update(ref,{status:'approved',authCode:code,approvedAt:serverTimestamp(),approvedByEmail:adminEmail,approvedByName:adminName});
  batch.set(doc(admin,'publicCertificates',code),{
    ...publicData('pending',code,existing),issuedAt:serverTimestamp()
  });
  await assertSucceeds(batch.commit());
  assert.equal((await getDoc(doc(publicDb,'publicCertificates',code))).data().status,'valid');
});
await test('Admin rejects black belt with 48-hour lock',async()=>{
  const ref=doc(admin,'certificates','reject');
  const until=Timestamp.fromMillis(Date.now()+48*60*60*1000);
  const batch=writeBatch(admin);
  batch.update(ref,{status:'rejected',rejectedAt:serverTimestamp(),rejectedByEmail:adminEmail,rejectedByName:adminName,rejectedReason:'Graduação não autorizada'});
  batch.set(doc(admin,'rejectedStudentLocks',rejectPending.studentLockKey),{
    certificateId:'reject', studentLockKey:rejectPending.studentLockKey,studentUpper:rejectPending.studentUpper,
    rejectedAt:serverTimestamp(),lockUntil:until
  });
  await assertSucceeds(batch.commit());
  const p=await getDoc(doc(prof,'rejectedStudentLocks',rejectPending.studentLockKey));
  assert.equal(p.exists(),true);
  const hours=(p.data().lockUntil.toMillis()-p.data().rejectedAt.toMillis())/3600000;
  assert.ok(hours>47 && hours<49,'Lock should be approximately 48 hours');
});
await test('Reject lock blocks new black-belt request but not ordinary belts',async()=>{
  const candidate=makeCert({student:'ALUNO REJEITADO',belt:'preta',status:'pending'});
  await assertFails(addDoc(collection(prof,'certificates'),{...candidate,createdAt:serverTimestamp(),requestedAt:serverTimestamp()}));
  const common=makeCert({student:'ALUNO REJEITADO',status:'approved',authCode:'EXT-2026-COMMONBLOCK'});
  const b=writeBatch(prof);
  b.set(doc(prof,'certificates','common-while-black-locked'),{
    ...common,createdAt:serverTimestamp(),approvedAt:serverTimestamp(),approvedByEmail:professorEmail,approvedByName:professorName
  });
  b.set(doc(prof,'publicCertificates',common.authCode),{...publicData('common-while-black-locked',common.authCode,{...common,approvedByName:professorName}),approvedByName:professorName,issuedAt:serverTimestamp()});
  await assertSucceeds(b.commit());
});
await test('Only admin can revoke a rejection lock',async()=>{
  await assertFails(deleteDoc(doc(prof,'rejectedStudentLocks',rejectPending.studentLockKey)));
  await assertSucceeds(deleteDoc(doc(admin,'rejectedStudentLocks',rejectPending.studentLockKey)));
});
await test('Professor submits correction of approved black-belt certificate',async()=>{
  const black=(await getDoc(blackRef)).data();
  const p={student:'ALUNO PRETA CORRIGIDO',studentUpper:'ALUNO PRETA CORRIGIDO',
    studentLockKey:'ALUNO-ALUNO-PRETA-CORRIGIDO',beltKey:black.beltKey,beltLabel:black.beltLabel,
    mainLogo:'logo1',date:black.date,professors:black.professors,snapshot:'{"student":"ALUNO PRETA CORRIGIDO"}'};
  const ref=doc(prof,'certificateCorrections','black');
  const absent=await assertSucceeds(getDoc(ref));
  assert.equal(absent.exists(),false);
  await assertSucceeds(setDoc(ref,{issuerEmail:professorEmail,status:'pending',proposed:p,createdAt:serverTimestamp(),updatedAt:serverTimestamp()}));
  assert.equal((await getDoc(blackPublic)).data().student,'ALUNO PRETA');
});
await test('Professor cannot approve own black-belt correction',async()=>{
  await assertFails(updateDoc(doc(prof,'certificateCorrections','black'),
    {status:'approved',reviewedAt:serverTimestamp(),reviewedByEmail:professorEmail}));
});
await test('Admin can approve black correction and mirror QR atomically',async()=>{
  const corr=(await getDoc(doc(admin,'certificateCorrections','black'))).data();
  const p=corr.proposed;
  const batch=writeBatch(admin);
  batch.update(doc(admin,'certificates','black'),{...p,correctedAt:serverTimestamp(),correctedByEmail:adminEmail});
  batch.update(doc(admin,'publicCertificates',codes.black),{
    student:p.student,beltLabel:p.beltLabel,date:p.date,professors:p.professors,
    correctedAt:serverTimestamp(),correctedByEmail:adminEmail
  });
  batch.update(doc(admin,'certificateCorrections','black'),
    {status:'approved',reviewedAt:serverTimestamp(),reviewedByEmail:adminEmail});
  await assertSucceeds(batch.commit());
  const cert=(await getDoc(blackRef)).data(),publicCert=(await getDoc(blackPublic)).data();
  assert.equal(cert.student,p.student);
  assert.equal(publicCert.student,p.student);
  assert.equal(publicCert.authCode,codes.black);
});
await test('Professor can submit a second correction to an approved correction',async()=>{
  const corr=(await getDoc(doc(prof,'certificateCorrections','black'))).data();
  const p={...corr.proposed, student:'ALUNO PRETA REVISADO',studentUpper:'ALUNO PRETA REVISADO',
    studentLockKey:'ALUNO-ALUNO-PRETA-REVISADO',snapshot:'{"student":"ALUNO PRETA REVISADO"}'};
  await assertSucceeds(updateDoc(doc(prof,'certificateCorrections','black'),{
    status:'pending',proposed:p,updatedAt:serverTimestamp()
  }));
});
console.log('RESULT:',passed,'passed,',failed,'failed (Firestore emulator; no production data)');
await testEnv.cleanup();
if(failed)process.exitCode=1;

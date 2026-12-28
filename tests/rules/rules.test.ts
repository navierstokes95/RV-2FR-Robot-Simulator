import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc, type Firestore } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';

// Needs the Firestore emulator: npm run test:rules
let env: RulesTestEnvironment;
const ADMIN = 'boss@test.example', ANN = 'ann@test.example', BOB = 'bob@test.example', STRANGER = 'eve@test.example';
const as = (email: string, o: object = {}): Firestore => env.authenticatedContext(email, { email, email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...o } as never).firestore() as unknown as Firestore;
const nobody = (): Firestore => env.unauthenticatedContext().firestore() as unknown as Firestore;
const program = (o: object = {}) => ({ text: '1 End\r\n', saved: serverTimestamp(), ...o });
const person = (o: object = {}) => ({ added: serverTimestamp(), real: false, ...o });

before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-rv2fr', firestore: { host: '127.0.0.1', port: 8085, rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } }); });
after(async () => {
  await env.cleanup();
  // With Oracle Java on Windows the Firebase tool leaves its emulator running, so it is asked to stop here.
  await fetch('http://127.0.0.1:8085/shutdown', { method: 'POST' }).catch(() => {});
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore() as unknown as Firestore;
    await setDoc(doc(db, 'admins', ADMIN), { role: 'admin' });
    for (const e of [ANN, BOB]) { await setDoc(doc(db, 'approved', e), { added: new Date(), real: false }); await setDoc(doc(db, 'users', e, 'programs', 'MAIN'), { text: '1 End', saved: new Date() }); }
  });
});

test('people who are not approved reach nothing', async () => {
  for (const db of [nobody(), as(STRANGER), as(ANN, { email_verified: false }), as(ANN, { firebase: { sign_in_provider: 'password' } }), as(ADMIN, { email_verified: false }), as(ADMIN, { firebase: { sign_in_provider: 'password' } })]) {
    await assertFails(getDocs(collection(db, 'approved')));
    await assertFails(getDoc(doc(db, 'approved', BOB)));
    await assertFails(getDocs(collection(db, 'users', ANN, 'programs')));
    await assertFails(setDoc(doc(db, 'users', ANN, 'programs', 'MAIN'), program()));
    await assertFails(setDoc(doc(db, 'users', STRANGER, 'programs', 'MAIN'), program()));
    await assertFails(setDoc(doc(db, 'approved', STRANGER), person()));
    await assertFails(setDoc(doc(db, 'admins', STRANGER), { role: 'admin' }));
    await assertFails(setDoc(doc(db, 'other', 'x'), { a: 1 }));
  }
  await assertSucceeds(getDoc(doc(as(STRANGER), 'approved', STRANGER))); // may learn that they are not approved
});

test('a student reaches only their own programs', async () => {
  const db = as(ANN), mine = (n: string) => doc(db, 'users', ANN, 'programs', n);
  await assertSucceeds(getDoc(doc(db, 'approved', ANN))); await assertSucceeds(getDoc(doc(db, 'admins', ANN)));
  await assertSucceeds(getDocs(collection(db, 'users', ANN, 'programs')));
  await assertSucceeds(setDoc(mine('MAIN'), program())); await assertSucceeds(setDoc(mine('NEW_1'), program())); await assertSucceeds(deleteDoc(mine('NEW_1')));
  for (const n of ['main', 'A-B', 'ABCDEFGHIJKLM']) await assertFails(setDoc(mine(n), program()));
  for (const o of [{ text: 5 }, { text: 'x'.repeat(200_001) }, { extra: 1 }, { saved: new Date(0) }]) await assertFails(setDoc(mine('MAIN'), program(o)));
  await assertFails(getDoc(doc(db, 'users', BOB, 'programs', 'MAIN'))); await assertFails(getDocs(collection(db, 'users', BOB, 'programs')));
  await assertFails(setDoc(doc(db, 'users', BOB, 'programs', 'MAIN'), program())); await assertFails(deleteDoc(doc(db, 'users', BOB, 'programs', 'MAIN')));
  await assertFails(getDocs(collectionGroup(db, 'programs')));
});

test('a student cannot give rights to anyone', async () => {
  const db = as(ANN);
  await assertFails(updateDoc(doc(db, 'approved', ANN), { real: true })); await assertFails(setDoc(doc(db, 'approved', STRANGER), person())); await assertFails(deleteDoc(doc(db, 'approved', BOB)));
  await assertFails(setDoc(doc(db, 'admins', ANN), { role: 'admin' })); await assertFails(getDoc(doc(db, 'admins', ADMIN))); await assertFails(getDocs(collection(db, 'approved'))); await assertFails(getDocs(collection(db, 'admins')));
});

test('the administrator manages the list and reads programs, but does not change them', async () => {
  const db = as('Boss@Test.Example'); // any letter case
  await assertSucceeds(getDocs(collection(db, 'approved')));
  await assertSucceeds(setDoc(doc(db, 'approved', STRANGER), person())); await assertSucceeds(updateDoc(doc(db, 'approved', STRANGER), { real: true })); await assertSucceeds(deleteDoc(doc(db, 'approved', STRANGER)));
  for (const [e, o] of [['Eve@test.example', {}], ['eve', {}], [STRANGER, { real: 'yes' }], [STRANGER, { extra: 1 }], [STRANGER, { added: new Date(0) }]] as const) await assertFails(setDoc(doc(db, 'approved', e), person(o)));
  await assertFails(updateDoc(doc(db, 'approved', ANN), { added: new Date(0) }));
  await assertSucceeds(getDocs(collection(db, 'users', ANN, 'programs')));
  await assertFails(setDoc(doc(db, 'users', ANN, 'programs', 'MAIN'), program())); await assertFails(deleteDoc(doc(db, 'users', ANN, 'programs', 'MAIN')));
  await assertSucceeds(setDoc(doc(db, 'users', ADMIN, 'programs', 'MAIN'), program()));
  await assertFails(setDoc(doc(db, 'admins', ANN), { role: 'admin' })); await assertFails(deleteDoc(doc(db, 'admins', ADMIN)));
});

test('a removed student loses access at once', async () => {
  await assertSucceeds(getDocs(collection(as(ANN), 'users', ANN, 'programs')));
  await deleteDoc(doc(as(ADMIN), 'approved', ANN));
  await assertFails(getDocs(collection(as(ANN), 'users', ANN, 'programs'))); await assertFails(setDoc(doc(as(ANN), 'users', ANN, 'programs', 'MAIN'), program()));
});

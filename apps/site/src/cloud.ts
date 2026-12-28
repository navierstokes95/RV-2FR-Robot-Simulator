import { initializeApp } from 'firebase/app';
import { GoogleAuthProvider, browserPopupRedirectResolver, browserSessionPersistence, connectAuthEmulator, initializeAuth, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer, getFirestore, onSnapshot, serverTimestamp, setDoc, updateDoc, type Timestamp } from 'firebase/firestore';
import type { UserList } from '../../web/src/users.ts';

const env = import.meta.env as Record<string, string | undefined>;
const app = initializeApp({ apiKey: env.VITE_FIREBASE_API_KEY, authDomain: env.VITE_FIREBASE_AUTH_DOMAIN, projectId: env.VITE_FIREBASE_PROJECT_ID, appId: env.VITE_FIREBASE_APP_ID });
// A sign-in ends when the browser closes, because lab PCs are shared.
const auth = initializeAuth(app, { persistence: browserSessionPersistence, popupRedirectResolver: browserPopupRedirectResolver });
const db = getFirestore(app);
if (env.VITE_EMULATOR === '1') { connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8085); }

export interface Access { admin: boolean; approved: boolean; real: boolean }
export const onUser = (fn: (email: string | null) => void): void => { onAuthStateChanged(auth, (u) => fn(u ? (u.email ?? '').toLowerCase() : null)); };
/** Opens Google's window. Always asks which account to use. */
export async function signIn(): Promise<void> {
  const g = new GoogleAuthProvider();
  g.setCustomParameters({ prompt: 'select_account' });
  await signInWithPopup(auth, g);
}
export const leave = (): Promise<void> => signOut(auth);

/** This sign-in, for the robot PC. It checks the permission there and reads the saved programs. */
export async function handOver(): Promise<{ token: string; refresh: string }> {
  const u = auth.currentUser;
  if (!u) throw new Error('Not signed in');
  return { token: await u.getIdToken(true), refresh: u.refreshToken };
}

/** Reports what this person may do, now and after every change by the administrator. */
export async function watchAccess(email: string, changed: (a: Access) => void, failed: (e: Error) => void): Promise<void> {
  const admin = (await getDocFromServer(doc(db, 'admins', email))).exists();
  onSnapshot(doc(db, 'approved', email), { includeMetadataChanges: true }, (d) => {
    if (d.metadata.fromCache) return; // only what the server says counts
    changed({ admin, approved: admin || d.exists(), real: admin || d.data()?.real === true });
  }, failed);
}

/** Waits for the server. Without a connection Firestore would wait forever. */
const confirmed = <T>(p: Promise<T>): Promise<T> => Promise.race([p, new Promise<T>((_ok, no) => { setTimeout(() => no(new Error('The server did not confirm this. Check your internet connection, then try again.')), 10_000); })]);

// --- Programs ---
const programs = (email: string) => collection(db, 'users', email, 'programs');
export async function loadPrograms(email: string): Promise<Record<string, string>> {
  const all = await getDocsFromServer(programs(email));
  return Object.fromEntries(all.docs.map((d) => [d.id, String(d.data().text)]));
}
export async function listPrograms(email: string): Promise<{ name: string; text: string; saved: Date | null }[]> {
  const all = await getDocsFromServer(programs(email));
  return all.docs.map((d) => ({ name: d.id, text: String(d.data().text), saved: (d.data().saved as Timestamp | null)?.toDate() ?? null }));
}
export const saveProgram = (email: string, name: string, text: string | null): Promise<void> =>
  confirmed(text === null ? deleteDoc(doc(programs(email), name)) : setDoc(doc(programs(email), name), { text, saved: serverTimestamp() }));

// --- Approved emails, for the administrator ---
export async function listUsers(admin: string): Promise<UserList> {
  const all = await getDocsFromServer(collection(db, 'approved'));
  return { admin, users: all.docs.map((d) => ({ email: d.id, added: ((d.data().added as Timestamp | null)?.toDate() ?? new Date()).toISOString(), real: d.data().real === true })) };
}
export async function addUser(email: string): Promise<void> {
  const e = email.trim().toLowerCase();
  if (e.length > 254 || !/^[^@<>"/\s]+@[^@<>"/\s]+\.[^@<>"/\s]+$/.test(e)) throw new Error('Enter a complete email address');
  if ((await getDocFromServer(doc(db, 'approved', e))).exists()) throw new Error(`${e} is already approved`);
  await confirmed(setDoc(doc(db, 'approved', e), { added: serverTimestamp(), real: false }));
}
export const removeUser = (email: string): Promise<void> => confirmed(deleteDoc(doc(db, 'approved', email)));
export const setReal = (email: string, on: boolean): Promise<void> => confirmed(updateDoc(doc(db, 'approved', email), { real: on }));

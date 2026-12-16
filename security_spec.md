# Firestore Security Specification

## 1. Core Data Invariants
1. **Verified Identity**: Only Firebase-authenticated users with `request.auth.token.email_verified == true` may read catalog collections (`academic_sessions`, `courses`, `lectures`, `pdf_materials`, `textbook_images`) or create user-owned records.
2. **Admin Privilege**: Administrative writes (`academic_sessions`, `courses`, `lectures`, `pdf_materials`, `textbook_images`, `app_settings`, student deletion, revenue reset) are restricted exclusively to `isAdmin()` (explicit `/admins/{uid}` doc or verified bootstrapped email in `['tyovihidanielmiracle2006@gmail.com', 'dmlimited@gmail.com']`).
3. **Role Self-Escalation Prevention**: On `/users/{uid}` create, non-admins can only set `role == 'student'`. On update, non-admins cannot modify `role`, `uid`, `email`, or `createdAt`.
4. **PII Isolation**: `/users/{uid}`, `/payments/{paymentId}`, `/course_access/{accessId}`, `/notifications/{notificationId}`, `/lecture_progress/{progressId}`, and `/ai_chat_messages/{messageId}` are readable only by the resource owner (`uid == request.auth.uid`) or `isAdmin()`.
5. **Payment & Course Unlock Atomicity**: Students can only create `pending` Paystack payments referencing an existing `/courses/{courseDocId}`. Transitioning `status` from `'pending'` to `'verified'` is locked to the owner and requires atomic creation of `/course_access/{uid}__{courseDocId}` in the same write batch (`existsAfter`). Once `'verified'`, payments are locked from non-admin modification.
6. **Paid Content Gating**: Non-admin reads on `/media_chunks/{chunkId}` for course audio, video, or PDF files strictly require `exists(/databases/$(database)/documents/course_access/$(request.auth.uid + '__' + resource.data.courseDocId))`.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unverified / Unauthenticated Read**: Unauthenticated client attempts `getDoc(doc(db, 'courses', '1'))` -> `PERMISSION_DENIED`.
2. **Privilege Escalation on Signup**: Student attempts `setDoc(doc(db, 'users', studentUid), { ..., role: 'admin' })` -> `PERMISSION_DENIED`.
3. **Role Tampering on Update**: Student attempts `updateDoc(doc(db, 'users', studentUid), { role: 'admin' })` -> `PERMISSION_DENIED`.
4. **Cross-User PII Read**: Student A attempts `getDoc(doc(db, 'users', studentBUid))` -> `PERMISSION_DENIED`.
5. **Blanket User List Enumeration**: Student attempts `getDocs(collection(db, 'users'))` -> `PERMISSION_DENIED`.
6. **Catalog Tampering by Student**: Student attempts `setDoc(doc(db, 'courses', '999'), { ... })` or `deleteDoc` -> `PERMISSION_DENIED`.
7. **Forged Verified Payment**: Student attempts `setDoc(doc(db, 'payments', 'PAD-1-AAAAAA'), { ..., status: 'verified' })` -> `PERMISSION_DENIED`.
8. **Orphaned Course Unlock Without Payment**: Student attempts `setDoc(doc(db, 'course_access', `${studentUid}__1`), { ... })` without atomically verifying a real `payments` doc owned by them -> `PERMISSION_DENIED`.
9. **Terminal Payment Reversal**: Student attempts `updateDoc(doc(db, 'payments', verifiedRef), { status: 'pending' })` -> `PERMISSION_DENIED`.
10. **Unpaid Media Chunk Theft**: Student who has NOT unlocked course `1` attempts `getDoc(doc(db, 'media_chunks', 'uploaded_audio_123.mp3__0'))` -> `PERMISSION_DENIED`.
11. **Document ID Poisoning**: Attacker writes oversized/special-char document ID (`../admins/evil` or 200-char ID) -> `PERMISSION_DENIED`.
12. **Shadow Field & Payload Exhaustion**: Attacker attaches `{ extraAdminFlag: true }` or 100 KB `fullName` string to `/users/{uid}` -> `PERMISSION_DENIED`.

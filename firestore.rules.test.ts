/**
 * Security Rules Verification Spec (Dirty Dozen + Legitimate Flows).
 * Intended for execution with @firebase/rules-unit-testing against Firestore Emulator.
 */
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';

export async function runDirtyDozenChecks(testEnv: RulesTestEnvironment) {
  const studentA = testEnv.authenticatedContext('studentA_uid', {
    email: 'studenta@gmail.com',
    email_verified: true,
  });
  const studentB = testEnv.authenticatedContext('studentB_uid', {
    email: 'studentb@gmail.com',
    email_verified: true,
  });
  const unverified = testEnv.authenticatedContext('unverified_uid', {
    email: 'unverified@gmail.com',
    email_verified: false,
  });
  const unauth = testEnv.unauthenticatedContext();

  const checks: Array<{ name: string; run: () => Promise<unknown>; expectDeny: boolean }> = [
    {
      name: '1. Unauthenticated course read denied',
      run: () => unauth.firestore().doc('courses/1').get(),
      expectDeny: true,
    },
    {
      name: '2. Unverified email course read denied',
      run: () => unverified.firestore().doc('courses/1').get(),
      expectDeny: true,
    },
    {
      name: '3. Student self-escalation to admin on create denied',
      run: () =>
        studentA.firestore().doc('users/studentA_uid').set({
          id: 1,
          uid: 'studentA_uid',
          fullName: 'Attacker',
          email: 'studenta@gmail.com',
          role: 'admin',
          academicLevel: '100 Level',
          needsOnboarding: false,
          whatsappConfirmed: true,
        }),
      expectDeny: true,
    },
    {
      name: '4. Cross-user PII read denied',
      run: () => studentA.firestore().doc('users/studentB_uid').get(),
      expectDeny: true,
    },
    {
      name: '5. Student list users denied',
      run: () => studentA.firestore().collection('users').get(),
      expectDeny: true,
    },
    {
      name: '6. Student course creation denied',
      run: () => studentA.firestore().doc('courses/999').set({ id: 999 }),
      expectDeny: true,
    },
    {
      name: '7. Forged verified payment on create denied',
      run: () =>
        studentA.firestore().doc('payments/PAD-1000-ABCDEF').set({
          userUid: 'studentA_uid',
          status: 'verified',
        }),
      expectDeny: true,
    },
    {
      name: '8. Orphaned course_access create without payment denied',
      run: () =>
        studentA.firestore().doc('course_access/studentA_uid__1').set({
          userUid: 'studentA_uid',
          courseDocId: '1',
        }),
      expectDeny: true,
    },
    {
      name: '9. Unpaid media_chunk read denied',
      run: () => studentA.firestore().doc('media_chunks/lec_1.mp3__0').get(),
      expectDeny: true,
    },
    {
      name: '10. Student notification broadcast to another user denied',
      run: () =>
        studentA.firestore().doc('notifications/999').set({
          id: 999,
          userUid: 'studentB_uid',
          title: 'Spoof',
        }),
      expectDeny: true,
    },
    {
      name: '11. Non-admin app_settings write denied',
      run: () =>
        studentA.firestore().doc('app_settings/revenue_reset').set({
          key: 'revenue_reset',
          value: '2030-01-01',
        }),
      expectDeny: true,
    },
    {
      name: '12. Student A deleting Student B AI chat message denied',
      run: () => studentB.firestore().doc('ai_chat_messages/1').delete(),
      expectDeny: true,
    },
  ];

  return checks;
}

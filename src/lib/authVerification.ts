import { sendEmailVerification, type User } from 'firebase/auth';

const PENDING_SIGNUP_PREFIX = 'ges_pending_signup:';

export interface PendingSignupExtras {
  fullName?: string;
  academicLevel?: string;
  whatsappConfirmed?: boolean;
  acceptedLegalTerms?: boolean;
}

export async function sendVerificationLinkWithRedirect(
  firebaseUser: User
): Promise<void> {
  const continueUrl = `${window.location.origin}/?verified=1`;
  try {
    await sendEmailVerification(firebaseUser, {
      url: continueUrl,
      handleCodeInApp: true,
    });
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    // Fall back to Firebase default action URL if continueUrl domain is not yet allowlisted
    if (
      code === 'auth/unauthorized-continue-uri' ||
      code === 'auth/invalid-continue-uri' ||
      code === 'auth/missing-continue-uri'
    ) {
      await sendEmailVerification(firebaseUser);
      return;
    }
    throw err;
  }
}

export function savePendingSignupExtras(
  email: string,
  extras: PendingSignupExtras
): void {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return;
  try {
    const payload = JSON.stringify(extras);
    sessionStorage.setItem('ges_pending_signup', payload);
    localStorage.setItem(`${PENDING_SIGNUP_PREFIX}${cleanEmail}`, payload);
  } catch {
    // ignore storage limits
  }
}

export function peekPendingSignupExtras(
  email?: string | null
): PendingSignupExtras | undefined {
  try {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (cleanEmail) {
      const keyed = localStorage.getItem(`${PENDING_SIGNUP_PREFIX}${cleanEmail}`);
      if (keyed) {
        return JSON.parse(keyed) as PendingSignupExtras;
      }
    }
    const legacy = sessionStorage.getItem('ges_pending_signup');
    if (legacy) {
      return JSON.parse(legacy) as PendingSignupExtras;
    }
  } catch {
    // ignore JSON/storage error
  }
  return undefined;
}

export function clearPendingSignupExtrasForEmail(
  email?: string | null
): void {
  try {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (cleanEmail) {
      localStorage.removeItem(`${PENDING_SIGNUP_PREFIX}${cleanEmail}`);
    }
    sessionStorage.removeItem('ges_pending_signup');
  } catch {
    // ignore storage errors
  }
}

export function consumePendingSignupExtras(
  email?: string | null
): PendingSignupExtras | undefined {
  const extras = peekPendingSignupExtras(email);
  if (extras) {
    clearPendingSignupExtrasForEmail(email);
  }
  return extras;
}

export function clearAllPendingSignupExtras(): void {
  try {
    sessionStorage.removeItem('ges_pending_signup');
    const toDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PENDING_SIGNUP_PREFIX)) {
        toDelete.push(k);
      }
    }
    toDelete.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore
  }
}

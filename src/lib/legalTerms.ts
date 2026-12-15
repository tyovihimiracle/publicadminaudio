export const CURRENT_LEGAL_TERMS_VERSION = '2026-12-v1';
export const LEGAL_EFFECTIVE_DATE = 'December 13, 2026';

export interface LegalClauseSection {
  id: string;
  title: string;
  paragraphs: string[];
}

export const LEGAL_TERMS_SECTIONS: LegalClauseSection[] = [
  {
    id: 'binding-acceptance',
    title: '1. Binding Agreement & Eligibility',
    paragraphs: [
      'By creating an account, signing in, accessing audio lectures, video lectures, lecture notes, PDFs, or AI Tutor tools, or initiating any payment on the Public Admin Lecture Platform ("Platform"), you enter into a legally binding agreement with the Platform developer, owner, and authorized administrators ("Developer & Operators").',
      'If you do not agree to every clause of these Terms & Conditions, including the strict No-Refund Policy and Limitation of Liability, you must not register, sign in, or make any payment on this Platform.',
    ],
  },
  {
    id: 'no-refund-policy',
    title: '2. Strict No-Refund Policy & Final Digital Sales',
    paragraphs: [
      'All course access fees paid through Paystack or any authorized payment channel grant immediate access to non-tangible digital educational services for the selected Public Administration course (streaming audio lectures, video lectures, downloadable lecture notes, offline vault caching, and AI study assistance).',
      'EXCEPT WHERE EXPRESSLY REQUIRED BY MANDATORY STATUTORY LAW THAT CANNOT BE WAIVED, ALL PAYMENTS ARE 100% FINAL, NON-REFUNDABLE, NON-RETURNABLE, AND NON-TRANSFERABLE UPON TRANSACTION CONFIRMATION OR COURSE UNLOCKING.',
      'No refunds, partial credits, or reversals will be issued for: (a) change of mind after purchase; (b) failure to watch, listen to, or complete courses before university examinations; (c) purchasing a course by user selection error when the user confirmed that course at checkout; (d) poor internet connectivity on your personal device; (e) individual examination grades or academic performance; or (f) account suspension caused by violating security, anti-piracy, or sharing rules.',
      'You agree not to initiate abusive or bad-faith bank chargebacks, payment reversals, or payment disputes for verified digital access delivered to your account. Fraudulent chargeback claims automatically terminate account access and permit the Developer & Operators to present transaction logs, IP records, and timestamped acceptance of this No-Refund Policy to Paystack and financial institutions.',
    ],
  },
  {
    id: 'liability-shield',
    title: '3. Disclaimer of Warranties & Limitation of Developer Liability',
    paragraphs: [
      'THE PLATFORM AND ALL AUDIO LECTURES, VIDEO LECTURES, LECTURE NOTES, PDF MATERIALS, AND AI TUTOR RESPONSES ARE PROVIDED STRICTLY ON AN "AS IS" AND "AS AVAILABLE" BASIS AS SUPPLEMENTARY STUDY AIDS ONLY.',
      'The Platform is an independent academic support tool and does not guarantee specific examination questions, test scores, grades, CGPA outcomes, or official university endorsement.',
      'TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL THE DEVELOPER, PROGRAMMERS, CREATORS, OR ADMINISTRATORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES—INCLUDING ACADEMIC LOSS, DATA LOSS, DEVICE ISSUES, OR THIRD-PARTY SERVICE OUTAGES (SUCH AS PAYSTACK, TELECOM NETWORKS, OR AI PROVIDERS)—ARISING FROM OR RELATED TO YOUR USE OF OR INABILITY TO USE THE PLATFORM.',
      'Where liability cannot be completely excluded by applicable law, the total cumulative liability of the Developer and Platform Operators for any and all claims combined shall not exceed the actual verified fee paid by you to the Platform for the single active course directly at issue (or ₦0 for unpaid/free users).',
    ],
  },
  {
    id: 'indemnification',
    title: '4. User Indemnification & Hold Harmless',
    paragraphs: [
      'You agree to defend, indemnify, and hold harmless the Developer, technical contributors, and Platform administrators from any claims, demands, legal actions, regulatory fines, chargeback fees, damages, or legal costs (including reasonable attorney fees) resulting from: (a) your breach of these Terms; (b) unauthorized sharing, scraping, screen-recording, or redistribution of Platform materials; (c) false payment disputes; or (d) any violation of university regulations or third-party rights by you.',
    ],
  },
  {
    id: 'intellectual-property',
    title: '5. Intellectual Property, Single-User License & Anti-Piracy',
    paragraphs: [
      'Unlocking a course grants you a limited, revocable, non-exclusive, non-transferable license for personal, non-commercial study by one student only. Sharing account credentials, extracting or redistributing protected audio, video, or lecture note files outside the Platform, bypassing rate limits, or attempting automated scraping or security exploitation is strictly prohibited and triggers immediate permanent termination without refund.',
    ],
  },
  {
    id: 'security-compliance',
    title: '6. Cybersecurity, Account Integrity & Updates Group',
    paragraphs: [
      'For platform integrity, we enforce session security checks, rate limiting, and audit logs of legal acceptances and verified transactions. Students must keep passwords confidential and join official academic update groups (including the Public Admin Lecture WhatsApp group) when creating an account.',
      'Temporary maintenance, content updates, or emergency security lockdowns may occur without prior notice to protect user data and platform stability.',
    ],
  },
  {
    id: 'dispute-governing-law',
    title: '7. Pre-Dispute Resolution & Governing Law',
    paragraphs: [
      'Before initiating any formal legal complaint or financial claim, you agree to first notify the Platform administration in writing with full details and allow thirty (30) days for good-faith resolution.',
      'These Terms & Conditions are governed by and construed in accordance with the laws of the Federal Republic of Nigeria, without regard to conflict-of-law principles. If any single clause is held unenforceable by a court of competent jurisdiction, all remaining clauses—especially the No-Refund Policy and Limitation of Liability—remain in full force and effect.',
    ],
  },
];

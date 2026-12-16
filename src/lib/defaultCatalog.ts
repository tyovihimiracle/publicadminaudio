export const ACADEMIC_LEVELS = [
  '100 Level',
  '200 Level',
  '300 Level',
  '400 Level',
] as const;

export const CURRENT_LEGAL_TERMS_VERSION = '2026-03-v1';

export const ADMIN_BOOTSTRAP_EMAILS = [
  'tyovihidanielmiracle2006@gmail.com',
  'dmlimited@gmail.com',
] as const;

export function isBootstrapAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return (ADMIN_BOOTSTRAP_EMAILS as readonly string[]).includes(normalized);
}

export interface SeedTopicTemplate {
  topicTitle: string;
  description: string;
  durationSeconds: number;
  freqHz: number;
}

export interface SeedCourseTemplate {
  courseCode: string;
  title: string;
  description: string;
  semesterNumber: 1 | 2;
  priceNgn: number;
  topics: SeedTopicTemplate[];
}

export const SEED_COURSES_BY_LEVEL: Record<string, SeedCourseTemplate[]> = {
  '100 Level': [
    {
      courseCode: 'PAD 101',
      title: 'Introduction to Public Administration',
      description:
        'Nature, scope, evolution, and core functions of public administration in modern democratic governance.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Meaning, Scope & Importance of Public Administration',
          description:
            'Foundations of public administration, politics-administration dichotomy, and public vs. private management.',
          durationSeconds: 32,
          freqHz: 261.63,
        },
        {
          topicTitle: 'Topic 2 — Approaches to the Study of Public Administration',
          description:
            'Institutional, behavioural, systems, and ecological approaches to analyzing public agencies.',
          durationSeconds: 28,
          freqHz: 392.0,
        },
        {
          topicTitle: 'Topic 3 — Administrative Agencies & Public Service Delivery',
          description:
            'Ministries, departments, agencies, and citizen-centered administrative accountability.',
          durationSeconds: 30,
          freqHz: 440.0,
        },
      ],
    },
    {
      courseCode: 'PAD 102',
      title: 'Constitutional Foundations & Nigerian Government',
      description:
        'Constitutionalism, separation of powers, federal structure, and public institutions in Nigeria.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Evolution of Nigerian Public Administration',
          description:
            'Pre-colonial administration, colonial indirect rule, and post-independence civil service reforms.',
          durationSeconds: 36,
          freqHz: 293.66,
        },
        {
          topicTitle: 'Topic 2 — Executive, Legislature & Judiciary Relations',
          description:
            'Checks and balances, constitutional mandates, and administrative coordination across tiers.',
          durationSeconds: 30,
          freqHz: 311.13,
        },
      ],
    },
    {
      courseCode: 'PAD 103',
      title: 'Principles of Management & Organization',
      description:
        'Planning, organizing, staffing, directing, coordinating, reporting, and budgeting (POSDCORB) in public institutions.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — POSDCORB & Classical Management Principles',
          description:
            'Gulick, Urwick, Fayol, and core managerial principles applied to public organizations.',
          durationSeconds: 30,
          freqHz: 329.63,
        },
        {
          topicTitle: 'Topic 2 — Line and Staff Functions & Span of Control',
          description:
            'Delegation, unity of command, centralization vs. decentralization in ministries.',
          durationSeconds: 32,
          freqHz: 349.23,
        },
      ],
    },
    {
      courseCode: 'PAD 104',
      title: 'Introduction to Political Science & Governance',
      description:
        'State power, legitimacy, political systems, democracy, and administrative rule of law.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — The State, Sovereignty & Public Authority',
          description:
            'Origins of the state, constitutional sovereignty, and legitimate public administration.',
          durationSeconds: 34,
          freqHz: 349.23,
        },
      ],
    },
    {
      courseCode: 'PAD 105',
      title: 'Administrative Thought & Classical Bureaucracy',
      description:
        'Max Weber bureaucracy, Woodrow Wilson, scientific management, and human relations theory.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Weberian Bureaucracy & Scientific Management',
          description:
            'Rational-legal authority, hierarchy, rules, and Taylorism in public organizations.',
          durationSeconds: 34,
          freqHz: 277.18,
        },
      ],
    },
    {
      courseCode: 'PAD 106',
      title: 'Public Sector Ethics & Civic Responsibility',
      description:
        'Ethical conduct, civil service codes, accountability, transparency, and civic obligations.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Code of Conduct & Public Accountability',
          description:
            'Avoiding conflict of interest, impartiality, and fiduciary duty in public office.',
          durationSeconds: 30,
          freqHz: 311.13,
        },
      ],
    },
    {
      courseCode: 'PAD 107',
      title: 'Quantitative Methods for Public Administration',
      description:
        'Applied statistics, demographic data analysis, and policy measurement tools for administrators.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Descriptive Statistics & Administrative Data',
          description:
            'Organizing public sector records, indices, and quantitative decision indicators.',
          durationSeconds: 32,
          freqHz: 369.99,
        },
      ],
    },
  ],
  '200 Level': [
    {
      courseCode: 'PAD 201',
      title: 'Nigerian Local Government Administration',
      description:
        'Structure, functions, 1976 reform, autonomy, and grassroots service delivery in Nigeria.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Evolution & 1976 Local Government Reform',
          description:
            'Historical transition from Native Authorities to the third tier of Nigerian federalism.',
          durationSeconds: 35,
          freqHz: 261.63,
        },
      ],
    },
    {
      courseCode: 'PAD 202',
      title: 'Administrative Law & Constitutional Accountability',
      description:
        'Delegated legislation, administrative tribunals, judicial review, and ombudsman oversight.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Ultra Vires Doctrine, Natural Justice & Tribunals',
          description:
            'Legal controls on administrative discretion and protecting citizens against abuse of power.',
          durationSeconds: 32,
          freqHz: 293.66,
        },
      ],
    },
    {
      courseCode: 'PAD 203',
      title: 'Public Personnel & Human Resource Management',
      description:
        'Merit recruitment, civil service commissions, training, promotion, discipline, and pension administration.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Civil Service Recruitment, Career System & Motivation',
          description:
            'Federal character, merit principles, performance appraisal, and staff development.',
          durationSeconds: 30,
          freqHz: 329.63,
        },
      ],
    },
    {
      courseCode: 'PAD 204',
      title: 'Public Financial Administration & Budgeting',
      description:
        'Government revenue, treasury single account, budget cycle, MTEF, and public auditing.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — The Public Budget Cycle & Fiscal Accountability',
          description:
            'Preparation, legislative authorization, execution, and legislative audit of public funds.',
          durationSeconds: 34,
          freqHz: 349.23,
        },
      ],
    },
    {
      courseCode: 'PAD 205',
      title: 'Theory & Practice of Public Policy Analysis',
      description:
        'Policy agenda setting, rational-comprehensive vs. incremental models, and implementation gaps.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Models of Public Policy Decision-Making',
          description:
            'Comparing rational, incremental, elite, group, and institutional policy frameworks.',
          durationSeconds: 30,
          freqHz: 392.0,
        },
      ],
    },
  ],
  '300 Level': [
    {
      courseCode: 'PAD 301',
      title: 'Research Methods in Public Administration',
      description:
        'Research design, hypothesis testing, survey sampling, and qualitative field inquiry for public affairs.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Problem Statement, Literature Review & Research Design',
          description:
            'Structuring rigorous empirical investigations for administrative and policy studies.',
          durationSeconds: 36,
          freqHz: 261.63,
        },
      ],
    },
    {
      courseCode: 'PAD 302',
      title: 'Comparative Public Administration',
      description:
        'Administrative systems across developed and developing nations, Riggs prismatic model, and reforms.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Fred Riggs Ecology & Comparative Bureaucracies',
          description:
            'Comparing fused, prismatic, and diffracted administrative societies across regions.',
          durationSeconds: 32,
          freqHz: 329.63,
        },
      ],
    },
    {
      courseCode: 'PAD 303',
      title: 'Intergovernmental Relations & Federalism',
      description:
        'Fiscal federalism, revenue allocation, federal-state-local coordination, and constitutional disputes.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Models of Intergovernmental Relations & Fiscal Transfers',
          description:
            'Coordinate-authority, overlapping-authority, and Nigeria’s Federation Account dynamics.',
          durationSeconds: 30,
          freqHz: 392.0,
        },
      ],
    },
    {
      courseCode: 'PAD 304',
      title: 'Development Administration & Public Enterprises',
      description:
        'State-led development planning, parastatals, privatization, commercialization, and PPP models.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Public Enterprises, Privatization & Service Reform',
          description:
            'Evaluating efficiency, governance boards, and public-private partnerships in Nigeria.',
          durationSeconds: 34,
          freqHz: 293.66,
        },
      ],
    },
    {
      courseCode: 'PAD 305',
      title: 'Organizational Behaviour in the Public Sector',
      description:
        'Administrative leadership, organizational culture, motivation, change management, and conflict resolution.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Leadership Styles & Organizational Change in Ministries',
          description:
            'Managing bureaucratic resistance, team morale, and institutional performance.',
          durationSeconds: 32,
          freqHz: 349.23,
        },
      ],
    },
  ],
  '400 Level': [
    {
      courseCode: 'PAD 401',
      title: 'Public Policy Formulation, Implementation & Evaluation',
      description:
        'Advanced policy design, stakeholder mapping, impact evaluation, and policy failure analysis.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Policy Implementation Bottlenecks & Impact Evaluation',
          description:
            'Diagnosing implementation gaps and applying cost-benefit and outcome evaluation.',
          durationSeconds: 36,
          freqHz: 261.63,
        },
      ],
    },
    {
      courseCode: 'PAD 402',
      title: 'Strategic Planning & Public Sector Reform',
      description:
        'New Public Management (NPM), SERVICOM, treasury reforms, and institutional capacity building.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — New Public Management & Nigerian Civil Service Reforms',
          description:
            'From Udoji and Dotun Philips to IPPIS, TSA, and performance-contracting reforms.',
          durationSeconds: 32,
          freqHz: 329.63,
        },
      ],
    },
    {
      courseCode: 'PAD 403',
      title: 'Administrative Ethics, Transparency & Anti-Corruption',
      description:
        'Procurement integrity, whistleblower protection, EFCC/ICPC frameworks, and open governance.',
      semesterNumber: 1,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Public Procurement Accountability & Institutional Integrity',
          description:
            'Strengthening due process, open contracting, and anti-corruption compliance.',
          durationSeconds: 30,
          freqHz: 440.0,
        },
      ],
    },
    {
      courseCode: 'PAD 404',
      title: 'E-Governance, Digital Public Service & Seminar',
      description:
        'Digital government transformation, civic tech, citizen portals, and modern public service delivery.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Digital Transformation & E-Government Architecture',
          description:
            'Deploying digital records, interoperable registries, and transparent online public services.',
          durationSeconds: 34,
          freqHz: 293.66,
        },
      ],
    },
    {
      courseCode: 'PAD 405',
      title: 'Public Administration Research Project & Defense',
      description:
        'Final-year empirical dissertation writing, data interpretation, and oral panel defense.',
      semesterNumber: 2,
      priceNgn: 1500,
      topics: [
        {
          topicTitle: 'Topic 1 — Structuring & Defending Your Public Admin Thesis',
          description:
            'Chapters 1–5 synthesis, scholarly referencing, and confident viva presentation.',
          durationSeconds: 30,
          freqHz: 392.0,
        },
      ],
    },
  ],
};

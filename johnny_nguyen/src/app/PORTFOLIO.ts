
import { v4 as uuid } from 'uuid';
const PORTFOLIO = {
  name: "Duc (Johnny) Nguyen",
  preferred_name: "Johnny",
  role: "Software Engineer",
  pronouns: 'him',
  description: "Building LegalTech softwares, bringing AI to the forefront of legal practice, and creating innovative solutions for complex problems.",
  techs: ["Typescript", "AWS", "Node.js", ".NET Core", "PostgreSQL", "MySQL", "Claude"],
  email: 'cuongdn2001@gmail.com'
}

/**
 * Not rendered on the page — the firefly's only structured source for it. The
 * fuller version (GPA, the fact he worked through it) lives in
 * PORTFOLIO_AI_knowledge.md, which is optional; this stays here so the degree
 * survives that file being trimmed or absent.
 */
const EDUCATION = {
  degree: 'Bachelor of Computer Science (Honours)',
  institution: 'University of Technology Sydney',
  completed: 'December 2023',
  honours: 'First Class Honours',
};

/**
 * What sits underneath a tech pill. A tag listed here unfurls its services when
 * a visitor hovers (or taps) it; anything absent stays a plain pill. Keys must
 * match `PORTFOLIO.techs` exactly.
 */
const TECH_SERVICES: Record<string, string[]> = {
  AWS: ['EC2', 'ECS', 'ECR','EventBridge', 'Lambda', 'RDS', 'S3', 'CloudFront', 'IAM', 'CloudWatch', 'CloudFormation', 'Route 53'],
};

/**
 * The resume as it appears on the page. The PDF is self-hosted and is both the
 * download target and the fallback if a page image will not render; the page
 * images beside it are generated from that PDF by `npm run resume`.
 */
const RESUME = {
  pdf: '/resume.pdf',
  navTitle: 'View my resume without leaving the page',
  downloadLabel: 'Download PDF',
  closeLabel: 'Close resume',
  dialogLabel: `${PORTFOLIO.name} — resume`,
  zoomInLabel: 'Zoom in to read',
  zoomOutLabel: 'Fit the whole page',
  /** `{n}` and `{total}` are substituted per page at render. */
  pageAlt: 'Resume, page {n} of {total}',
  /** Replaces the sheet when a page image fails to load. */
  errorMessage: 'The resume would not render here.',
};

const PROFILE_LINKS = [
  {
    id: uuid(),
    link: "https://github.com/johnnycuongn",
    title: "GitHub",
  },
  {
    id: uuid(),
    link: "https://www.linkedin.com/in/johnny-nguyen-2001jcn/",
    title: "LinkedIn",
  }
]

const CHAT_NAME = 'Firefly';

const CHAT = {
  /** The firefly hosts the chat. It talks about you, never as first person. */
  name: CHAT_NAME,
  greeting: `Hi — I hang around this page. Ask me anything about ${PORTFOLIO.preferred_name}.`,
  chips: [
    { label: `Tell me about ${PORTFOLIO.preferred_name}`, question: `Who is ${PORTFOLIO.preferred_name}? Tell me about ${PORTFOLIO.pronouns}.` },
    { label: 'His experience', question: `What's ${PORTFOLIO.preferred_name}'s experience?` },
    { label: 'His projects', question: `What are ${PORTFOLIO.preferred_name}'s projects?` },
    { label: 'Resume', question: `Can I see ${PORTFOLIO.preferred_name}'s resume?` },
    { label: `Fun fact about ${PORTFOLIO.preferred_name}`, question: `Tell me a fun fact about ${PORTFOLIO.preferred_name}.` },
  ],
  placeholder: `Ask about ${PORTFOLIO.preferred_name}…`,
  /** Quiet nudge beside the beacon while the Experience section is in view. */
  hintLabel: 'Ask me',
  privacyNote: `This chat stays in your browser. ${PORTFOLIO.preferred_name} won't see it. Tell me to email him instead.`,
  clearLabel: 'Clear',
  /** Action label on a reply where Firefly has a complete message ready to send. */
  sendLabel: 'Send it',
  /** Replaces `sendLabel` while the POST to /api/contact is in flight. */
  sendingLabel: 'Sending…',
  /** Terminal success state. Deliberately not a button — there is nothing left to press. */
  sentLabel: `Sent — ${PORTFOLIO.preferred_name} will see it`,
  /** Every send failure lands here: the visitor gets the mailto they would have had anyway. */
  sendFailedLabel: 'Email him directly',
  /** Action label on a reply that opens the resume viewer. */
  resumeLabel: 'Open resume',
  /** Shown client-side when the request never made it back at all (offline, parse failure). */
  offlineMessage: `Can't reach my brain from here. ${PORTFOLIO.preferred_name}'s inbox always works though — ${PORTFOLIO.email}.`,
  /** Beacon aria-label when the panel is closed. */
  openLabel: `Ask ${CHAT_NAME} about ${PORTFOLIO.preferred_name}`,
  /** Beacon and panel-header aria-label when the panel is open. */
  closeLabel: 'Close chat',
  /** Dialog aria-label for the panel itself. */
  dialogLabel: `Chat with ${CHAT_NAME}`,
};

const ASK = {
  /** One line under the name on the /ask landing, before anyone has asked. */
  intro: `Ask anything about ${PORTFOLIO.preferred_name} — his work answers back.`,
  placeholder: `Ask about ${PORTFOLIO.preferred_name}…`,
  /** Label above the recap trail of past exchanges. */
  historyLabel: 'so far',
  /** Quiet route back to the scrolling site. */
  backLabel: 'or scroll the classic site',
  /** Honest line about logging — /ask stores anonymous transcripts, the main chat does not. */
  privacyNote: 'Anonymous conversations may be saved to improve this page.',
  clearLabel: 'Start over',
  /** Kicker prefix above a slide headline, before the visitor's own words. */
  kickerPrefix: 'you asked',
  /** aria-label for the slide region. */
  slideLabel: `About ${PORTFOLIO.preferred_name}`,
  /** Nav entry on the main page linking to /ask. */
  navLabel: 'Ask',
  /** Card title above the /ask contact form. */
  formTitle: `Send ${PORTFOLIO.preferred_name} a message`,
  nameLabel: 'Your name',
  emailLabel: 'Your email',
  messageLabel: 'Your message',
  /** Placeholder when the model drafted nothing — the form asks instead. */
  messagePrompt: 'What should he know?',
  /** Read-back heading on the confirm step. */
  confirmTitle: `Send this to ${PORTFOLIO.preferred_name}?`,
  confirmLabel: 'Send it',
  editLabel: 'Keep editing',
};

interface JobTimeLineItem {
  year: string;
  /** Short label for the timeline axis, e.g. '2023'. Falls back to `year`. */
  axisLabel?: string;
  title: string;
  company: string;
  /** Company logo under /public — square marks read best at card size. */
  logo: string;
  content: string;
  link: string;
  stacks: string[];
}
const JobTimelineData: JobTimeLineItem[] = [
  {
    year: 'Oct 2026 - Present',
    title: 'Software Engineer',
    content: "LegalTech software engineer, building AI solutions for lawyers",
    axisLabel: 'Now',
    company: 'LEAP Legal Software',
    logo: '/logos/leap.svg',
    link: 'https://www.leaplegalsoftware.com/au/',
    stacks: ['Typescript', 'Svelte', 'JavaScript', 'Claude', 'Codex', 'AWS', '.NET Core', 'PostgreSQL', 'Docker'],
  },
  {
    year: 'Mar 2025 - Oct 2026',
    title: 'Software Engineer', 
    content: "Worked on enterprise systems across various industry sectors, including finance, advertising compliance, NDIS and insurance. Owned the development of new features, infrastructure, and solutions end-to-end.",
    axisLabel: 'Now',
    company: 'iMSX',
    logo: '/logos/imsx.png',
    link: 'https://imsx.com.au/',
    stacks: ['Typescript', 'AWS', 'Angular', '.NET Core', 'PostgreSQL', 'MySQL', 'MSSQL', 'Docker'],
  },
  {
    year: 'Nov 2024 - Feb 2025', 
    title: 'Software Engineer Intern', 
    content: "Built and managed a License Management System from the ground up, used to administer SharePoint licenses for 20+ clients.",
    axisLabel: '2024–25',
    company: 'WebVine',
    logo: '/logos/webvine.svg',
    link: 'https://webvine.com.au/',
    stacks: ['React', 'Next.js', 'Typescript', 'TailwindCSS', '.NET Core', 'Sharepoint SPFx', 'Azure'],
  },
  {
    year: 'Feb 2023 - Oct 2023',
    title: 'Junior Software Engineer',
    axisLabel: '2023',
    company: 'OreFox AI',
    logo: '/logos/orefox.png',
    content: 'Worked closely with senior engineers to improve the Orefox GeoDesk platform and build new apps, owning advanced features including the Scrum Board, Geological Map, Marketplace, and Geologist Chat platform."',
    link: 'https://orefox.com/',
    stacks: ['React', 'Typescript', 'jQuery', 'Django', 'PostgreSQL', 'GeoDjango', 'AWS'],
  },
  {
    year: 'Mar 2022 - Dec 2022',
    title: 'Software Engineer',
    axisLabel: '2022',
    company: 'Queensland Murray Darling Catchment',
    logo: '/logos/qmdcl.png',
    link: 'https://qmdcl.org.au/',
    content: 'Led the development of Water Quality Monitoring platforms, built a new mobile app for river rangers to collect water data in offline mode, migrated from Excel to admin platform for data visualisation and analytics.',
    stacks: ['React', 'React Native','Typescript', 'Node.js', 'Material UI', 'Firebase']
    }
];

interface Project {
  id: string;
  title: string;
  image: string;
  github: string;
  description: string;
  stacks: string[];
}

const PROJECTS: Project[] = [
  {
    id: uuid(),
    title: 'Support Guides Content Management System',
    github: 'https://www.hearingmattersaustralia.org/',
    image: 'https://raw.githubusercontent.com/johnnycuongn/Portfolio/master/Public/hma_combine.png',
    description: 'A Content Management System for Hearing Matters Australia, a non-profit organisation. The CMS allows the organisation to manage their website content, including news, events, and resources.',
    stacks: ["React", "Typescript", "Firebase"]
  },
  {
    id: uuid(),
    title: 'Water Quality Monitoring Platform',
    image: 'https://raw.githubusercontent.com/johnnycuongn/Portfolio/master/Public/masked_events_data_tab.png',
    github: 'https://qmdcl-water-project-staging.web.app/',
    description: 'Allow river rangers to collect water quality data in their tablets, and sync the data with site managers',
    stacks: ["React", "Chart.js", "React Native", "Typescript", "Node.js", "Material UI", "Firebase"]
  },
  {
    id: uuid(),
    title: 'Smart Inventory Management System',
    github: 'https://github.com/johnnycuongn/Inventory-Management-Sytem',
    image: 'https://raw.githubusercontent.com/johnnycuongn/Inventory-Management-Sytem/main/github_resources/poster.png',
    description: 'A Smart Inventory System leveraging RFID technology to enhance efficiency in Inbound and Outbound Warehouse Processes.',
    stacks: ["React", "Chart.js", "Typescript", "Node.js", "MongoDB", "Vercel"]
  },
  {
    id: uuid(),
    title: 'Supplier Receipt Tracker',
    image: 'https://raw.githubusercontent.com/johnnycuongn/sp_app/master/github_resources/poster.png',
    github: 'https://github.com/johnnycuongn/sp_app',
    description: 'The Supplier Receipt Tracker is designed to streamline invoice management for businesses in Retail, Manufacturing, Construction, and Hospitality sectors. This intuitive platform helps users track both digital and physical invoices, providing a comprehensive dashboard to monitor financial health.',
    stacks: ["React", "Typescript", "Firebase", "Chart.js"]
  },
];

export { JobTimelineData as TimelineData, PORTFOLIO, PROFILE_LINKS, PROJECTS, CHAT, ASK, RESUME, TECH_SERVICES, EDUCATION };
export type { JobTimeLineItem, Project };

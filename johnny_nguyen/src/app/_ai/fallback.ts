import type { ChatAction } from './types';
import type { SlideFormat } from './slides';
import { PORTFOLIO, TimelineData, PROJECTS, CHAT, EDUCATION } from '../PORTFOLIO';

export interface FallbackAnswer {
  id: string;
  /** Lowercase words or phrases. Matched as whole words against the question. */
  triggers: string[];
  answer: string;
  action?: ChatAction;
  /**
   * /ask only: render this answer as one of the rendered slides instead of
   * prose. The timeline and the project rail are built from PORTFOLIO data, so
   * they work with no model and no cache — which is exactly when this canned
   * answer is what the visitor gets. `headline` replaces `answer` there,
   * because the slide underneath carries the detail and the words above it
   * have to stay slide-short.
   */
  slide?: { format: SlideFormat; headline: string };
}

const current = TimelineData[0];
const projectTitles = PROJECTS.map((p) => p.title);
// TimelineData is most-recent first, and `year` is a range like "Mar 2022 - Dec
// 2022" — the first four-digit run in the oldest entry is where he started.
const firstYear = TimelineData[TimelineData.length - 1].year.match(/\d{4}/)?.[0];

/** Convert a number to English words for small counts (1-9+). */
function numberToWord(n: number): string {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  return n < words.length ? words[n] : String(n);
}

/** Sentence-leading count: "Four", "Three". */
function countWord(n: number): string {
  const word = numberToWord(n);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

const emailAction: ChatAction = { label: 'Email Johnny', href: `mailto:${PORTFOLIO.email}` };

export const FALLBACK_ANSWERS: FallbackAnswer[] = [
  {
    id: 'who',
    triggers: ['who', 'about him', 'about johnny', 'introduce', 'himself'],
    // Deliberately not interpolating PORTFOLIO.description: that is hero copy
    // written to be read, and it lands as marketing when spoken aloud by the
    // firefly. Role and stack still come from the data, so this cannot drift.
    answer: `Johnny's a ${PORTFOLIO.role.toLowerCase()} — mostly ${PORTFOLIO.techs.slice(0, 3).join(', ')}, across the stack. He's been building things professionally since 2022. What would you like to know?`,
  },
  {
    id: 'now',
    triggers: ['now', 'currently', 'current', 'leap', 'these days', 'working on', 'latest'],
    // Company and title come from the data; the sentence after the dash is
    // hand-written for the current role, so change it with the job.
    answer: `He's at ${current.company} as a ${current.title.toLowerCase()}, building AI solutions for lawyers. Before that, enterprise systems at ${TimelineData[1].company} — finance, advertising compliance, NDIS and insurance. I can go into any of it.`,
    action: { label: current.company, href: current.link },
  },
  {
    id: 'stack',
    triggers: ['stack', 'tech', 'technologies', 'technology', 'languages', 'tools', 'typescript', 'aws', 'skills'],
    answer: `Mostly ${PORTFOLIO.techs.slice(0, 4).join(', ')} these days, with ${PORTFOLIO.techs.slice(4).join(' and ')} underneath. He's worked in React, Angular, .NET and Django too, so he picks up whatever the job needs.`,
  },
  {
    id: 'education',
    // Sits ahead of 'experience' on purpose: "educational background" matches a
    // trigger in both, and a tie goes to whichever comes first here.
    triggers: ['education', 'educational', 'study', 'studied', 'degree', 'university', 'uni',
      'college', 'graduate', 'graduated', 'honours', 'gpa', 'uts'],
    answer: `${EDUCATION.degree} at the ${EDUCATION.institution}, finished ${EDUCATION.completed} with ${EDUCATION.honours}. He was already working through most of it.`,
  },
  {
    id: 'experience',
    triggers: ['experience', 'roles', 'jobs', 'job', 'worked', 'background', 'career', 'history'],
    answer: `${countWord(TimelineData.length)} roles so far — ${TimelineData.map((j) => j.company).join(', ')}. Everything from water-quality monitoring for river rangers to enterprise invoicing systems. Ask about any one of them.`,
    slide: {
      format: 'experience',
      headline: `${countWord(TimelineData.length)} roles${firstYear ? `, ${firstYear} to now` : ' so far'}.`,
    },
  },
  {
    id: 'projects',
    triggers: ['projects', 'project', 'side project', 'side projects', 'built', 'github', 'portfolio'],
    answer: `A few — ${projectTitles.slice(0, 2).join(' and ')}, among others. They're all on his GitHub if you want to poke around the code.`,
    action: { label: 'GitHub', href: 'https://github.com/johnnycuongn' },
    slide: {
      format: 'projects',
      headline: 'Things he built outside work.',
    },
  },
  {
    id: 'resume',
    triggers: ['resume', 'resumes', 'cv', 'pdf', 'download'],
    answer: 'Full resume is one click away.',
    action: { label: CHAT.resumeLabel, opens: 'resume' },
  },
  {
    id: 'contact',
    triggers: ['contact', 'email', 'reach', 'hire', 'hiring', 'linkedin', 'get in touch', 'talk to him'],
    answer: `Easiest is email — ${PORTFOLIO.email}. He's on LinkedIn too, and he does actually reply.`,
    action: emailAction,
  },
  {
    id: 'looking',
    triggers: ['looking for', 'available', 'availability', 'open to', 'opportunities', 'next role', 'looking'],
    answer: `He's happiest on product work where he owns a feature end to end. If you've got something in mind, email him at ${PORTFOLIO.email} — that's the fastest route.`,
    action: emailAction,
  },
];

export const CATCH_ALL: FallbackAnswer = {
  id: 'catch-all',
  triggers: [],
  answer: `That one's beyond my glow, honestly. Worth asking Johnny directly — ${PORTFOLIO.email}.`,
  action: emailAction,
};

function normalize(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
}

/**
 * Keyword-overlap scoring. Longer trigger phrases outweigh single words, so
 * "looking for" beats a stray "for". Below one match, returns the catch-all.
 */
export function matchFallback(question: string): FallbackAnswer {
  const haystack = normalize(question);
  let best: FallbackAnswer | null = null;
  let bestScore = 0;

  for (const entry of FALLBACK_ANSWERS) {
    let score = 0;
    for (const trigger of entry.triggers) {
      if (haystack.includes(` ${trigger} `)) {
        score += trigger.split(' ').length;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }

  return best && bestScore > 0 ? best : CATCH_ALL;
}

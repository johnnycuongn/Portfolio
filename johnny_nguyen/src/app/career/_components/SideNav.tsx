'use client';

/**
 * The persistent navigation surface, shared by every career screen: a 240px column
 * on the left at `lg` and up, a 56px bar plus a drawer below it.
 *
 * It is mounted once by `CareerChrome` rather than by each screen, which is the one
 * structural change here — see that file's header for why the gate no longer forces
 * the old arrangement, and `scripts/check-nav.ts` for what the old one cost.
 *
 * Links stay inside whichever tree you are in. From `/career/admin` the nav points
 * at the admin twins of each screen, from `/career` at the read-only ones, so you
 * never silently lose your editable session by clicking "Achievements".
 *
 * The underline that marked the active tab does not survive the rotation — a rule
 * under a row reads as a divider, not as a position — so the active item is a
 * filled `surface-2` pill with the signal colour moved onto the icon. A pill painted
 * in the signal colour would fight the panels it sits beside in all six themes;
 * 17px of it does not.
 *
 * A column also has vertical room the row never had. "Edit layout" was hidden below
 * `lg` purely because five controls do not fit across 390px; here it is visible
 * whenever the session can edit.
 */

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  TbLayoutDashboard,
  TbLayoutGrid,
  TbMenu2,
  TbPlus,
  TbTable,
  TbTargetArrow,
  TbTrophy,
} from 'react-icons/tb';

import { useCareerChrome } from './PanelLayout/CareerChrome';
import QuickAdd from './QuickAdd/QuickAdd';
import ThemeSwitcher from './ThemeSwitcher';

const NAV = [
  { href: '', label: 'Dashboard', Icon: TbLayoutDashboard },
  { href: '/table', label: 'Master table', Icon: TbTable },
  { href: '/achievements', label: 'Achievements', Icon: TbTrophy },
] as const;

/**
 * A finger needs 44px, and it takes it as a `min-height` rather than a height:
 * that is the difference between a target that is big enough and a column that has
 * been inflated to make it so — the padding, border and background stay where they
 * are, the box just refuses to measure under 44.
 *
 * The same rows render in both contexts, so the floor is conditional rather than
 * passed in: 44 in the drawer, back to the 40px `h-10` rhythm at `lg`, where the
 * column is a mouse target and four inflated rows would cost real height. The phone
 * bar's own buttons below are unconditionally 44, since that bar has no desktop
 * form to collapse back to.
 *
 * `ThemeSwitcher`'s sidebar row carries the identical trio, which is what keeps the
 * bottom block aligned at both sizes.
 */
const TOUCH = 'min-h-[44px] lg:min-h-0';

/** One geometry for every row in the column, so the icon gutter lines up. */
const ROW = `flex h-10 ${TOUCH} w-full items-center gap-3 rounded-lg text-[14px] transition-colors`;
const ICON = 'h-[17px] w-[17px] shrink-0';

const rowTone = (active: boolean) =>
  active ? 'bg-surface-2 font-medium text-ink' : 'text-ink-muted hover:bg-surface hover:text-ink';

export default function SideNav() {
  const pathname = usePathname() ?? '/career';
  const chrome = useCareerChrome();
  const reduceMotion = useReducedMotion() ?? false;
  const [quickOpen, setQuickOpen] = useState(false);
  const [drawer, setDrawer] = useState(false);

  const hamburger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const opened = useRef(false);

  const admin = pathname.startsWith('/career/admin');
  const root = admin ? '/career/admin' : '/career';
  const editable = chrome?.editable ?? false;

  // Goal detail is the fourth screen but never a destination you navigate to cold —
  // it is a drill-in from the dashboard, the table or the log. So it appears in the
  // nav only while you are standing on it, indented under the screen you came from.
  const onGoal = /\/career(\/admin)?\/goal\//.test(pathname);

  const closeDrawer = useCallback(() => setDrawer(false), []);
  const closeQuick = useCallback(() => setQuickOpen(false), []);
  // Quick add is a dialog of its own, so the drawer that launched it gets out of
  // the way rather than stacking a second overlay behind the first.
  const openQuick = useCallback(() => {
    setQuickOpen(true);
    setDrawer(false);
  }, []);

  // One keystroke from anywhere, which is most of what "adding takes under ten
  // seconds" means in practice. Ignored while you are typing in something else.
  useEffect(() => {
    if (!editable) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'q' && event.key !== 'Q') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      ) {
        return;
      }
      event.preventDefault();
      openQuick();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, openQuick]);

  // The drawer is navigation, so arriving somewhere is the signal to close it. The
  // links close it themselves too, but this also catches a back button and a
  // redirect, which they cannot.
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawer(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);

  // The page behind must not scroll under the drawer — a scrim you can scroll past
  // reads as the drawer sliding off rather than as the page moving.
  useEffect(() => {
    if (!drawer) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [drawer]);

  /**
   * Focus follows the drawer in and back out again. Nothing is trapped — the drawer
   * is a menu, not a transaction, and a trap you can only leave with Escape is worse
   * than a panel you can tab out of. But the closing half is not optional: the
   * element that had focus is being unmounted, and without this the caret is dropped
   * at the top of the document. `opened` keeps the first render from stealing focus
   * to a hamburger nobody has touched.
   */
  useEffect(() => {
    if (drawer) {
      opened.current = true;
      const id = requestAnimationFrame(() => {
        panel.current?.querySelector<HTMLElement>('a, button')?.focus();
      });
      return () => cancelAnimationFrame(id);
    }
    if (opened.current) {
      opened.current = false;
      hamburger.current?.focus();
    }
  }, [drawer]);

  const isActive = (href: string) => {
    const full = `${root}${href}`;
    return href === '' ? pathname === full || pathname === `${full}/` : pathname.startsWith(full);
  };

  /**
   * Both the fixed column and the drawer render this, byte for byte, so the two can
   * never drift into being different navigations.
   *
   * The three blocks are flex children of a column with no overflow of its own:
   * only the nav list scrolls. Scrolling the whole column instead would clip the
   * theme popover, which opens upward out of the block below — CSS computes the
   * other axis to `auto` the moment you set one, so an `overflow-y` here is also an
   * `overflow-x`, and that popover is wider than the column on purpose.
   */
  const column = () => (
    <>
      <div className="px-3 pt-3">
        <Link
          href={root}
          onClick={closeDrawer}
          className={`type-display flex h-10 ${TOUCH} items-center rounded-lg px-3 text-[20px] text-ink`}
        >
          Career Dashboard
        </Link>
      </div>

      <nav aria-label="Sections" className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 pt-2">
        {NAV.map(({ href, label, Icon }) => {
          const active = isActive(href);
          return (
            <Fragment key={label}>
              <Link
                href={`${root}${href}`}
                onClick={closeDrawer}
                aria-current={active ? 'page' : undefined}
                className={`${ROW} px-3 ${rowTone(active)}`}
              >
                <Icon
                  aria-hidden="true"
                  className={`${ICON} ${active ? 'text-signal' : 'text-ink-faint'}`}
                />
                <span className="truncate">{label}</span>
              </Link>

              {/* Indented under Dashboard, which is where every route into it starts.
                  It is a span, not a link: you are already here. */}
              {href === '' && onGoal ? (
                <span aria-current="page" className={`${ROW} pl-9 pr-3 ${rowTone(true)}`}>
                  <TbTargetArrow aria-hidden="true" className={`${ICON} text-signal`} />
                  <span className="truncate">Goal detail</span>
                </span>
              ) : null}
            </Fragment>
          );
        })}
      </nav>

      {/* Everything that acts on the ledger rather than moving around it. It is the
          last static child of the column, so the scrolling nav list above can never
          push it off the bottom. */}
      <div className="flex shrink-0 flex-col gap-1 border-t border-rule px-3 py-3">
        {editable ? (
          <button
            type="button"
            onClick={openQuick}
            className={`${ROW} bg-signal px-3 font-medium text-ink-on-signal hover:bg-signal-hover`}
          >
            <TbPlus aria-hidden="true" className={ICON} />
            <span>Quick add</span>
            <span className="type-condensed ml-auto rounded-[3px] border border-ink-on-signal/40 px-[5px] py-px text-[11px] opacity-80">
              Q
            </span>
          </button>
        ) : null}

        <ThemeSwitcher variant="sidebar" />

        {editable && chrome ? (
          <button
            type="button"
            onClick={() => chrome.setEditMode(!chrome.editMode)}
            aria-pressed={chrome.editMode}
            className={`${ROW} px-3 ${rowTone(chrome.editMode)}`}
          >
            <TbLayoutGrid
              aria-hidden="true"
              className={`${ICON} ${chrome.editMode ? 'text-signal' : 'text-ink-faint'}`}
            />
            <span>{chrome.editMode ? 'Done editing' : 'Edit layout'}</span>
          </button>
        ) : (
          <span className={`flex h-10 ${TOUCH} items-center px-3 text-[12px] text-ink-muted`}>
            Read-only
          </span>
        )}
      </div>
    </>
  );

  return (
    <>
      {/* Opaque, not frosted. At 95% the page scrolled visibly through the old bar —
          barely noticeable on the light themes, obvious on carbon. A blur behind an
          opaque background does nothing, so it goes too. */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-rule bg-ground lg:flex">
        {column()}
      </aside>

      {/* Below `lg` the column has nowhere to stand: 240px of a 390px screen is the
          screen. So it collapses to a bar carrying the two things worth a permanent
          slot — where you are and the one action — and hands the rest to a drawer. */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-1 border-b border-rule bg-ground px-2 lg:hidden">
        <button
          ref={hamburger}
          type="button"
          onClick={() => setDrawer(true)}
          aria-expanded={drawer}
          aria-label="Menu"
          className="flex h-11 w-11 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface hover:text-ink"
        >
          <TbMenu2 aria-hidden="true" className="h-[19px] w-[19px]" />
        </button>

        <Link
          href={root}
          className="type-display flex min-h-[44px] items-center px-1 text-[19px] text-ink"
        >
          Career Dashboard
        </Link>

        {editable ? (
          <button
            type="button"
            onClick={openQuick}
            aria-label="Quick add"
            className="ml-auto flex h-11 w-11 items-center justify-center rounded-md bg-signal text-ink-on-signal transition-colors hover:bg-signal-hover"
          >
            <TbPlus aria-hidden="true" className="h-[19px] w-[19px]" />
          </button>
        ) : null}
      </header>

      {/* Two keyed siblings rather than one wrapper: `AnimatePresence` reads the keys
          off its direct children, and a Fragment between them takes the exit
          animation with it. */}
      <AnimatePresence>
        {/*
          The scrim's opacity is the animated value rather than a `/40` on the
          colour: the ledger tokens are bare `var(--…)`, which Tailwind cannot split
          into channels for an opacity modifier.
        */}
        {drawer ? (
          <motion.div
            key="scrim"
            aria-hidden="true"
            onClick={closeDrawer}
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.45 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.18 }}
            className="fixed inset-0 z-40 bg-ink lg:hidden"
          />
        ) : null}

        {drawer ? (
          <motion.div
            key="drawer"
            ref={panel}
            role="dialog"
            aria-label="Navigation"
            initial={reduceMotion ? { opacity: 0 } : { x: '-100%' }}
            animate={reduceMotion ? { opacity: 1 } : { x: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { x: '-100%' }}
            transition={{ duration: reduceMotion ? 0.12 : 0.24, ease: [0.2, 0.7, 0.3, 1] }}
            className="fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r border-rule bg-ground lg:hidden"
          >
            {column()}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {editable ? <QuickAdd open={quickOpen} onClose={closeQuick} /> : null}
    </>
  );
}

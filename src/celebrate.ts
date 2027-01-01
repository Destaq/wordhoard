// Record milestones as soon as a save finishes. Only the celebration
// waits for a pause in writing, and it never takes focus from the editor.
import type {Badge, Entries, Projects} from './types.ts';
import {$, art, escape, icon} from './ui.ts';
import {host} from './host.ts';
import {returnToWriting, typing} from './glass.ts';
import {unsaved} from './store.ts';
import {seenBadges,rememberBadges,watchRevisions} from './badge-records.ts';

const PAUSE = 2500, SHOWN = 8000;
// iOS places the caret a moment after a tap, on whatever is there by then. The
// closed card stays a little longer, unseen, so the caret can't move beneath it.
const GONE = host.platform === 'ios' ? 700 : 260;

// state() returns {entries, projects, today}; open() shows the Badges page;
// measured() hears how far every badge is, earned or not.
export function watchBadges(state: () => {entries: Entries, projects: Projects, today: string}, open: () => void, measured?: (badges: Badge[]) => void) {
  let timer: number | undefined, latest: Badge[] = [];
  function schedule() {
    clearTimeout(timer);
    if (unsaved() || !latest.length) return;
    timer = setTimeout(() => {
      // Never cover the page while the keyboard is up. Closing it checks again.
      if (unsaved() || document.documentElement?.dataset.keyboard) return;
      const seen = seenBadges(latest);
      if (!seen) return;
      const fresh = latest.filter(b => b.earned && !seen.has(b.key));
      if (!fresh.length) return;
      // On a phone it would lie on the state of sync in Settings, so it waits.
      if (host.platform === 'ios' && document.querySelector('main.settings')) return schedule();
      for (const b of fresh) seen.add(b.key);
      rememberBadges(seen);
      celebrate(fresh, open);
    }, PAUSE);
  }
  window.addEventListener('savestate', schedule);
  return watchRevisions(state, badges => {
    latest = badges;
    measured?.(badges);
    // The first check records what is already earned without a fuss.
    const known = seenBadges(badges);
    rememberBadges(known ?? badges.filter(b => b.earned).map(b => b.key));
    schedule();
  });
}

const list = (names: string[]) => names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

export function celebrate(badges: Badge[], open: () => void) {
  const first = badges[0];
  if (!first) return;
  document.querySelector('.earned-card')?.remove();
  const many = badges.length > 1, shown = badges.slice(0, 3);
  const names = badges.map(b => b.name);
  const title = many ? (badges.length > 3 ? names.slice(0, 2).join(', ') + ` and ${badges.length - 2} more` : list(names)) : first.name;
  const card = document.createElement('section');
  card.className = 'earned-card';
  card.setAttribute('role', 'status');
  card.innerHTML = `<div class="earned-art${many ? ' many' : ''}">${shown.map(b => art(b.id)).join('')}</div>
    <div class="earned-text">
      <p class="earned-eyebrow">${many ? badges.length + ' badges earned' : 'Badge earned'}</p>
      <h2>${escape(title)}</h2>
      ${many ? '' : `<p>${escape(first.desc)}</p>`}
      <button type="button" class="text-btn" data-see>See your badges</button>
    </div>
    <button type="button" class="ib earned-close" aria-label="Dismiss" title="Dismiss">${icon('x')}</button>`;
  document.body.append(card);

  let timer: number | undefined;
  const close = () => {
    clearTimeout(timer);
    card.classList.add('leaving');
    setTimeout(() => card.remove(), GONE);
  };
  const wait = () => { clearTimeout(timer); timer = setTimeout(close, SHOWN); };
  $('.earned-close', card).onclick = () => {
    close();
    // The button goes with the card, so the next words would go nowhere. On a
    // phone the tap also takes the keyboard away, but only a writer wants it back.
    if (host.platform !== 'ios') (document.querySelector<HTMLElement>('#editor') ?? $('#main')).focus({preventScroll:true});
    else if (typing()) returnToWriting();
  };
  $('[data-see]', card).onclick = () => { close(); open(); };
  card.addEventListener('pointerenter', () => clearTimeout(timer));
  card.addEventListener('pointerleave', wait);
  card.addEventListener('focusin', () => clearTimeout(timer));
  card.addEventListener('focusout', wait);
  wait();

  requestAnimationFrame(() => {
    const box = $('.earned-art', card).getBoundingClientRect();
    confetti(box.left + box.width / 2, box.top + box.height / 2);
  });
}

// Flecks of colored paper thrown up from the badge, once. Skipped entirely
// for people who ask for reduced motion, and cleaned up when done.
function confetti(x: number, y: number) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const ratio = Math.min(devicePixelRatio || 1, 2), width = innerWidth, height = innerHeight;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  if (!ctx) { canvas.remove(); return; }
  ctx.scale(ratio, ratio);
  const css = getComputedStyle(document.documentElement);
  const palette = ['--accent', '--mid'].map(v => css.getPropertyValue(v).trim()).filter(Boolean)
    .concat(['#d9a441', '#c86f54', '#6fa8bd', '#e9dcc0']);
  const pieces = Array.from({length: 120}, () => {
    const angle = -Math.PI / 2 + (Math.random() - .5) * 2.2, speed = 6 + Math.random() * 10;
    return {
      x: x + (Math.random() - .5) * 30, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      w: 5 + Math.random() * 6, h: 3 + Math.random() * 4, turn: Math.random() * 6.3,
      spin: (Math.random() - .5) * .3, flip: Math.random() * 6.3,
      color: palette[Math.floor(Math.random() * palette.length)] ?? '#d9a441',
    };
  });
  const life = 2400;
  let start: number | undefined, last: number | undefined;
  const frame = (now: number) => {
    start ??= now;
    const step = Math.min(3, (now - (last ?? now)) / 16.7 || 1), age = now - start;
    last = now;
    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = Math.min(1, Math.max(0, (life - age) / (life * .35)));
    for (const p of pieces) {
      p.vy += .3 * step;
      p.vx *= .985 ** step;
      p.vy *= .985 ** step;
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.turn += p.spin * step;
      p.flip += .14 * step;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.turn);
      ctx.fillStyle = p.color;
      const h = p.h * Math.abs(Math.cos(p.flip));
      ctx.fillRect(-p.w / 2, -h / 2, p.w, h);
      ctx.restore();
    }
    if (age < life && !document.hidden) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

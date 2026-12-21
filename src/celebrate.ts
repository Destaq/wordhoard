// A small celebration the first time each badge is earned. The check runs
// when the writer pauses after a save, so it never lands mid-sentence, and
// it never takes focus from the editor.
import type {Badge, Entries, Projects} from './types.ts';
import {$, art, escape, icon} from './ui.ts';
import {collectionStats} from './badges.ts';
import {unsaved} from './store.ts';

const SEEN = 'wordhoard:badges-seen';
const PAUSE = 2500, SHOWN = 8000;

function seen() {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(SEEN) ?? 'null');
    return Array.isArray(ids) ? new Set(ids.filter((id): id is number => typeof id === 'number')) : null;
  } catch { return null; }
}
function keep(ids: Iterable<number>) {
  try { localStorage.setItem(SEEN, JSON.stringify([...ids])); } catch {}
}

// state() returns {entries, projects, today}; open() shows the Badges page.
export function watchBadges(state: () => {entries: Entries, projects: Projects, today: string}, open: () => void) {
  let timer: number | undefined, running = false, again = false;
  async function check() {
    if (unsaved()) return; // The save that follows schedules the next check.
    if (running) { again = true; return; }
    running = true;
    try {
      const {entries, projects, today} = state();
      const {badges} = await collectionStats(entries, projects, today);
      const earned = badges.filter(b => b.earned);
      const known = seen();
      // The first check records what is already earned without a fuss, so
      // only badges earned from here on are celebrated.
      if (!known) return keep(earned.map(b => b.id));
      const fresh = earned.filter(b => !known.has(b.id));
      if (!fresh.length) return;
      for (const b of fresh) known.add(b.id);
      keep(known);
      celebrate(fresh, open);
    } catch {
      // A badge flourish is never worth an error message.
    } finally {
      running = false;
      if (again) { again = false; schedule(); }
    }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(check, PAUSE);
  }
  window.addEventListener('savestate', schedule);
  check();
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
    setTimeout(() => card.remove(), 260);
  };
  const wait = () => { clearTimeout(timer); timer = setTimeout(close, SHOWN); };
  $('.earned-close', card).onclick = close;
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

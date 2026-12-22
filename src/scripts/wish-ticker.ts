/**
 * Thông báo nổi ở góc trái dưới khi có lời chúc / ảnh check-in.
 * MỖI lời chúc / ảnh chỉ báo 1 LẦN trên mỗi trình duyệt (ghi nhớ trong localStorage 'dc-ticker-shown'), không lặp lại.
 * Chỉ ĐỌC dữ liệu: danh sách wishes.ts đã vẽ ([data-wish-list]) + hỏi lại máy chủ (GET) mỗi 20 giây khi tab đang mở.
 * Không đụng vào luồng gửi lời chúc. Khách bấm × để tắt trong phiên này.
 */
import { $, reduced, S } from './shared';

type W = { t: string; name: string; message: string; kind?: 'wish' | 'checkin'; src?: string; vid?: boolean };
const KEY = 'dc-ticker-off';
const SHOW = 5200, GAP = 3800, POLL = 20000, MAX_POLLS = 45; // hỏi máy chủ mỗi 20s, tối đa 15 phút/lượt xem
const SHOWN = 'dc-ticker-shown'; // danh sách lời chúc/ảnh đã báo trên trình duyệt này (mỗi cái chỉ báo 1 lần)

export function startTicker() {
  const sec = $<HTMLElement>('[data-wishes-endpoint]');
  const list = $<HTMLElement>('[data-wish-list]');
  if (!sec || !list) return;
  try { if (sessionStorage.getItem(KEY)) return; } catch {}
  const endpoint = sec.dataset.wishesEndpoint || '';

  // ---- giao diện ----
  const box = document.createElement('aside');
  box.className = 'wt';
  box.setAttribute('aria-live', 'polite');
  box.setAttribute('aria-label', 'Lời chúc mới');
  box.innerHTML = `<span class="wt__ico" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 7.5 12 13l9-5.5M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/></svg></span>
    <a class="wt__body" href="#loi-chuc"><b class="wt__who"></b><span class="wt__msg"></span></a>
    <button type="button" class="wt__x" aria-label="Tắt thông báo lời chúc">×</button>`;
  document.body.append(box);
  const who = box.querySelector('.wt__who')!, msg = box.querySelector('.wt__msg')!;
  box.querySelector('.wt__x')!.addEventListener('click', () => {
    stopped = true; box.classList.remove('is-on');
    try { sessionStorage.setItem(KEY, '1'); } catch {}
    setTimeout(() => box.remove(), 600);
  });

  // ---- dữ liệu ----
  // Mỗi lời chúc / ảnh check-in chỉ báo 1 LẦN trên mỗi trình duyệt: đã báo thì ghi vào localStorage, không báo lại.
  const key = (w: W) => (w.kind || 'wish') + '|' + w.t + '|' + w.name;
  const shown = new Set<string>();
  try { (JSON.parse(localStorage.getItem(SHOWN) || '[]') as string[]).forEach((k) => shown.add(k)); } catch {}
  const markShown = (w: W) => {
    shown.add(key(w));
    try { localStorage.setItem(SHOWN, JSON.stringify([...shown].slice(-400))); } catch {}
  };
  const queue: W[] = [];       // chưa báo trên máy này, cũ trước -> mới sau
  const queued = new Set<string>();
  const ingest = (items: W[], kind: 'wish' | 'checkin' = 'wish') => {
    items = items.filter((w) => w && w.name && (w.message || kind === 'checkin')).map((w) => ({ ...w, kind }));
    items.filter((w) => !shown.has(key(w)) && !queued.has(key(w)))
      .sort((a, b) => Date.parse(a.t) - Date.parse(b.t))
      .forEach((w) => { queued.add(key(w)); queue.push(w); });
  };
  // ảnh check-in (checkin.ts phát sự kiện khi tải/có ảnh mới)
  window.addEventListener('dc:checkins', (e) => {
    const list_ = ((e as CustomEvent).detail || []) as { t: string; name: string; caption: string; src: string; video?: string; vsrc?: string }[];
    ingest(list_.map((c) => ({ t: c.t, name: c.name, message: c.caption, src: c.src, vid: !!(c.video || c.vsrc) })), 'checkin');
  });
  const fromDom = (): W[] => Array.from(list.children).map((li) => ({
    t: li.querySelector('time')?.getAttribute('datetime') || '',
    name: li.querySelector('[data-entry-name]')?.textContent || '',
    message: li.querySelector('[data-entry-message]')?.textContent || '',
  }));
  ingest(fromDom());
  // wishes.ts vẽ lại danh sách (tải xong / khách vừa gửi) -> cập nhật
  new MutationObserver(() => ingest(fromDom())).observe(list, { childList: true });
  // hỏi máy chủ định kỳ để thấy lời chúc người khác vừa gửi
  let polls = 0;
  const poll = async () => {
    if (!endpoint || document.hidden || polls++ >= MAX_POLLS) return;
    try {
      const r = await fetch(endpoint, { cache: 'no-store', credentials: 'omit' });
      const j = await r.json();
      if (j && j.ok && Array.isArray(j.wishes)) ingest(j.wishes as W[]);
    } catch {}
  };
  if (endpoint) setInterval(poll, POLL);

  // ---- vòng hiển thị ----
  let stopped = false;
  // không che: màn chờ, menu, ảnh đầu trang (hero) và lúc khách đang gõ lời chúc
  const busy = () => S.menuOpen || !!document.getElementById('loader') || window.scrollY < window.innerHeight * 0.7 || !!sec.querySelector('form:focus-within');
  const next = () => {
    if (stopped) return;
    if (busy() || !queue.length) { setTimeout(next, 2500); return; }
    const w = queue.shift()!;
    if (shown.has(key(w))) { next(); return; }
    const ck = w.kind === 'checkin';
    const recent = Date.now() - (Date.parse(w.t) || 0) < 30 * 60 * 1000; // trong 30 phút gần đây -> "vừa"
    who.textContent = `${w.name} ${ck ? (recent ? 'vừa check-in' : 'đã check-in') : recent ? 'vừa gửi lời chúc' : 'gửi lời chúc'}`;
    msg.textContent = w.message || (ck ? (w.vid ? 'Đã đăng một video ở Góc check-in' : 'Đã đăng một tấm ảnh ở Góc check-in') : '');
    (box.querySelector('.wt__body') as HTMLAnchorElement).href = ck ? '#goc-checkin' : '#loi-chuc';
    box.classList.toggle('is-ck', ck);
    box.classList.toggle('is-new', recent);
    box.classList.add('is-on');
    markShown(w);
    setTimeout(() => { box.classList.remove('is-on'); setTimeout(next, GAP); }, SHOW + (reduced ? 1500 : 0));
  };
  setTimeout(next, 2500);
}

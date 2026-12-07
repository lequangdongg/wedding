/**
 * Thông báo lời chúc nổi ở góc trái dưới: lần lượt hiện các lời chúc gần nhất, lời chúc MỚI (có người vừa gửi) được ưu tiên.
 * Chỉ ĐỌC dữ liệu: lấy từ danh sách mà wishes.ts đã vẽ ([data-wish-list]) + hỏi lại máy chủ (GET) mỗi 45 giây khi tab đang mở.
 * Không đụng vào luồng gửi lời chúc. Khách bấm × để tắt trong phiên này.
 */
import { $, reduced, S } from './shared';

type W = { t: string; name: string; message: string; kind?: 'wish' | 'checkin'; src?: string };
const KEY = 'dc-ticker-off';
const SHOW = 5200, GAP = 3800, POLL = 20000, MAX_POLLS = 45; // hỏi máy chủ mỗi 20s, tối đa 15 phút/lượt xem
const LAST = 'dc-ticker-last'; // mốc lời chúc mới nhất khách đã thấy (lưu trên máy) -> lần sau vào, lời chúc mới hơn được báo "vừa gửi"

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
  const seen = new Set<string>();
  const key = (w: W) => (w.kind || 'wish') + '|' + w.t + '|' + w.name;
  let recentW: W[] = [], recentC: W[] = [];
  let recent: W[] = [];        // vòng lặp các lời chúc + ảnh check-in gần nhất
  const fresh: W[] = [];       // vừa có, ưu tiên hiện trước
  let lastSeen = 0;
  try { lastSeen = Number(localStorage.getItem(LAST)) || 0; } catch {}
  const firstFor = { wish: true, checkin: true };
  const ingest = (items: W[], kind: 'wish' | 'checkin' = 'wish') => {
    items = items.filter((w) => w && w.name && (w.message || kind === 'checkin')).slice(0, 15).map((w) => ({ ...w, kind }));
    if (!items.length) return; // danh sách chưa tải -> chưa tính là lần đầu
    items.forEach((w) => {
      if (seen.has(key(w))) return;
      seen.add(key(w));
      const t = Date.parse(w.t) || 0;
      // lần đầu tải: chỉ báo "vừa gửi" những cái mới hơn lần trước khách vào trang
      if (!firstFor[kind] || (lastSeen && t > lastSeen)) fresh.push(w);
    });
    firstFor[kind] = false;
    if (kind === 'wish') recentW = items; else recentC = items;
    recent = [...recentW, ...recentC].sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 20);
    const newest = Math.max(lastSeen, ...items.map((w) => Date.parse(w.t) || 0));
    if (newest > lastSeen) { lastSeen = newest; try { localStorage.setItem(LAST, String(newest)); } catch {} }
  };
  // ảnh check-in (checkin.ts phát sự kiện khi tải/có ảnh mới)
  window.addEventListener('dc:checkins', (e) => {
    const list_ = ((e as CustomEvent).detail || []) as { t: string; name: string; caption: string; src: string }[];
    ingest(list_.map((c) => ({ t: c.t, name: c.name, message: c.caption, src: c.src })), 'checkin');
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
  let stopped = false, idx = 0;
  // không che: màn chờ, menu, ảnh đầu trang (hero) và lúc khách đang gõ lời chúc
  const busy = () => S.menuOpen || !!document.getElementById('loader') || window.scrollY < window.innerHeight * 0.7 || !!sec.querySelector('form:focus-within');
  const next = () => {
    if (stopped) return;
    if (busy() || (!fresh.length && !recent.length)) { setTimeout(next, 2500); return; }
    const isNew = fresh.length > 0;
    const w = isNew ? fresh.shift()! : recent[idx++ % recent.length];
    const ck = w.kind === 'checkin';
    who.textContent = `${w.name} ${ck ? (isNew ? 'vừa check-in' : 'đã check-in') : isNew ? 'vừa gửi lời chúc' : 'chúc mừng'}`;
    msg.textContent = w.message || (ck ? 'Đã đăng một tấm ảnh ở Góc check-in' : '');
    (box.querySelector('.wt__body') as HTMLAnchorElement).href = ck ? '#checkin' : '#loi-chuc';
    box.classList.toggle('is-ck', ck);
    box.classList.toggle('is-new', isNew);
    box.classList.add('is-on');
    setTimeout(() => { box.classList.remove('is-on'); setTimeout(next, GAP); }, SHOW + (reduced ? 1500 : 0));
  };
  setTimeout(next, 2500);
}

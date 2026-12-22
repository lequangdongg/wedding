/**
 * CHECK-IN ẢNH: camera (getUserMedia) hoặc chọn ảnh -> nén (tối đa 1280px, JPEG) + đóng dấu "Đông ♥ Châu" ở góc trái
 * -> gửi { type: 'checkin', name, caption, image } tới web app Apps Script (cùng PUBLIC_WISHES_ENDPOINT).
 * Bấm ảnh ở Góc check-in -> xem lớn ngay trên trang (lightbox), không chuyển sang trang khác.
 * Góc check-in: GET ?type=checkins, hỏi lại định kỳ để thấy ảnh khách khác vừa đăng; phát sự kiện 'dc:checkins' cho thông báo nổi.
 */
import { $, $$, guestName, S } from './shared';

export type Checkin = { t: string; name: string; caption: string; id?: string; src: string };

const MAX_SIDE = 1280;
const POLL = 30000, MAX_POLLS = 40;
const dateFmt = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });

let started = false;
export function initCheckin() {
  if (started) return; started = true;
  const root = $<HTMLElement>('[data-ck]');      // khung chụp (chỉ có ở trang /checkin)
  const wall = $<HTMLElement>('[data-ck-wall]'); // Góc check-in (trang /checkin + trang thiệp)
  if (!wall) return;
  const endpoint = (root ?? wall).dataset.endpoint || '';

  const list = $<HTMLUListElement>('[data-ck-list]', wall)!;
  const total = $('[data-ck-total]', wall)!;
  const wallEmpty = $('[data-ck-wall-empty]', wall)!;
  const more = $<HTMLButtonElement>('[data-ck-more]', wall)!;
  // ---------- Góc check-in ----------
  const items: Checkin[] = [];
  const keyOf = (c: Checkin) => c.id || c.t + c.name;
  const card = (c: Checkin, isNew = false) => {
    const li = document.createElement('li'); li.className = 'cp-card' + (isNew ? ' is-new' : '');
    const a = document.createElement('button'); a.type = 'button'; a.className = 'cp-open'; a.setAttribute('aria-label', `Xem lớn ảnh của ${c.name}`);
    a.addEventListener('click', () => openLb(items.findIndex((x) => keyOf(x) === keyOf(c))));
    const img = document.createElement('img'); img.loading = 'lazy'; img.decoding = 'async'; img.alt = `Ảnh check-in của ${c.name}`; img.src = c.src;
    // Drive thumbnail lỗi -> thử đường dẫn ảnh dự phòng
    if (c.id) img.addEventListener('error', () => { if (!img.dataset.alt) { img.dataset.alt = '1'; img.src = `https://lh3.googleusercontent.com/d/${c.id}=w1000`; } }, { once: false });
    a.append(img);
    const cap = document.createElement('p'); cap.className = 'cp-cap'; cap.textContent = c.caption;
    const who = document.createElement('p'); who.className = 'cp-who'; who.textContent = '— ' + c.name;
    const tm = document.createElement('time'); tm.dateTime = c.t; tm.textContent = dateFmt.format(new Date(c.t)); who.append(tm);
    li.append(a); if (c.caption) li.append(cap); li.append(who);
    return li;
  };
  const sync = () => {
    total.textContent = items.length ? `${items.length} ảnh` : '';
    wallEmpty.hidden = items.length > 0;
    more.hidden = items.length <= 8 || wall.classList.contains('is-all');
    window.dispatchEvent(new CustomEvent('dc:checkins', { detail: items.slice(0, 15) }));
  };
  const add = (list_: Checkin[], asNew: boolean) => {
    const fresh = list_.filter((c) => !items.some((x) => keyOf(x) === keyOf(c)));
    if (!fresh.length) return;
    fresh.slice().reverse().forEach((c) => { items.unshift(c); list.prepend(card(c, asNew)); });
    sync();
  };
  more.addEventListener('click', () => { wall.classList.add('is-all'); more.hidden = true; });

  // ---------- Xem ảnh lớn (lightbox) ----------
  let lb: HTMLDialogElement | null = null, cur = 0, lastFocus: HTMLElement | null = null;
  const big = (c: Checkin) => (c.id && !c.src.startsWith('data:') ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(c.id)}&sz=w1600` : c.src);
  function buildLb() {
    lb = document.createElement('dialog'); lb.className = 'lb'; lb.setAttribute('aria-label', 'Xem ảnh check-in');
    lb.innerHTML = `<div class="lb__stage"><span class="lb__count"></span><img class="lb__img" alt="" />
      <button type="button" class="lb__nav lb__nav--prev" aria-label="Ảnh trước">‹</button>
      <button type="button" class="lb__nav lb__nav--next" aria-label="Ảnh sau">›</button>
      <button type="button" class="lb__x" aria-label="Đóng">×</button></div>
      <div class="lb__info"><p class="lb__cap"></p><p class="lb__who"></p></div>`;
    document.body.append(lb);
    const d = lb;
    $('.lb__x', d)!.addEventListener('click', () => d.close());
    $('.lb__nav--prev', d)!.addEventListener('click', () => go(-1));
    $('.lb__nav--next', d)!.addEventListener('click', () => go(1));
    d.addEventListener('click', (e) => { if (e.target === d || (e.target as HTMLElement).classList.contains('lb__stage')) d.close(); });
    d.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') go(-1); if (e.key === 'ArrowRight') go(1); });
    d.addEventListener('close', () => { document.documentElement.style.overflow = ''; S.lenis?.start(); lastFocus?.focus({ preventScroll: true }); });
    // vuốt trái/phải trên điện thoại
    let x0 = 0;
    d.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    d.addEventListener('touchend', (e) => { const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }, { passive: true });
  }
  function paintLb() {
    if (!lb) return;
    const c = items[cur]; if (!c) return;
    const img = $<HTMLImageElement>('.lb__img', lb)!;
    img.src = c.src; // ảnh nhỏ hiện ngay, ảnh lớn thay khi tải xong
    const hi = big(c);
    if (hi !== c.src) { const pre = new Image(); pre.onload = () => { if (items[cur] === c) img.src = hi; }; pre.src = hi; }
    img.alt = `Ảnh check-in của ${c.name}`;
    $('.lb__cap', lb)!.textContent = c.caption;
    const who = $('.lb__who', lb)!; who.textContent = '— ' + c.name;
    const tm = document.createElement('time'); tm.dateTime = c.t; tm.textContent = dateFmt.format(new Date(c.t)); who.append(tm);
    $('.lb__count', lb)!.textContent = `${cur + 1} / ${items.length}`;
    ($('.lb__nav--prev', lb) as HTMLElement).hidden = items.length < 2;
    ($('.lb__nav--next', lb) as HTMLElement).hidden = items.length < 2;
  }
  function go(step: number) { if (!items.length) return; cur = (cur + step + items.length) % items.length; paintLb(); }
  function openLb(i: number) {
    if (i < 0) return;
    if (!lb) buildLb();
    lastFocus = document.activeElement as HTMLElement;
    cur = i; paintLb();
    document.documentElement.style.overflow = 'hidden'; S.lenis?.stop();
    lb!.showModal();
  }

  let polls = 0, firstLoad = true;
  async function load() {
    if (!endpoint || document.hidden) return;
    try {
      const r = await fetch(endpoint + (endpoint.includes('?') ? '&' : '?') + 'type=checkins', { cache: 'no-store', credentials: 'omit' });
      const j = await r.json();
      if (j?.ok && Array.isArray(j.checkins)) {
        if (firstLoad) { firstLoad = false; list.replaceChildren(); items.length = 0; (j.checkins as Checkin[]).forEach((c) => { items.push(c); list.append(card(c)); }); sync(); }
        else add(j.checkins as Checkin[], true);
      }
    } catch { /* im lặng: lần sau thử lại */ }
  }
  sync();
  void load();
  if (endpoint) { const id = setInterval(() => { if (++polls > MAX_POLLS) clearInterval(id); else void load(); }, POLL); }


  if (!root) return;
  // ================= KHUNG CHỤP =================
  const video = $<HTMLVideoElement>('[data-ck-video]', root)!;
  const shot = $<HTMLImageElement>('[data-ck-shot]', root)!;
  const empty = $('[data-ck-empty]', root)!;
  const flash = $('[data-ck-flash]', root)!;
  const bars = $$<HTMLElement>('[data-ck-bar]', root);
  const form = $<HTMLFormElement>('[data-ck-form]', root)!;
  const nameEl = $<HTMLInputElement>('[data-ck-name]', root)!;
  const capEl = $<HTMLTextAreaElement>('[data-ck-caption]', root)!;
  const count = $('[data-ck-count]', root)!;
  const status = $('[data-ck-status]', root)!;
  const send = $<HTMLButtonElement>('[data-ck-send]', root)!;
  const fileEl = $<HTMLInputElement>('[data-ck-file]', root)!;

  const guest = guestName();
  if (guest) nameEl.value = guest;
  capEl.addEventListener('input', () => { count.textContent = String(capEl.value.length); });

  let stream: MediaStream | null = null;
  let facing: 'user' | 'environment' = 'user';
  let image = ''; // dataURL JPEG đã nén

  const setBar = (state: 'idle' | 'live' | 'none') => bars.forEach((b) => { b.hidden = b.dataset.ckBar !== state; });
  const say = (msg: string, state = '') => { status.textContent = msg; root.dataset.state = state; };
  const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; video.hidden = true; };
  const reset = () => {
    stop(); image = ''; shot.hidden = true; shot.removeAttribute('src'); empty.hidden = false;
    form.hidden = true; setBar('idle');
  };

  // ---------- camera ----------
  async function openCamera() {
    say('');
    if (!navigator.mediaDevices?.getUserMedia) { fileEl.setAttribute('capture', 'user'); fileEl.click(); return; }
    try {
      stop();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1920 } }, audio: false });
      video.srcObject = stream;
      video.classList.toggle('is-front', facing === 'user');
      video.hidden = false; empty.hidden = true; shot.hidden = true; form.hidden = true;
      await video.play().catch(() => {});
      setBar('live');
    } catch {
      // bị từ chối quyền camera / không có camera -> dùng ô chọn ảnh (điện thoại sẽ mở camera của máy)
      say('Không mở được camera. Bạn có thể chọn ảnh có sẵn hoặc chụp bằng camera của máy.', 'error');
      fileEl.setAttribute('capture', 'user'); fileEl.click(); fileEl.removeAttribute('capture');
    }
  }

  function draw(src: CanvasImageSource, w: number, h: number) {
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const cw = Math.round(w * k), ch = Math.round(h * k);
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const g = c.getContext('2d')!;
    g.drawImage(src, 0, 0, cw, ch);
    // dấu nhỏ ở chân ảnh
    const fs = Math.max(16, Math.round(cw * 0.032));
    const grad = g.createLinearGradient(0, ch - fs * 3.2, 0, ch);
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,.45)');
    g.fillStyle = grad; g.fillRect(0, ch - fs * 3.2, cw, fs * 3.2);
    g.fillStyle = 'rgba(247,246,242,.95)';
    g.font = `500 ${fs}px 'Cormorant Garamond', Georgia, serif`;
    g.textBaseline = 'bottom';
    g.textAlign = 'left'; g.fillText('Đông ♥ Châu', fs * 0.8, ch - fs * 0.7);
    let q = 0.84, out = c.toDataURL('image/jpeg', q);
    while (out.length > 1_900_000 && q > 0.5) { q -= 0.08; out = c.toDataURL('image/jpeg', q); }
    return out;
  }
  function showShot(dataUrl: string) {
    image = dataUrl; shot.src = dataUrl; shot.hidden = false; empty.hidden = true; video.hidden = true;
    stop(); setBar('none'); form.hidden = false;
    flash.classList.remove('is-on'); void flash.offsetWidth; flash.classList.add('is-on');
    (nameEl.value ? capEl : nameEl).focus({ preventScroll: true });
  }
  function snap() {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    showShot(draw(video, w, h));
  }
  async function fromFile(f: File) {
    if (!f.type.startsWith('image/')) { say('Hãy chọn một tấm ảnh.', 'error'); return; }
    try {
      const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      showShot(draw(bmp, bmp.width, bmp.height));
    } catch {
      const url = URL.createObjectURL(f);
      const im = new Image();
      im.onload = () => { showShot(draw(im, im.naturalWidth, im.naturalHeight)); URL.revokeObjectURL(url); };
      im.onerror = () => say('Không đọc được ảnh này.', 'error');
      im.src = url;
    }
  }

  $('[data-ck-open]', root)!.addEventListener('click', openCamera);
  $('[data-ck-snap]', root)!.addEventListener('click', snap);
  $('[data-ck-cancel]', root)!.addEventListener('click', reset);
  $('[data-ck-flip]', root)!.addEventListener('click', () => { facing = facing === 'user' ? 'environment' : 'user'; openCamera(); });
  $('[data-ck-retake]', root)!.addEventListener('click', () => { reset(); say(''); });
  fileEl.addEventListener('change', () => { const f = fileEl.files?.[0]; if (f) fromFile(f); fileEl.value = ''; });
  // rời khỏi mục -> tắt camera
  new IntersectionObserver(([e]) => { if (!e.isIntersecting && stream) reset(); }).observe(root);
  document.addEventListener('visibilitychange', () => { if (document.hidden && stream) reset(); });

  // ---------- đăng ảnh ----------
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (send.disabled) return;
    const name = nameEl.value.replace(/\s+/g, ' ').trim();
    const caption = capEl.value.trim();
    if (!image) { say('Hãy chụp hoặc chọn một tấm ảnh.', 'error'); return; }
    if (!name) { say('Bạn điền tên nhé.', 'error'); nameEl.focus(); return; }
    send.disabled = true; root.classList.add('is-sending'); say('Đang đăng ảnh…', 'sending');
    const local: Checkin = { t: new Date().toISOString(), name, caption, src: image };
    try {
      if (endpoint) {
        const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ type: 'checkin', name, caption, image }), credentials: 'omit' });
        const j = await r.json();
        if (!j?.ok) { say(j?.error || 'Chưa đăng được ảnh. Vui lòng thử lại.', 'error'); return; }
        // hiện ngay bằng ảnh trên máy (Drive cần vài giây để có ảnh thu nhỏ)
        add([{ ...local, id: j.checkin?.id, t: j.checkin?.t || local.t }].map((c) => ({ ...c, src: image })), true);
      } else {
        add([local], true);
      }
      capEl.value = ''; count.textContent = '0';
      reset();
      say(endpoint ? 'Đã đăng ảnh check-in. Cảm ơn bạn!' : 'Đã thêm ảnh xem thử (chưa lưu).', 'sent');
      wall.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      say('Chưa xác nhận được việc đăng ảnh. Hãy kiểm tra Góc check-in trước khi đăng lại.', 'error');
    } finally {
      send.disabled = false; root.classList.remove('is-sending');
    }
  });
}

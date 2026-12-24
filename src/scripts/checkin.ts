/**
 * CHECK-IN ẢNH / VIDEO
 * - Ảnh: camera (getUserMedia) hoặc chọn ảnh -> nén (tối đa 1280px, JPEG) + đóng dấu "Đông ♥ Châu" ở góc trái.
 * - Video: quay tối đa 5 phút (MediaRecorder 720p, ưu tiên MP4) hoặc chọn video có sẵn (nặng/dài quá -> nén lại 720p, tối đa 5 phút);
 *   kèm 1 ảnh bìa (khung hình đầu, có dấu) để Góc check-in hiện ngay.
 *   File video tải THẲNG lên Google Drive theo từng phần 8MB (resumable upload; Apps Script chỉ mở phiên tải: type 'upload-start'),
 *   nên không bị giới hạn dung lượng của Apps Script; có % tiến độ, rớt mạng thì thử lại phần đang gửi.
 * -> gửi { type: 'checkin', name, caption, image, videoId? } tới web app Apps Script (cùng PUBLIC_WISHES_ENDPOINT).
 *   Video được phát trực tiếp từ Drive; trình duyệt không phát được -> dùng trình phát của Google Drive.
 * Bấm ảnh ở Góc check-in -> xem lớn ngay trên trang (lightbox), không chuyển sang trang khác.
 * Góc check-in: GET ?type=checkins, hỏi lại định kỳ để thấy ảnh khách khác vừa đăng; phát sự kiện 'dc:checkins' cho thông báo nổi.
 */
import { $, $$, guestName, S } from './shared';

export type Checkin = { t: string; name: string; caption: string; id?: string; src: string; video?: string; vsrc?: string };

const MAX_SIDE = 1280;
const REC_MAX = 300;                       // quay tối đa 5 phút
const CLIP_MAX = 300;                      // video chọn từ máy: dài hơn -> lấy 5 phút đầu
const UPLOAD_MAX = 150 * 1024 * 1024;      // video chọn từ máy nặng hơn -> nén 720p trước khi gửi
const BASE64_MAX = 12 * 1024 * 1024;       // dự phòng: gửi kèm qua Apps Script (base64) nếu không mở được phiên tải lên Drive
const CHUNK = 32 * 256 * 1024;             // 8MB / phần (bội số 256KB theo yêu cầu của Drive)
const mb = (n: number) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);
const driveVideo = (id: string) => `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
const drivePlayer = (id: string) => `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;
const recMime = () => {
  if (typeof MediaRecorder === 'undefined') return '';
  return ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    .find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
};
const toDataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(b); });
const isVideo = (c: Checkin) => !!(c.video || c.vsrc);
const mmss = (s: number) => { s = Math.floor(s); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
/** giữ màn hình sáng khi quay / nén / tải lên (máy hỗ trợ) */
let wake: { release: () => Promise<void> } | null = null;
const keepAwake = async (on: boolean) => {
  try {
    if (on && !wake) wake = await (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen') ?? null;
    if (!on && wake) { await wake.release(); wake = null; }
  } catch { wake = null; }
};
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
    if (isVideo(c)) {
      a.setAttribute('aria-label', `Xem video của ${c.name}`);
      const play = document.createElement('span'); play.className = 'cp-play';
      const tag = document.createElement('span'); tag.className = 'cp-vtag'; tag.textContent = 'Video';
      a.append(play, tag);
    }
    const cap = document.createElement('p'); cap.className = 'cp-cap'; cap.textContent = c.caption;
    const who = document.createElement('p'); who.className = 'cp-who'; who.textContent = '— ' + c.name;
    const tm = document.createElement('time'); tm.dateTime = c.t; tm.textContent = dateFmt.format(new Date(c.t)); who.append(tm);
    li.append(a); if (c.caption) li.append(cap); li.append(who);
    return li;
  };
  const sync = () => {
    const nv = items.filter(isVideo).length, np = items.length - nv;
    total.textContent = [np && `${np} ảnh`, nv && `${nv} video`].filter(Boolean).join(' · ');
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
      <video class="lb__vid" controls playsinline preload="metadata" hidden></video>
      <iframe class="lb__ifr" title="Video check-in" allow="autoplay; fullscreen" allowfullscreen hidden></iframe>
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
    d.addEventListener('close', () => { stopVid(); document.documentElement.style.overflow = ''; S.lenis?.start(); lastFocus?.focus({ preventScroll: true }); });
    // vuốt trái/phải trên điện thoại
    let x0 = 0;
    d.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    d.addEventListener('touchend', (e) => { if ((e.target as Element).closest?.('.lb__vid, .lb__ifr')) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }, { passive: true });
  }
  let vidTimer = 0;
  function stopVid() {
    if (!lb) return;
    clearTimeout(vidTimer);
    const v = $<HTMLVideoElement>('.lb__vid', lb)!, f = $<HTMLIFrameElement>('.lb__ifr', lb)!;
    v.pause(); v.removeAttribute('src'); v.removeAttribute('poster'); v.load(); v.hidden = true; v.onerror = v.onloadeddata = null;
    f.removeAttribute('src'); f.hidden = true;
  }
  function paintLb() {
    if (!lb) return;
    const c = items[cur]; if (!c) return;
    const img = $<HTMLImageElement>('.lb__img', lb)!;
    stopVid();
    if (isVideo(c)) {
      // video: phát thẳng file trên Drive; lỗi / quá 10 giây chưa có hình -> trình phát Google Drive
      img.hidden = true;
      const v = $<HTMLVideoElement>('.lb__vid', lb)!, f = $<HTMLIFrameElement>('.lb__ifr', lb)!;
      const fallback = () => { if (items[cur] !== c || !c.video) return; clearTimeout(vidTimer); v.pause(); v.hidden = true; f.src = drivePlayer(c.video); f.hidden = false; };
      v.poster = c.src; v.hidden = false;
      v.onerror = fallback;
      v.onloadeddata = () => clearTimeout(vidTimer);
      v.src = c.vsrc || driveVideo(c.video!);
      if (!c.vsrc) vidTimer = window.setTimeout(() => { if (v.readyState < 2) fallback(); }, 10000);
      v.play().catch(() => {});
    } else {
      img.hidden = false;
      img.src = c.src; // ảnh nhỏ hiện ngay, ảnh lớn thay khi tải xong
      const hi = big(c);
      if (hi !== c.src) { const pre = new Image(); pre.onload = () => { if (items[cur] === c) img.src = hi; }; pre.src = hi; }
    }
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
  // ================= KHUNG CHỤP / QUAY =================
  const cam: HTMLElement = root;
  const video = $<HTMLVideoElement>('[data-ck-video]', cam)!;
  const shot = $<HTMLImageElement>('[data-ck-shot]', cam)!;
  const clip = $<HTMLVideoElement>('[data-ck-clip]', cam)!;
  const empty = $('[data-ck-empty]', cam)!;
  const flash = $('[data-ck-flash]', cam)!;
  const recTime = $('[data-ck-rec-time]', cam)!;
  const recBar = $('[data-ck-rec-bar]', cam)!;
  const busy = $('[data-ck-busy]', cam)!;
  const busyText = $('[data-ck-busy-text]', cam)!;
  const bars = $$<HTMLElement>('[data-ck-bar]', cam);
  const modes = $$<HTMLButtonElement>('[data-ck-mode]', cam);
  const snapBtn = $<HTMLButtonElement>('[data-ck-snap]', cam)!;
  const form = $<HTMLFormElement>('[data-ck-form]', cam)!;
  const nameEl = $<HTMLInputElement>('[data-ck-name]', cam)!;
  const capEl = $<HTMLTextAreaElement>('[data-ck-caption]', cam)!;
  const count = $('[data-ck-count]', cam)!;
  const status = $('[data-ck-status]', cam)!;
  const send = $<HTMLButtonElement>('[data-ck-send]', cam)!;
  const fileEl = $<HTMLInputElement>('[data-ck-file]', cam)!;

  const guest = guestName();
  if (guest) nameEl.value = guest;
  capEl.addEventListener('input', () => { count.textContent = String(capEl.value.length); });

  let mode: 'photo' | 'video' = 'photo';
  let stream: MediaStream | null = null;
  let facing: 'user' | 'environment' = 'user';
  let image = '';                 // ảnh (hoặc ảnh bìa video): dataURL JPEG đã nén
  let clipBlob: Blob | null = null; // video đã quay / đã chọn
  let clipUrl = '';
  let rec: MediaRecorder | null = null, recT0 = 0, recRaf = 0, recCancelled = false;

  const setBar = (state: 'idle' | 'live' | 'none') => {
    bars.forEach((b) => { b.hidden = b.dataset.ckBar !== state; });
    cam.dataset.view = state === 'none' ? 'review' : state; // CSS: lưới / đồng hồ / chọn cam theo trạng thái
  };
  const facingBtns = $$<HTMLButtonElement>('[data-ck-facing]', cam);
  const paintFacing = () => facingBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.ckFacing === facing)));
  facingBtns.forEach((b) => b.addEventListener('click', () => {
    const f = b.dataset.ckFacing as 'user' | 'environment';
    if (f === facing || rec) return;
    facing = f; paintFacing();
    if (stream) void openCamera(); // đang mở camera -> đổi ngay
  }));
  const say = (msg: string, state = '') => { status.textContent = msg; cam.dataset.state = state; };
  const setBusy = (msg = '') => { busy.hidden = !msg; busyText.textContent = msg; modes.forEach((m) => { m.disabled = !!msg; }); };
  const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; video.hidden = true; };
  const dropClip = () => { clip.pause(); clip.removeAttribute('src'); clip.load(); clip.hidden = true; clipBlob = null; /* giữ clipUrl: Góc check-in có thể đang dùng */ };
  const stopRec = (cancel: boolean) => { if (rec && rec.state !== 'inactive') { recCancelled = cancel; rec.stop(); } };
  const reset = () => {
    stopRec(true); stop(); image = ''; dropClip(); setBusy('');
    shot.hidden = true; shot.removeAttribute('src'); empty.hidden = false;
    form.hidden = true; setBar('idle');
  };
  function setMode(m: 'photo' | 'video') {
    if (m === mode) return;
    const live = !!stream;
    reset(); say('');
    mode = m; cam.dataset.mode = m;
    modes.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.ckMode === m)));
    fileEl.accept = m === 'video' ? 'video/*' : 'image/*';
    snapBtn.setAttribute('aria-label', m === 'video' ? 'Bắt đầu quay' : 'Chụp ảnh');
    if (live) void openCamera();
  }
  modes.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.ckMode as 'photo' | 'video')));

  // ---------- camera ----------
  function pickFile() { fileEl.setAttribute('capture', facing); fileEl.click(); fileEl.removeAttribute('capture'); }
  async function openCamera() {
    say('');
    if (!navigator.mediaDevices?.getUserMedia || (mode === 'video' && !recMime())) { pickFile(); return; }
    try {
      stop();
      const v = mode === 'video'
        ? { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 1280 }, frameRate: { ideal: 30, max: 30 } }
        : { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1920 } };
      stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: mode === 'video' })
        .catch((err) => (mode === 'video' ? navigator.mediaDevices.getUserMedia({ video: v, audio: false }) : Promise.reject(err))); // không cho micro -> quay không tiếng
      video.srcObject = stream;
      video.classList.toggle('is-front', facing === 'user');
      video.hidden = false; empty.hidden = true; shot.hidden = true; dropClip(); form.hidden = true;
      await video.play().catch(() => {});
      setBar('live');
      // máy chỉ có 1 camera (laptop) -> ẩn nút chọn cam trước / sau
      navigator.mediaDevices.enumerateDevices?.().then((ds) => {
        cam.classList.toggle('one-cam', ds.filter((d) => d.kind === 'videoinput').length < 2);
      }).catch(() => {});
    } catch {
      // bị từ chối quyền camera / không có camera -> dùng ô chọn file (điện thoại sẽ mở camera của máy)
      say(`Không mở được camera. Bạn có thể chọn ${mode === 'video' ? 'video' : 'ảnh'} có sẵn hoặc dùng camera của máy.`, 'error');
      pickFile();
    }
  }

  function draw(src: CanvasImageSource, w: number, h: number, maxSide = MAX_SIDE) {
    const k = Math.min(1, maxSide / Math.max(w, h));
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
  /** ảnh bìa khi không lấy được khung hình (máy không giải mã được video, vd. HEVC) */
  function plainPoster() {
    const c = document.createElement('canvas'); c.width = 720; c.height = 900;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(360, 330, 40, 360, 420, 620); grad.addColorStop(0, '#5a1520'); grad.addColorStop(1, '#1d0a0d');
    g.fillStyle = grad; g.fillRect(0, 0, 720, 900);
    g.fillStyle = 'rgba(234,217,185,.95)'; g.textAlign = 'center';
    g.font = `500 64px 'Cormorant Garamond', Georgia, serif`; g.fillText('Đông ♥ Châu', 360, 470);
    g.font = `500 22px 'Be Vietnam Pro', sans-serif`; g.fillText('V I D E O   C H E C K - I N', 360, 530);
    return c.toDataURL('image/jpeg', 0.85);
  }
  function showShot(dataUrl: string) {
    image = dataUrl; shot.src = dataUrl; shot.hidden = false; empty.hidden = true; video.hidden = true;
    stop(); setBar('none'); form.hidden = false;
    flash.classList.remove('is-on'); void flash.offsetWidth; flash.classList.add('is-on');
    (nameEl.value ? capEl : nameEl).focus({ preventScroll: true });
  }
  function showClip(blob: Blob, poster: string) {
    clipBlob = blob; image = poster;
    clipUrl = URL.createObjectURL(blob);
    clip.src = clipUrl; clip.poster = poster; clip.hidden = false;
    empty.hidden = true; shot.hidden = true; video.hidden = true;
    stop(); setBusy(''); setBar('none'); form.hidden = false;
    clip.muted = false; clip.play().catch(() => { clip.muted = true; clip.play().catch(() => {}); });
    (nameEl.value ? capEl : nameEl).focus({ preventScroll: true });
  }
  function snap() {
    if (mode === 'video') { if (rec) stopRec(false); else startRec(); return; }
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    showShot(draw(video, w, h));
  }

  // ---------- quay video ----------
  function startRec() {
    if (!stream) return;
    const mime = recMime();
    const w = video.videoWidth, h = video.videoHeight;
    const poster = w && h ? draw(video, w, h, 900) : '';
    const chunks: Blob[] = [];
    try {
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_600_000, audioBitsPerSecond: 96_000 }); // 5 phút ≈ 60MB
    } catch { rec = new MediaRecorder(stream); }
    recCancelled = false;
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      cancelAnimationFrame(recRaf); void keepAwake(false); cam.classList.remove('is-rec'); recTime.textContent = '00:00'; recBar.hidden = true;
      snapBtn.setAttribute('aria-label', 'Bắt đầu quay');
      modes.forEach((m) => { m.disabled = false; });
      const type = (rec?.mimeType || mime || 'video/webm').split(';')[0];
      rec = null;
      if (recCancelled || !chunks.length) return;
      const blob = new Blob(chunks, { type });
      showClip(blob, poster || plainPoster());
    };
    rec.start(1000);
    void keepAwake(true);
    recT0 = performance.now();
    cam.classList.add('is-rec'); recBar.hidden = false; say('');
    modes.forEach((m) => { m.disabled = true; });
    snapBtn.setAttribute('aria-label', 'Dừng quay');
    const tick = () => {
      const s = (performance.now() - recT0) / 1000;
      recTime.textContent = mmss(s); recBar.style.transform = `scaleX(${Math.min(1, s / REC_MAX)})`;
      if (s >= REC_MAX) { stopRec(false); return; }
      recRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  // ---------- video chọn từ máy ----------
  function loadVideo(url: string, muted: boolean) {
    return new Promise<HTMLVideoElement>((ok, no) => {
      const v = document.createElement('video');
      v.playsInline = true; v.muted = muted; v.preload = 'auto'; v.src = url;
      v.onloadeddata = () => ok(v); v.onerror = () => no(new Error('decode'));
      setTimeout(() => no(new Error('timeout')), 15000);
    });
  }
  async function frameOf(v: HTMLVideoElement, t: number) {
    await new Promise<void>((ok) => { v.onseeked = () => ok(); v.currentTime = t; setTimeout(ok, 3000); });
    return v.videoWidth ? draw(v, v.videoWidth, v.videoHeight, 900) : '';
  }
  /** nén lại 720p (phát + ghi qua canvas, mất đúng bằng thời lượng video), tối đa CLIP_MAX giây */
  async function compress(url: string, dur: number): Promise<Blob | null> {
    const mime = recMime();
    if (!mime || !('captureStream' in HTMLCanvasElement.prototype)) return null;
    const v = await loadVideo(url, false);
    const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * k / 2) * 2; c.height = Math.round(v.videoHeight * k / 2) * 2;
    const g = c.getContext('2d')!;
    const out = c.captureStream(30);
    try { // tiếng: video -> WebAudio -> luồng ghi (không phát ra loa)
      const ac = new AudioContext(); await ac.resume();
      const dst = ac.createMediaStreamDestination(); ac.createMediaElementSource(v).connect(dst);
      dst.stream.getAudioTracks().forEach((t) => out.addTrack(t));
    } catch { /* không lấy được tiếng -> video không tiếng */ }
    const r = new MediaRecorder(out, { mimeType: mime, videoBitsPerSecond: 1_600_000, audioBitsPerSecond: 96_000 });
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const end = Math.min(dur, CLIP_MAX);
    const done = new Promise<void>((ok) => { r.onstop = () => ok(); });
    let raf = 0;
    const paint = () => {
      g.drawImage(v, 0, 0, c.width, c.height);
      busyText.textContent = `Đang nén video… ${Math.min(99, Math.round((v.currentTime / end) * 100))}% · giữ màn hình mở nhé`;
      if (v.currentTime >= end || v.ended) { cancelAnimationFrame(raf); v.pause(); if (r.state !== 'inactive') r.stop(); return; }
      raf = requestAnimationFrame(paint);
    };
    v.currentTime = 0;
    try { await v.play(); } catch { v.muted = true; await v.play(); }
    r.start(1000); paint();
    v.onended = () => { if (r.state !== 'inactive') r.stop(); };
    await done;
    const type = (r.mimeType || mime).split(';')[0];
    return new Blob(chunks, { type });
  }
  async function fromVideo(f: File) {
    say(''); setBar('none'); empty.hidden = true; setBusy('Đang mở video…');
    const url = URL.createObjectURL(f);
    try {
      let v: HTMLVideoElement | null = null;
      try { v = await loadVideo(url, true); } catch { v = null; }
      const dur = v && isFinite(v.duration) ? v.duration : 0;
      const poster = (v && await frameOf(v, Math.min(0.5, dur / 2)).catch(() => '')) || plainPoster();
      let blob: Blob = f;
      if (f.size > UPLOAD_MAX || dur > CLIP_MAX + 1) {
        if (!v) throw new Error('Máy không đọc được video này để nén. Bạn quay trực tiếp trên trang nhé.');
        setBusy(dur > CLIP_MAX + 1 ? 'Video dài hơn 5 phút — lấy 5 phút đầu…' : 'Đang nén video…');
        void keepAwake(true);
        const small = await compress(url, dur).finally(() => keepAwake(false));
        if (!small || !small.size) throw new Error('Video nặng quá. Bạn quay trực tiếp trên trang (tối đa 5 phút) nhé.');
        blob = small;
      }
      showClip(blob, poster);
    } catch (err) {
      setBusy(''); reset();
      say(err instanceof Error && err.message.length > 12 ? err.message : 'Không đọc được video này.', 'error');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function fromFile(f: File) {
    if (f.type.startsWith('video/')) { if (mode !== 'video') setMode('video'); void fromVideo(f); return; }
    if (!f.type.startsWith('image/')) { say('Hãy chọn một tấm ảnh hoặc video.', 'error'); return; }
    if (mode !== 'photo') setMode('photo');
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

  $('[data-ck-open]', cam)!.addEventListener('click', openCamera);
  snapBtn.addEventListener('click', snap);
  $('[data-ck-cancel]', cam)!.addEventListener('click', reset);
  $('[data-ck-flip]', cam)!.addEventListener('click', () => { if (rec) return; facing = facing === 'user' ? 'environment' : 'user'; paintFacing(); openCamera(); });
  $('[data-ck-retake]', cam)!.addEventListener('click', () => { const again = mode === 'video'; reset(); say(''); if (again && recMime()) void openCamera(); });
  fileEl.addEventListener('change', () => { const f = fileEl.files?.[0]; if (f) void fromFile(f); fileEl.value = ''; });
  // rời khỏi khung / ẩn trang -> tắt camera
  new IntersectionObserver(([e]) => { if (!e.isIntersecting && stream && !rec) reset(); }).observe(cam);
  document.addEventListener('visibilitychange', () => { if (document.hidden && stream) reset(); });

  // ---------- gửi lên (XHR để có % tải lên) ----------
  function post(body: string, onProgress: (p: number) => void) {
    return new Promise<{ ok?: boolean; error?: string; checkin?: { id?: string; video?: string; t?: string } }>((ok, no) => {
      const x = new XMLHttpRequest();
      x.open('POST', endpoint); x.setRequestHeader('Content-Type', 'text/plain;charset=utf-8');
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => { try { ok(JSON.parse(x.responseText)); } catch { no(new Error('bad')); } };
      x.onerror = x.ontimeout = () => no(new Error('net'));
      x.timeout = 180000;
      x.send(body);
    });
  }
  /** gửi 1 phần của file tới phiên tải lên Drive */
  function putChunk(url: string, part: Blob, from: number, total: number, onProgress: (loaded: number) => void) {
    return new Promise<{ status: number; range: string | null; body: string }>((ok, no) => {
      const x = new XMLHttpRequest();
      x.open('PUT', url);
      x.setRequestHeader('Content-Range', `bytes ${from}-${from + part.size - 1}/${total}`);
      x.upload.onprogress = (e) => onProgress(e.loaded);
      x.onload = () => { let range: string | null = null; try { range = x.getResponseHeader('Range'); } catch { /* không đọc được */ } ok({ status: x.status, range, body: x.responseText }); };
      x.onerror = x.ontimeout = () => no(new Error('net'));
      x.timeout = 120000;
      x.send(part);
    });
  }
  /** mở phiên tải lên Drive (Apps Script) rồi gửi file theo từng phần; trả về ID file video */
  async function uploadVideo(blob: Blob, name: string, onProgress: (sent: number) => void): Promise<string> {
    const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, credentials: 'omit',
      body: JSON.stringify({ type: 'upload-start', name, mime: blob.type || 'video/mp4', size: blob.size, origin: location.origin }) });
    const j = await r.json().catch(() => null);
    if (!j?.ok || !j.upload) throw Object.assign(new Error(j?.error || 'start'), { start: true });
    let off = 0, tries = 0;
    while (off < blob.size) {
      const end = Math.min(off + CHUNK, blob.size);
      try {
        const res = await putChunk(j.upload, blob.slice(off, end), off, blob.size, (n) => onProgress(off + n));
        if (res.status === 308) { // phần này đã nhận; Range (nếu đọc được) cho biết chính xác đã nhận tới đâu
          const m = res.range && /bytes=0-(\d+)/.exec(res.range);
          off = m ? Number(m[1]) + 1 : end; tries = 0; continue;
        }
        if (res.status === 200 || res.status === 201) { const f = JSON.parse(res.body); if (f?.id) { onProgress(blob.size); return f.id as string; } }
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw Object.assign(new Error('rejected'), { fatal: true });
        throw new Error('retry');
      } catch (err) {
        if ((err as { fatal?: boolean }).fatal || ++tries > 4) throw Object.assign(err as Error, { sent: off });
        await new Promise((ok) => setTimeout(ok, 1500 * tries)); // rớt mạng -> chờ rồi gửi lại phần này
      }
    }
    throw new Error('incomplete');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (send.disabled) return;
    const name = nameEl.value.replace(/\s+/g, ' ').trim();
    const caption = capEl.value.trim();
    const isVid = mode === 'video' && !!clipBlob;
    if (!image) { say(mode === 'video' ? 'Hãy quay hoặc chọn một video.' : 'Hãy chụp hoặc chọn một tấm ảnh.', 'error'); return; }
    if (!name) { say('Bạn điền tên nhé.', 'error'); nameEl.focus(); return; }
    const what = isVid ? 'video' : 'ảnh';
    send.disabled = true; cam.classList.add('is-sending'); say(`Đang đăng ${what}…`, 'sending');
    const local: Checkin = { t: new Date().toISOString(), name, caption, src: image, ...(isVid ? { vsrc: clipUrl, video: '' } : {}) };
    try {
      if (endpoint) {
        const payload: Record<string, string> = { type: 'checkin', name, caption, image };
        if (isVid) {
          const blob = clipBlob!;
          void keepAwake(true);
          try {
            payload.videoId = await uploadVideo(blob, name, (n) =>
              say(`Đang tải video lên… ${Math.min(100, Math.round((n / blob.size) * 100))}% (${mb(n)}/${mb(blob.size)}MB) · giữ màn hình mở nhé`, 'sending'));
          } catch (err) {
            // chưa mở được phiên tải lên Drive (máy chủ cũ / trình duyệt chặn) -> video nhỏ thì gửi kèm qua Apps Script
            const first = (err as { start?: boolean; sent?: number }).start || !(err as { sent?: number }).sent;
            if (!(first && blob.size <= BASE64_MAX)) throw err;
            payload.video = await toDataUrl(blob);
          } finally { void keepAwake(false); }
          say('Đang lưu video…', 'sending');
        }
        const j = await post(JSON.stringify(payload), (p) => { if (payload.video) say(`Đang tải video lên… ${Math.round(p * 100)}%`, 'sending'); });
        if (!j?.ok) { say(j?.error || `Chưa đăng được ${what}. Vui lòng thử lại.`, 'error'); return; }
        // hiện ngay bằng ảnh / video trên máy (Drive cần vài giây để có ảnh thu nhỏ)
        add([{ ...local, id: j.checkin?.id, t: j.checkin?.t || local.t, ...(isVid ? { video: j.checkin?.video || '' } : {}) }], true);
      } else {
        add([local], true);
      }
      capEl.value = ''; count.textContent = '0';
      clipUrl = ''; reset();
      say(endpoint ? `Đã đăng ${what} check-in. Cảm ơn bạn!` : `Đã thêm ${what} xem thử (chưa lưu).`, 'sent');
      wall.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      const sent = (err as { sent?: number }).sent;
      say(isVid && sent !== undefined
        ? 'Mạng yếu nên chưa tải xong video. Bạn kiểm tra kết nối (Wi-Fi) rồi bấm Đăng video lại nhé.'
        : isVid && (err as { start?: boolean }).start
          ? 'Chưa mở được phiên tải video. Bạn thử lại sau ít phút nhé.'
          : `Chưa xác nhận được việc đăng ${what}. Hãy kiểm tra Góc check-in trước khi đăng lại.`, 'error');
    } finally {
      send.disabled = false; cam.classList.remove('is-sending');
    }
  });
}

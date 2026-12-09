/* ============================================================
   tts.js — 基于 Web Speech 的逐句朗读器
   处理了 iOS 上常见的几个坑：
   · 声音列表异步加载
   · 长句 / 长文本限制
   · 后台、锁屏后朗读被系统掐断
   · 偶发「onend 不触发」导致的卡死（看门狗）
   ============================================================ */

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* 0.1 秒静音的 wav，只用来"解锁"播放权限 */
const SILENT_WAV = (() => {
  const rate = 8000;
  const n = Math.floor(rate * 0.1);
  const bytes = 44 + n;
  const buf = new ArrayBuffer(bytes);
  const v = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, bytes - 8, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  let bin = '';
  const u8 = new Uint8Array(buf);
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return 'data:audio/wav;base64,' + btoa(bin);
})();

export function isZhVoice(v) {
  const l = (v.lang || '').toLowerCase().replace('_', '-');
  return l.startsWith('zh') || l.startsWith('cmn');
}

/* 男声 / 女声名字表。系统给的名字各平台不一样，靠名字猜性别，
   猜不出来的归到「其他」，让用户自己试听挑。 */
const MALE_NAMES = /(?:^|[^a-z])(?:male|man|yunxi|yunjian|yunyang|yunze|yunfeng|yunye|limu|linfeng|kangkang|zhiwei|yifan|dapeng|xiaofeng|along|alex|daniel|fred|tom|aaron|arthur|gordon|rishi|liam|david|mark|james|guy|eric|ryan|justin|matthew|joey|brian|russell|oliver|thomas|george)(?:$|[^a-z])|云希|云健|云扬|云泽|云枫|云野|李木|林峰|康康|志伟|一凡|大鹏|晓峰|阿龙|男声|男/iu;
const FEMALE_NAMES = /(?:^|[^a-z])(?:female|woman|ting-?ting|mei-?jia|sin-?ji|xiaoxiao|xiaoyi|xiaomo|huihui|yaoyao|lili|yushu|samantha|karen|moira|tessa|fiona|victoria|zira|susan|zoe|nora|lisa|allison|ava|emma|jenny|aria|michelle|sara|anna|kate|serena|amy|joanna|salli|kimberly|ivy|nicole)(?:$|[^a-z])|婷婷|美佳|善怡|晓晓|晓伊|晓墨|慧慧|瑶瑶|丽丽|语舒|女声|女/iu;

/** 'male' | 'female' | 'unknown' */
export function voiceGender(v) {
  if (!v) return 'unknown';
  const s = `${v.name || ''} ${v.voiceURI || ''}`;
  if (MALE_NAMES.test(s)) return 'male';
  if (FEMALE_NAMES.test(s)) return 'female';
  return 'unknown';
}

function scoreVoice(v) {
  let s = 0;
  const n = (v.name || '').toLowerCase();
  const l = (v.lang || '').toLowerCase().replace('_', '-');
  if (l.startsWith('zh')) s += 40;
  if (l.startsWith('cmn')) s += 40;
  if (/^(zh|cmn)-cn/.test(l)) s += 12;
  if (/ting-?ting|婷婷|yu-?shu|语舒|mei-?jia|美佳|sin-?ji|善怡|lili|丽丽|xiaoxiao|晓晓|yunxi|云希|huihui|慧慧|yaoyao|瑶瑶/.test(n)) s += 22;
  if (/enhanced|premium|优化|增强|natural|neural/.test(n)) s += 8;
  if (v.localService) s += 5;
  if (v.default) s += 2;
  return s;
}

export class Speaker {
  constructor() {
    this.sentences = [];
    this.index = 0;
    this.state = 'idle'; // idle | playing | paused | ended
    this.rate = 1;
    this.pitch = 1;
    this.voice = null;
    this.onstate = null;
    this.onsentence = null;
    this.onerror = null;
    this.onended = null;

    this._token = 0;
    this._watchdog = 0;
    this._utter = null;
    this._voicesReady = false;

    /* 在线真人音色（神经 TTS）。走自家 Netlify 函数取 mp3，
       用 <audio> 播放：音质好，而且可能绕开 Web Speech 的后台限制。 */
    this.engine = 'system'; // system | neural
    this.neuralVoice = 'zh-CN-YunxiNeural';
    this.neuralEndpoint = '/.netlify/functions/tts';
    this.neuralFailures = 0;
    this._neuralRetries = 0;
    this._pendingResume = false;
    this._retryTimer = null;
    this._lastError = '';
    this._audio = null;
    this._audioUrls = new Map(); // 句子下标 -> objectURL
    this._fetching = new Set();

    this.supported = typeof speechSynthesis !== 'undefined' &&
      typeof SpeechSynthesisUtterance !== 'undefined';
    this.voices = [];
    if (this.supported) {
      this._loadVoices();
      try { speechSynthesis.addEventListener('voiceschanged', () => this._loadVoices()); } catch (_) { /* 老浏览器 */ }
      // 有些系统要等用户第一次触摸才有声音列表
      const once = () => { this._loadVoices(); window.removeEventListener('pointerdown', once); };
      window.addEventListener('pointerdown', once, { once: true, passive: true });
    }
  }

  _loadVoices() {
    if (!this.supported) return;
    const list = speechSynthesis.getVoices() || [];
    if (!list.length) return;
    this.voices = [...list].sort((a, b) => scoreVoice(b) - scoreVoice(a));
    this._voicesReady = true;
    if (!this.voice || !this.voices.includes(this.voice)) {
      const saved = this._savedVoiceURI && this.voices.find((v) => v.voiceURI === this._savedVoiceURI);
      this.voice = saved || this.pickDefaultVoice() || null;
    }
  }

  /** 默认音色：优先中文男声，其次中文声音，最后任意 */
  pickDefaultVoice() {
    const zh = this.voices.filter(isZhVoice);
    return zh.find((v) => voiceGender(v) === 'male') || zh[0] || this.voices[0] || null;
  }

  /** 有没有可用的中文男声（用于界面提示） */
  get hasMaleVoice() {
    return this.voices.some((v) => isZhVoice(v) && voiceGender(v) === 'male');
  }

  /** 记忆上次选择的声音 */
  restoreVoice(uri) {
    this._savedVoiceURI = uri;
    if (!uri || !this.voices.length) return;
    const v = this.voices.find((x) => x.voiceURI === uri);
    if (v) this.voice = v;
  }

  get voiceURI() { return this.voice ? this.voice.voiceURI : ''; }
  get voiceName() { return this.voice ? this.voice.name : '默认声音'; }

  setSentences(list) {
    this.stop();
    this.sentences = Array.isArray(list) ? list : [];
    this.index = 0;
    if (!this.sentences.length) this.state = 'idle';
  }

  setRate(rate) {
    const r = clamp(Number(rate) || 1, 0.5, 2.2);
    if (Math.abs(r - this.rate) < 0.001) return;
    this.rate = r;
    if (this.state === 'playing') this.play(this.index);
  }

  setPitch(p) {
    const v = clamp(Number(p) || 1, 0.4, 1.6);
    if (Math.abs(v - this.pitch) < 0.001) return;
    this.pitch = v;
    if (this.state === 'playing') this.play(this.index);
  }

  setVoice(v) {    if (!v || v === this.voice) return;
    this.voice = v;
    this._savedVoiceURI = v.voiceURI;
    if (this.state === 'playing') this.play(this.index);
  }

  /* ---------- 在线真人音色 ---------- */

  setEngine(engine) {
    const e = engine === 'neural' ? 'neural' : 'system';
    if (e === this.engine) return;
    const wasPlaying = this.state === 'playing';
    this.stop();
    this._clearAudioCache();
    this.engine = e;
    if (wasPlaying) this.play(this.index);
  }

  setNeuralVoice(name) {
    if (!name || name === this.neuralVoice) return;
    this.neuralVoice = name;
    this._clearAudioCache();
    if (this.state === 'playing') this.play(this.index);
  }

  /** 拼一句的 mp3 地址 */
  neuralUrl(text) {
    const q = new URLSearchParams({
      text: String(text || '').slice(0, 900),
      voice: this.neuralVoice,
    });
    return `${this.neuralEndpoint}?${q.toString()}`;
  }

  /** 探一下函数在不在（本地 serve.py 没有函数，会失败） */
  async probeNeural() {
    try {
      const res = await fetch(this.neuralUrl('你好'), { method: 'GET', cache: 'force-cache' });
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  /**
   * 在第一次用户触摸时调用：把播放通道"预热"一次。
   * iOS / Chrome 只允许在用户手势里启动媒体，之后才会放行程序化播放。
   */
  async warmup() {
    if (this._warmed) return;
    this._warmed = true;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        if (ctx.state === 'suspended') await ctx.resume();
        if (ctx.close) ctx.close();
      }
    } catch (_) { /* ignore */ }
    try {
      const a = this._audio || (this._audio = new Audio());
      if (a.src) return;
      a.muted = true;
      a.src = SILENT_WAV;
      await a.play();
      a.pause();
      a.removeAttribute('src');
      a.load();
      a.muted = false;
    } catch (_) { /* ignore */ }
  }

  /** 面板里的试听：不打断正在读的进度 */
  async previewNeural(text, voiceName) {
    const voice = voiceName || this.neuralVoice;
    const q = new URLSearchParams({ text: String(text || '你好，这是我的声音。'), voice });
    try {
      const res = await fetch(`${this.neuralEndpoint}?${q.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = this._audio || (this._audio = new Audio());
      const back = a.src;
      a.onended = null;
      a.src = url;
      a.playbackRate = clamp(this.rate, 0.5, 2);
      await a.play();
      a.onended = () => {
        URL.revokeObjectURL(url);
        if (back && back.startsWith('blob:')) a.src = back;
      };
      return true;
    } catch (err) {
      this.onerror && this.onerror('试听失败：' + ((err && err.message) || '网络不通'));
      return false;
    }
  }

  _neuralUrlFor(i) {
    const s = this.sentences[i];
    if (!s) return '';
    return this.neuralUrl(s.text);
  }

  async _fetchNeural(i, attempt = 0) {
    if (this._audioUrls.has(i)) return this._audioUrls.get(i);
    if (this._fetching.has(i)) return null;
    this._fetching.add(i);
    try {
      const res = await fetch(this._neuralUrlFor(i));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (blob.size < 512) throw new Error('音频太短'); // 空响应也当失败
      const url = URL.createObjectURL(blob);
      this._audioUrls.set(i, url);
      // 只留最近 12 句，省内存
      if (this._audioUrls.size > 12) {
        const oldest = this._audioUrls.keys().next().value;
        if (oldest !== i) {
          URL.revokeObjectURL(this._audioUrls.get(oldest));
          this._audioUrls.delete(oldest);
        }
      }
      return url;
    } catch (err) {
      this._lastError = String((err && err.message) || err);
      // 服务端冷启动或网络抖动，隔一会儿再来一次，很多「连不上」其实第二次就通了
      if (attempt < 1) {
        await new Promise((r) => setTimeout(r, 400));
        this._fetching.delete(i);
        return this._fetchNeural(i, attempt + 1);
      }
      return null;
    } finally {
      this._fetching.delete(i);
    }
  }

  _prefetchNeural() {
    for (let k = 1; k <= 3; k++) {
      const i = this.index + k;
      if (i < this.sentences.length && !this._audioUrls.has(i)) this._fetchNeural(i);
    }
  }

  _clearAudioCache() {
    for (const url of this._audioUrls.values()) URL.revokeObjectURL(url);
    this._audioUrls.clear();
  }

  _speakNeural() {
    const token = this._token;
    const i = this.index;
    const s = this.sentences[i];
    if (!s) { this._finish(); return; }

    const start = (url) => {
      if (token !== this._token) return;
      if (!url) { this._neuralError(token, '这句没取到声音'); return; }
      this._neuralRetries = 0; // 这一句起来了，重试计数归零
      const a = this._audio || (this._audio = new Audio());
      a.onended = () => {
        if (token !== this._token) return;
        this._clearWatchdog();
        this._advance();
      };
      a.onerror = () => {
        if (token !== this._token) return;
        this._neuralError(token, '音频播放失败，跳过这句');
      };
      a.src = url;
      a.playbackRate = clamp(this.rate, 0.5, 2);
      this._armNeuralWatchdog(a, token);
      const p = a.play();
      if (p && p.catch) {
        p.catch(() => {
          if (token !== this._token) return;
          this._setState('paused');
          this.onerror && this.onerror('浏览器拦下了播放，点一下播放键继续');
        });
      }
      this._prefetchNeural();
    };

    const hit = this._audioUrls.get(i);
    if (hit) { start(hit); return; }

    this._fetchNeural(i).then((url) => {
      if (token !== this._token) return;
      if (!url) { this._neuralError(token, '真人音色暂时连不上，已经暂停'); return; }
      start(url);
    });
  }

  /** 在线音色出错：一直在后台重试，扛住了就自己接着说，绝不偷偷换成系统语音 */
  _neuralError(token, msg) {
    if (token !== this._token) return;
    this._clearWatchdog();

    // 切屏、锁屏时 iOS 会把页面挂起，此时网络和解码的失败都是假失败：
    // 既不推进句子，也不换引擎，等回到前台再接着说。
    if (document.hidden) {
      this._pendingResume = true;
      return;
    }

    // 微软那边的合成偶尔会连不上、也会因为冷启动太慢被平台掐断（504），
    // 这类失败等几秒重试通常就好了。所以这里不急着「暂停」，
    // 而是退避着重试几次——用户体验是「卡了一下」，而不是「停下来要我自己点」。
    const BACKOFF = this._retryBackoff || [600, 1200, 2400, 4800, 9000];
    this._neuralRetries = (this._neuralRetries || 0) + 1;
    if (this._neuralRetries <= BACKOFF.length) {
      const wait = BACKOFF[this._neuralRetries - 1];
      if (this._retryTimer) clearTimeout(this._retryTimer);
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        if (token !== this._token) return;
        if (this.state !== 'playing') return;
        if (!this._audio || this._audio.ended) return; // 已经自己接上了
        this._audioUrls.delete(this.index); // 可能缓存了半截的音频，丢掉重取
        this._speakNeural();
      }, wait);
      return;
    }

    this._neuralRetries = 0;
    this._cancel();
    this._setState('paused');
    const why = this._lastError ? `（${this._lastError}）` : '';
    this.onerror && this.onerror((msg || '网络一直没连上，已经暂停。点播放会接着试') + why + '，也可以在「设置 › 声音」里切成系统语音离线听');
  }

  /** 给「使用说明」用的现场快照：现在到底在用哪个引擎、哪个声音 */
  diagnostics() {
    return {
      engine: this.engine,
      voice: this.engine === 'neural' ? this.neuralVoice : (this.voiceName || '系统默认'),
      state: this.state,
      index: this.index,
      sentences: this.sentences.length,
      retries: this._neuralRetries || 0,
      cached: this._audioUrls ? this._audioUrls.size : 0,
    };
  }

  /** 从后台回来：iOS 可能把音频停住了，这里接着放 */
  resumeAfterVisibility() {
    if (this.engine !== 'neural' || this.state !== 'playing') return false;
    this._pendingResume = false;
    const a = this._audio;
    if (!a || !a.src) { this._speakNeural(); return true; }
    if (a.ended) { this._advance(); return true; }
    if (a.paused) {
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    }
    return true;
  }

  _armNeuralWatchdog(a, token) {
    this._clearWatchdog();
    const onMeta = () => {
      const dur = Number.isFinite(a.duration) ? a.duration : 0;
      const rest = dur ? Math.max(0, dur - a.currentTime) : String(this.sentences[this.index]?.text || '').length / 4.2;
      const ms = Math.min(120000, Math.max(6000, rest * 1000 * 1.6 + 6000));
      this._clearWatchdog();
      this._watchdog = setTimeout(() => {
        if (token !== this._token || this.state !== 'playing') return;
        // 在后台时定时器会被节流甚至暂停，不能拿它当「这句读完了」的证据
        if (document.hidden) { this._armNeuralWatchdog(a, token); return; }
        if (a.ended || (a.duration && Math.abs(a.duration - a.currentTime) < 0.3)) return;
        this._advance();
      }, ms);
    };
    if (a.readyState >= 1 && Number.isFinite(a.duration) && a.duration > 0) onMeta();
    else a.addEventListener('loadedmetadata', onMeta, { once: true });
  }

  /** 播完一句：推进或者结束 */
  _advance() {
    if (this.index + 1 >= this.sentences.length) { this._finish(); return; }
    this.index++;
    this.onsentence && this.onsentence(this.index);
    this._speak();
  }

  play(at) {
    if (!this.supported) {
      this.onerror && this.onerror('这个浏览器不支持语音朗读，建议用 Safari');
      return;
    }
    if (!this.sentences.length) return;
    const i = at == null ? this.index : clamp(Math.round(at), 0, this.sentences.length - 1);
    this._token++;
    this._clearWatchdog();
    this._cancel();
    if (!this._voicesReady) this._loadVoices();
    this.index = i;
    this._setState('playing');
    this.onsentence && this.onsentence(this.index);
    this._speak();
  }

  _speak() {
    const token = this._token;
    const s = this.sentences[this.index];
    if (!s) { this._finish(); return; }
    if (this.engine === 'neural') { this._speakNeural(); return; }

    const u = new SpeechSynthesisUtterance(s.text);
    u.lang = (this.voice && this.voice.lang) || 'zh-CN';
    // 个别浏览器（尤其 iOS 上声音列表刷新后）赋 voice 会抛错，不能因此中断整段播放
    try { if (this.voice) u.voice = this.voice; } catch (_) { /* 用默认声音 */ }
    u.rate = this.rate;
    u.pitch = this.pitch;
    u.volume = 1;

    u.onstart = () => {
      if (token !== this._token) return;
      this._armWatchdog(s);
    };
    u.onend = () => {
      if (token !== this._token) return;
      this._clearWatchdog();
      if (this.index + 1 >= this.sentences.length) { this._finish(); return; }
      this.index++;
      this.onsentence && this.onsentence(this.index);
      this._speak();
    };
    u.onerror = (ev) => {
      if (token !== this._token) return;
      this._clearWatchdog();
      const err = (ev && ev.error) || '';
      if (err === 'interrupted' || err === 'canceled') return;
      if (err === 'not-allowed') {
        this._setState('paused');
        this.onerror && this.onerror('系统拦下了自动播放，点一下播放键继续');
        return;
      }
      // 其它错误：跳过这句，别把整本书卡死
      if (this.index + 1 < this.sentences.length) {
        this.index++;
        this.onsentence && this.onsentence(this.index);
        this._speak();
      } else {
        this._finish();
      }
    };

    this._utter = u;
    try {
      speechSynthesis.speak(u);
    } catch (e) {
      this._setState('paused');
      this.onerror && this.onerror('朗读启动失败，再点一次试试');
    }
  }

  _armWatchdog(s) {
    this._clearWatchdog();
    const est = (String(s.text).length / 4.2) * 1000 / Math.max(0.5, this.rate);
    const ms = Math.min(120000, Math.max(7000, est + 9000));
    this._watchdog = setTimeout(() => {
      if (this.state !== 'playing') return;
      if (this.supported && (speechSynthesis.speaking || speechSynthesis.pending)) return;
      // 系统把朗读悄悄停了
      if (this.index + 1 < this.sentences.length) {
        this.index++;
        this.onsentence && this.onsentence(this.index);
        this._speak();
      } else {
        this._finish();
      }
    }, ms);
  }

  _clearWatchdog() {
    if (this._watchdog) { clearTimeout(this._watchdog); this._watchdog = 0; }
  }

  pause() {
    if (this.state !== 'playing') return;
    this._token++;
    this._clearWatchdog();
    this._cancel();
    this._setState('paused');
  }

  resume() {
    if (this.state === 'playing') return;
    if (!this.sentences.length) return;
    this.play(this.index);
  }

  toggle() {
    if (this.state === 'playing') this.pause();
    else if (this.state === 'ended') { this.index = 0; this.play(0); }
    else this.resume();
  }

  next() { this._step(1); }
  prev() { this._step(-1); }

  _step(delta) {
    if (!this.sentences.length) return;
    const t = clamp(this.index + delta, 0, this.sentences.length - 1);
    if (this.state === 'playing') this.play(t);
    else {
      this.index = t;
      if (this.state === 'ended') this._setState('paused');
      this.onsentence && this.onsentence(this.index);
    }
  }

  seek(i, autoplay) {
    if (!this.sentences.length) return;
    const t = clamp(Math.round(i), 0, this.sentences.length - 1);
    if (autoplay || this.state === 'playing') this.play(t);
    else { this.index = t; this.onsentence && this.onsentence(this.index); }
  }

  stop() {
    this._token++;
    this._clearWatchdog();
    this._cancel();
    if (this.state !== 'idle') this._setState('idle');
  }

  _cancel() {
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }
    if (this._audio) {
      try {
        this._audio.onended = null;
        this._audio.onerror = null;
        this._audio.pause();
        this._audio.removeAttribute('src');
        this._audio.load();
      } catch (_) { /* ignore */ }
    }
    if (!this.supported) return;
    try { speechSynthesis.cancel(); } catch (_) { /* ignore */ }
    try { if (speechSynthesis.paused) speechSynthesis.resume(); } catch (_) { /* ignore */ }
  }

  _finish() {
    this._clearWatchdog();
    this._setState('ended');
    this.onended && this.onended();
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.onstate && this.onstate(s, this.index);
  }
}

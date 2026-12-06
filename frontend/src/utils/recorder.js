// 真的錄音（芷璇新增）：用瀏覽器的 MediaRecorder（網頁版、iPad Safari）
//
// 做法：
// - 每 30 秒 stop() 再 start()，每次 stop 拿到的都是「可以單獨播放」的完整音檔，上傳成一段
//   （不要用 start(timeslice)：那樣切出來的片段，除了第一段都不能單獨播放，後端會辨識失敗）
// - 暫停用 pause()／resume()，30 秒的計時也跟著暫停
// - 按結束：停掉最後一段 → 等所有段都上傳完（失敗的會重試）→ 才交給分析頁呼叫 finalize
//
// - 芷璇加：麥克風一打開就開始錄（不等後端建好對話紀錄），開頭講的話才不會被切掉；上傳時再等 conversationId
// - 芷璇加：判斷每一段有沒有人在講話（level，0~1，沒人講話送 0），後端就不送辨識，避免 Whisper 亂編句子（見下面 voiceStats）
//
// 錄音器放在這個檔案（不是錄音頁裡），所以錄音頁按「縮小」離開，錄音也不會停
// 手機 App（Expo Go）沒有 MediaRecorder：canRecord() 會是 false，錄音頁會改用模擬逐字稿
import * as api from '../api';

export const SEGMENT_SEC = 30;
const UPLOAD_RETRY_WAIT_MS = [1000, 3000]; // 上傳失敗：等 1 秒、3 秒再試，總共 3 次

let current = null; // 目前進行中的錄音（同一時間只會有一個）

export function canRecord() {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
  );
}

export function getRecorder() {
  return current;
}

// 分析完成（或放棄）之後清掉，下次才能開始新的錄音
export function clearRecorder() {
  if (current) current.cancel();
  current = null;
}

// Chrome 用 webm；iPad Safari 不支援 webm，改用 mp4
function pickFormat() {
  const ok = (type) => (MediaRecorder.isTypeSupported ? MediaRecorder.isTypeSupported(type) : false);
  if (ok('audio/webm')) return { mimeType: 'audio/webm', ext: 'webm' };
  if (ok('audio/mp4')) return { mimeType: 'audio/mp4', ext: 'm4a' };
  return { mimeType: '', ext: 'webm' }; // 讓瀏覽器自己決定
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- 判斷這一段「有沒有人在講話」（芷璇改）----
// 原本只看最大音量：開電風扇、冷氣時音量一直很大，安靜的段落也會被送去辨識，Whisper 就會亂編句子
// 改成：
// 1. 只量人聲的頻率（300～3400Hz 帶通濾波），風扇、冷氣的低頻嗡嗡聲影響變小
// 2. 每 0.1 秒算一次音量（RMS），用「最安靜的那 10%」當作背景噪音
// 3. 比背景大 2.5 倍以上（約 +8 分貝）才算有人在講話；一段裡講話的時間不到 5%（30 秒裡不到 1.5 秒）就當成沒人講話
//    → 上傳時 level 送 0，後端就不會送去辨識
export const VOICE_RATIO = 2.5; // 比背景大幾倍算人聲
export const MIN_SPEECH_SHARE = 0.05; // 一段裡至少要有多少比例在講話
// 背景很安靜時，太小的聲音也不算。
// ⚠️ 不能設太大：經過人聲濾波＋瀏覽器降噪後，正常距離講話的音量可能只有 0.002～0.01
//    （第 7 版測試設 0.004，安靜房間正常距離講話整段被當成沒人講話）
const MIN_VOICE_RMS = 0.0005;

// 純計算（方便測試）：rms 是這一段每 0.1 秒的音量，history 是最近 30 秒的音量（估背景噪音用）
export function voiceStats(rms, history = rms) {
  if (!rms.length) return { floor: 0, share: 0, speaking: false, ranges: [] };
  const sorted = [...history].sort((x, y) => x - y);
  const floor = sorted[Math.floor(sorted.length * 0.1)] || 0;
  const threshold = Math.max(floor * VOICE_RATIO, MIN_VOICE_RMS);
  const flags = rms.map((v) => v > threshold);
  const share = flags.filter(Boolean).length / rms.length;
  return { floor, share, speaking: share >= MIN_SPEECH_SHARE, ranges: speechRanges(flags) };
}

// 芷璇加（語音活動偵測 VAD）：每 0.1 秒的「有沒有人講話」→ 講話的時間範圍（秒，從這一段開頭算）
// 例如 [[3.2, 8.5], [12, 20.3]]。後端會丟掉 Whisper 在這些範圍以外（沒人講話時）寫出的句子
// - 前後各多留 0.5 秒（講話開頭、結尾比較小聲）
// - 中間停頓不到 1 秒就接起來，當成同一段話
const STEP = 0.1;
const PAD = 0.5;
const JOIN_GAP = 1;
export function speechRanges(flags) {
  const end = flags.length * STEP;
  const ranges = [];
  flags.forEach((on, i) => {
    if (!on) return;
    const a = Math.max(0, i * STEP - PAD);
    const b = Math.min(end, (i + 1) * STEP + PAD);
    const last = ranges[ranges.length - 1];
    if (last && a - last[1] <= JOIN_GAP) last[1] = Math.max(last[1], b);
    else ranges.push([a, b]);
  });
  return ranges.map(([a, b]) => [Math.round(a * 10) / 10, Math.round(b * 10) / 10]);
}

// 瀏覽器不支援或開不起來時回傳 null（就不送 level，後端照常辨識）
function createLevelMeter(stream) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    // 人聲頻率的帶通濾波（中心 1000Hz，大約涵蓋 300～3400Hz）
    let input = source;
    if (ctx.createBiquadFilter) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1000;
      filter.Q.value = 0.5;
      source.connect(filter);
      input = filter;
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    input.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    let segRms = []; // 這一段每 0.1 秒的音量
    let history = []; // 最近 30 秒的音量
    let active = true; // 暫停時不量
    const timer = setInterval(() => {
      if (!active) return;
      // 瀏覽器有時會讓音訊處理「暫停」（沒有點擊就建立時），量到的全是 0；一直試著叫醒它
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {});
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
        sum += data[i] * data[i];
      }
      const rms = Math.sqrt(sum / data.length);
      segRms.push(rms);
      history.push(rms);
      if (history.length > 300) history = history.slice(-300);
    }, 100);
    return {
      // 拿這一段的 level，並重新開始量下一段
      // 有人講話 → 最大音量（0~1）；沒人講話 → 0（後端會略過這段）
      take() {
        // 量不到聲音（全部是 0：瀏覽器沒讓我們量，或麥克風被別的程式占用）→ 不知道有沒有人講話
        // 這時候「不」判斷成沒人講話，什麼都不送，後端照常辨識（寧可多送，不要漏掉人講的話）
        const measured = segRms.some((v) => v > 1e-6);
        if (!measured) {
          segRms = [];
          peak = 0;
          return { level: null, speechShare: null, noise: null, speechRanges: null, unmeasured: true };
        }
        const { speaking, share, floor, ranges } = voiceStats(segRms, history);
        const level = speaking ? Math.max(0.03, Math.round(Math.min(1, peak) * 1000) / 1000) : 0;
        const info = {
          maxRms: Math.round(Math.max(...segRms) * 10000) / 10000, // 測試用：這段最大的人聲音量
          level,
          speechShare: Math.round(share * 100) / 100,
          noise: Math.round(floor * 10000) / 10000,
          speechRanges: speaking ? ranges : [],
        };
        peak = 0;
        segRms = [];
        return info;
      },
      setActive(v) {
        active = v;
      },
      close() {
        clearInterval(timer);
        try {
          source.disconnect();
          ctx.close();
        } catch {
          // 已經關了
        }
      },
    };
  } catch {
    return null;
  }
}

// 開始錄音：會先跳出「允許使用麥克風」
// onReady()：麥克風真的開始錄了（錄音頁這時才顯示「錄音中」、開始計時）
// onSegment(seq, { text, keywords })：每段轉好文字時呼叫
// onUploadError(seq, error)：某段上傳失敗（結束時會再重試）
export async function startRecorder({ customerId, onReady, onSegment, onUploadError }) {
  if (current) return current;

  let stream;
  try {
    // 芷璇改：打開瀏覽器內建的降噪、回音消除、自動音量（壓低風扇、冷氣等背景聲）
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: true },
    });
  } catch (e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    throw new Error(
      denied ? '沒有麥克風權限：請在瀏覽器網址列旁邊允許使用麥克風，再重新開始' : `打不開麥克風（${e && e.message}）`
    );
  }

  // 後端建立對話紀錄和開始錄音同時進行：不用等連線，開頭的話才不會漏掉
  let conversationId = null;
  const idPromise = api.startRecording(customerId).then((r) => {
    conversationId = r.conversationId;
    return conversationId;
  });
  idPromise.catch(() => {}); // 失敗在下面處理

  const meter = createLevelMeter(stream);
  const format = pickFormat();
  const mr = new MediaRecorder(stream, format.mimeType ? { mimeType: format.mimeType } : undefined);
  let chunks = [];
  const segments = []; // { seq, blob, filename, startSec, durationSec, done, result, promise }
  let seq = 0;
  let segStartSec = 0; // 這一段從第幾秒開始
  let segElapsed = 0; // 這一段錄了幾秒（暫停不算）
  let totalSec = 0;
  let paused = false;
  let stopping = false;
  let cutting = false; // 正在切段（已呼叫 stop，等 onstop）
  let resolveStopped = null;
  let stopPromise = null;

  async function upload(s) {
    for (let attempt = 0; ; attempt++) {
      try {
        const id = await idPromise;
        const result = await api.uploadSegment(id, s);
        s.done = true;
        s.error = null;
        s.result = result;
        if (onSegment) onSegment(s.seq, result || {}, s);
        return;
      } catch (e) {
        if (attempt < UPLOAD_RETRY_WAIT_MS.length) {
          await wait(UPLOAD_RETRY_WAIT_MS[attempt]);
          continue;
        }
        s.error = e;
        if (onUploadError) onUploadError(s.seq, e);
        return; // 不丟錯，結束時再統一重試
      }
    }
  }

  function finishSegment(blob) {
    if (!blob || blob.size === 0) return; // 剛好在切段時按結束，最後一段是空的
    const s = {
      seq,
      blob,
      filename: `seg-${seq}.${format.ext}`,
      startSec: segStartSec,
      durationSec: segElapsed,
      ...(meter ? meter.take() : { level: null }), // level：有人講話是最大音量、沒人講話是 0；speechShare、noise 給後端記錄用
      done: false,
    };
    seq += 1;
    segStartSec += segElapsed;
    segElapsed = 0;
    segments.push(s);
    s.promise = upload(s);
  }

  mr.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  mr.onstop = () => {
    cutting = false;
    const blob = new Blob(chunks, { type: mr.mimeType || format.mimeType || 'audio/webm' });
    chunks = [];
    finishSegment(blob);
    if (stopping) {
      if (resolveStopped) resolveStopped();
    } else {
      mr.start(); // 馬上開始錄下一段
      if (paused) mr.pause();
    }
  };

  // 每秒算一次：滿 30 秒就切一段
  const timer = setInterval(() => {
    if (paused || stopping) return;
    segElapsed += 1;
    totalSec += 1;
    if (segElapsed >= SEGMENT_SEC && mr.state !== 'inactive' && !cutting) {
      cutting = true;
      mr.stop();
    }
  }, 1000);

  mr.start();
  if (onReady) onReady();

  function release() {
    clearInterval(timer);
    if (meter) meter.close();
    stream.getTracks().forEach((t) => t.stop()); // 關掉麥克風（瀏覽器的紅點會消失）
  }

  current = {
    get conversationId() {
      return conversationId;
    },
    get totalSec() {
      return totalSec;
    },
    get uploadedCount() {
      return segments.filter((s) => s.done).length;
    },
    pause() {
      paused = true;
      if (meter) meter.setActive(false);
      if (mr.state === 'recording') mr.pause();
    },
    resume() {
      paused = false;
      if (meter) meter.setActive(true);
      if (mr.state === 'paused') mr.resume();
    },
    // 結束錄音：回傳 { conversationId, totalSegments, durationSec }
    // 可以重複呼叫（分析頁按「重試」時），會回傳同一個結果，並重送上傳失敗的段落
    stop() {
      if (!stopPromise) {
        stopping = true;
        clearInterval(timer);
        stopPromise = new Promise((resolve) => {
          resolveStopped = resolve;
          if (mr.state !== 'inactive') mr.stop();
          else if (!cutting) resolve();
        }).then(release);
      }
      return stopPromise.then(async () => {
        await Promise.all(segments.map((s) => s.promise));
        const failed = segments.filter((s) => !s.done);
        for (const s of failed) {
          s.promise = upload(s);
          await s.promise;
        }
        const stillFailed = segments.filter((s) => !s.done);
        if (stillFailed.length > 0) {
          const list = stillFailed.map((s) => s.seq + 1).join('、');
          throw new Error(`第 ${list} 段錄音上傳失敗（${stillFailed[0].error && stillFailed[0].error.message}），請按重試`);
        }
        if (segments.length === 0) throw new Error('錄音時間太短，沒有錄到內容');
        return { conversationId, totalSegments: segments.length, durationSec: totalSec };
      });
    },
    // 放棄這次錄音（例如開始失敗、使用者離開）
    cancel() {
      stopping = true;
      try {
        if (mr.state !== 'inactive') mr.stop();
      } catch {
        // 已經停了
      }
      release();
    },
  };

  // 後端建立對話紀錄失敗：停掉麥克風，讓錄音頁顯示錯誤（可以改用模擬逐字稿）
  // （current 先設好，等待中按「結束」也能用 clearRecorder 停掉麥克風）
  const rec = current;
  try {
    await idPromise;
  } catch (e) {
    rec.cancel();
    if (current === rec) current = null;
    throw e;
  }
  if (current !== rec) throw new Error('這次錄音已經取消'); // 等待中按了結束
  return rec;
}

import { getProvider, callProvider } from '../providers.js';
import { isHintEcho, dropHintEcho } from '../vocab.js';

/**
 * 用雲端 Whisper 類模型轉寫一段音檔（groq 免費 / openai 付費）
 * @param {string} providerName 'groq' | 'openai'
 * @param {Buffer} buffer       音檔內容（m4a / wav / mp3 / webm 皆可）
 * @param {string} filename     原始檔名（依副檔名判斷格式）
 * @param {string} prompt       提示詞：領域詞彙 + 上一段的結尾文字
 */
export async function transcribeCloud(providerName, buffer, filename, prompt, { speechRanges = null } = {}) {
  const { client, sttModel } = await getProvider(providerName);
  if (!sttModel) throw new Error(`${providerName} 不提供語音轉文字`);
  const { toFile } = await import('openai');
  const model = process.env.STT_MODEL || sttModel;
  // Whisper 模型才有 verbose_json（每一小段附 no_speech_prob 等分數）；gpt-4o-transcribe 只支援 json
  const verbose = /whisper/i.test(model);

  const res = await callProvider(providerName, async () => client.audio.transcriptions.create({
    file: await toFile(buffer, filename),
    model,
    // 指定 zh 可避免整段被判成英文；英文單字仍會照原樣保留
    language: 'zh',
    prompt,
    response_format: verbose ? 'verbose_json' : 'json',
    temperature: 0,
  }));
  return verbose && Array.isArray(res.segments) ? cleanSegments(res.segments, { speechRanges }) : dropHintEcho(res.text ?? '');
}

// Whisper 在沒人講話時常「編」出影片字幕常見的句子
const HALLUCINATIONS = [
  /字幕/, /訂閱/, /点赞|點贊|按讚/, /打賞|打赏/, /轉發|转发/, /明鏡|明镜/, /點點欄目|点点栏目/,
  /謝謝(大家)?(收看|觀看|觀賞)/, /谢谢(大家)?(收看|观看|观赏)/, /Amara/i, /請不吝|请不吝/,
  /本集(完|結束|结束)/, /下集(預告|预告)/, /感謝(您的)?(收看|觀看)/, /感谢(您的)?(收看|观看)/,
];

/**
 * 去掉沒人講話時的幻覺與重複（芷璇測試時發現：錄音後半段安靜時，Whisper 會編句子、重複前面的話）
 * - 「沒人聲機率高」而且「模型很沒把握」兩個條件同時成立才丟（跟 Whisper 官方的判斷方式一樣）
 *   第 5 版只要符合其中一個就丟，結果講話小聲時「我叫陳怡君」也被丟掉了
 * - compression_ratio 很高：同一句一直重複（Whisper 典型的「卡住」）
 * - 字幕類的固定幻覺句、提示詞（STT_HINT）的回聲
 * - 重複：同一段裡已經出現過的句子（忽略標點）不再收；一句話自己重複好幾次只留一次
 *   第 6 版開電風扇測試：Whisper 吐出「它的表面是一盒。它的表面是一盒…」，每句很短，compression_ratio 沒超過 2.4 所以沒擋到
 * 安靜的段落主要由前端量音量（level）擋掉，這裡是第二道防線
 * 門檻可用環境變數調整
 */
export function cleanSegments(segments, { speechRanges = null } = {}) {
  const noSpeechMax = Number(process.env.STT_NO_SPEECH_MAX ?? 0.6);
  const logprobMin = Number(process.env.STT_LOGPROB_MIN ?? -1);
  const compressionMax = Number(process.env.STT_COMPRESSION_MAX ?? 2.4);

  const kept = [];
  const seen = new Set();
  for (const s of segments) {
    const text = (s.text ?? '').trim();
    if (!text) continue;
    const noSpeech = typeof s.no_speech_prob === 'number' && s.no_speech_prob > noSpeechMax;
    const unsure = typeof s.avg_logprob === 'number' && s.avg_logprob < logprobMin;
    if (noSpeech && unsure) continue;
    // 芷璇加（VAD）：這句的時間落在前端判斷「沒人講話」的地方 → Whisper 在安靜時亂猜的，丟掉
    if (speechRanges && !inSpeech(s, speechRanges)) continue;
    if (isHintEcho(text)) continue;
    if (typeof s.compression_ratio === 'number' && s.compression_ratio > compressionMax) continue;
    if (HALLUCINATIONS.some((re) => re.test(text))) continue;
    const once = collapseRepeat(text);
    const key = normalize(once);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(once);
  }
  return kept.join('');
}

/**
 * 芷璇加（語音活動偵測 VAD）：Whisper 的一小句（start～end 秒）有沒有落在「有人講話」的時間裡
 * Whisper 給的時間不太準，所以放寬：跟講話範圍重疊 0.3 秒以上，或重疊超過這句長度的 30%，就算有
 * 沒有 start／end 的（舊模型）一律保留
 */
export function inSpeech(seg, ranges) {
  const start = Number(seg.start);
  const end = Number(seg.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return true;
  let overlap = 0;
  for (const [a, b] of ranges) overlap += Math.max(0, Math.min(end, b) - Math.max(start, a));
  return overlap >= 0.3 || overlap >= (end - start) * 0.3;
}

// 比對重複時忽略標點與空白：「想看 SUV。」和「想看SUV」算同一句
export function normalize(text) {
  return String(text ?? '').replace(/[\s，。、！？!?,.；;：:…~～「」『』（）()"'-]/g, '').toLowerCase();
}

/**
 * 一句話自己重複兩次以上（例如「它的表面是一盒。它的表面是一盒。」）只留第一次
 * 重複的單位至少 3 個字，避免把「好好好」「對對對」這種正常口語也當成重複
 */
export function collapseRepeat(text) {
  const t = String(text ?? '').trim();
  const n = normalize(t);
  const m = n.match(/^(.{3,}?)\1+$/u);
  if (!m) return t;
  // 從原文裡找到第一次重複結束的位置，保留原本的標點
  let count = 0;
  for (let i = 0; i < t.length; i++) {
    if (normalize(t[i])) count++;
    if (count === m[1].length) {
      const rest = t.slice(i + 1).match(/^[\s，。、！？!?,.；;：:…~～]*/u)[0];
      return t.slice(0, i + 1) + rest.trim();
    }
  }
  return t;
}

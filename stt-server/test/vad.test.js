// 芷璇加：語音活動偵測（VAD）—— 丟掉 Whisper 在沒人講話時寫出的句子
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSegments, inSpeech } from '../src/stt/cloud.js';
import { parseSpeechRanges } from '../src/conversations.js';

const seg = (start, end, text) => ({ start, end, text, no_speech_prob: 0.1, avg_logprob: -0.3, compression_ratio: 1.2 });

test('inSpeech：重疊 0.3 秒或 30% 以上算有人講話', () => {
  const ranges = [[12, 28]];
  assert.equal(inSpeech({ start: 0, end: 10 }, ranges), false); // 前面安靜的部分
  assert.equal(inSpeech({ start: 11, end: 15 }, ranges), true); // 跨進講話範圍
  assert.equal(inSpeech({ start: 27.9, end: 29 }, ranges), false); // 只重疊 0.1 秒、不到 30%
  assert.equal(inSpeech({ text: '沒有時間' }, ranges), true); // 沒有時間資訊就保留
});

test('cleanSegments：前半安靜時亂猜的句子丟掉，後半講話的保留（第 7 版測試的情況）', () => {
  const segments = [
    seg(0, 6, '購入Cash、維修費、強化價格、支付、營利、休息。'),
    seg(6, 11, '可預算在保險，不無修改。免費。'),
    seg(12.5, 16, '你好，我叫吳怡君。'),
    seg(16, 22, '讓我來看看BMW的X5。'),
  ];
  assert.equal(cleanSegments(segments, { speechRanges: [[12, 23.5]] }), '你好，我叫吳怡君。讓我來看看BMW的X5。');
  // 沒有 speechRanges（舊版前端）→ 照舊全部保留
  assert.ok(cleanSegments(segments).startsWith('購入Cash'));
});

test('parseSpeechRanges：JSON 字串或陣列都可以，格式不對回傳 null', () => {
  assert.deepEqual(parseSpeechRanges('[[3.2,8.5],[12,20.3]]'), [[3.2, 8.5], [12, 20.3]]);
  assert.deepEqual(parseSpeechRanges('[]'), []);
  assert.equal(parseSpeechRanges(undefined), null);
  assert.equal(parseSpeechRanges('abc'), null);
  assert.equal(parseSpeechRanges('[[5,1]]'), null);
});

// 沒人講話時的幻覺過濾（芷璇測試時發現：錄音後半段安靜，Whisper 會編句子、重複前面的話）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSegments, collapseRepeat } from '../src/stt/cloud.js';
import { dropEcho } from '../src/stt/index.js';
import { isSilent, createConversationService } from '../src/conversations.js';
import { memoryDb, MemoryFieldValue } from '../src/memoryDb.js';

test('cleanSegments：丟掉沒人聲、沒把握、一直重複、字幕類的片段', () => {
  const text = cleanSegments([
    { text: '預算大概 150 萬', no_speech_prob: 0.05, avg_logprob: -0.3, compression_ratio: 1.2 },
    { text: '想看 SUV', no_speech_prob: 0.1, avg_logprob: -0.4, compression_ratio: 1.1 },
    { text: '想看 SUV', no_speech_prob: 0.1, avg_logprob: -0.4, compression_ratio: 1.1 }, // 連續重複
    { text: '謝謝大家收看', no_speech_prob: 0.3, avg_logprob: -0.5, compression_ratio: 1.0 }, // 字幕幻覺
    { text: '請不吝點贊 訂閱 轉發', no_speech_prob: 0.2, avg_logprob: -0.5, compression_ratio: 1.0 },
    { text: '他們家的車', no_speech_prob: 0.85, avg_logprob: -1.3, compression_ratio: 1.1 }, // 沒人聲又沒把握
    { text: '品牌車款：BMW X5、Benz GLC、Volvo XC60', no_speech_prob: 0.3, avg_logprob: -0.4, compression_ratio: 1.2 }, // 提示詞回聲
    { text: '好好好好好好好好好好好', no_speech_prob: 0.2, avg_logprob: -0.5, compression_ratio: 3.1 }, // 卡住
  ]);
  assert.equal(text, '預算大概 150 萬想看 SUV');
});

test('cleanSegments：門檻可以用環境變數調整', () => {
  process.env.STT_NO_SPEECH_MAX = '0.9';
  try {
    assert.equal(cleanSegments([{ text: '他們家的車', no_speech_prob: 0.85, avg_logprob: -1.3 }]), '他們家的車');
  } finally {
    delete process.env.STT_NO_SPEECH_MAX;
  }
});

test('cleanSegments：講話小聲（只符合其中一個條件）不會被丟掉', () => {
  const text = cleanSegments([
    { text: '我叫陳怡君', no_speech_prob: 0.75, avg_logprob: -0.5, compression_ratio: 1.0 }, // 沒人聲機率偏高，但模型有把握
    { text: '想看 SUV', no_speech_prob: 0.2, avg_logprob: -1.2, compression_ratio: 1.0 }, // 沒把握，但有人聲
  ]);
  assert.equal(text, '我叫陳怡君想看 SUV');
});

test('提示詞回聲：標題字或塞滿專有名詞的句子拿掉，正常提到車款的句子保留', async () => {
  const { isHintEcho, dropHintEcho } = await import('../src/vocab.js');
  assert.equal(isHintEcho('品牌車款：BMW X5、Benz GLC。'), true);
  assert.equal(isHintEcho('配備：ADAS、CarPlay、360環景、電動尾門。'), true);
  assert.equal(isHintEcho('BMW X5、Benz GLC、Volvo XC60、Toyota RAV4'), true);
  assert.equal(isHintEcho('我朋友推薦 Volvo XC60，但我比較喜歡 BMW X5'), false);
  assert.equal(dropHintEcho('我叫陳怡君。品牌車款：BMW X5、Benz GLC。想看 SUV。'), '我叫陳怡君。想看 SUV。');
});

test('dropEcho：整段只是上一段結尾的回音就拿掉，正常內容保留', () => {
  assert.equal(dropEcho('預算大概 150 萬', '客戶說預算大概 150 萬'), '');
  assert.equal(dropEcho('想看 SUV', '客戶說預算大概 150 萬'), '想看 SUV');
  assert.equal(dropEcho('好', '好'), '好'); // 太短不判斷，避免誤刪
});

test('isSilent：音量太小才算安靜，沒傳音量照常辨識', () => {
  assert.equal(isSilent(0.005), true);
  assert.equal(isSilent('0.01'), true);
  assert.equal(isSilent(0.3), false);
  assert.equal(isSilent(undefined), false);
  assert.equal(isSilent(''), false);
});

test('安靜的段落不送辨識；全部安靜時 finalize 回 400', async () => {
  let called = 0;
  const service = createConversationService({
    db: memoryDb,
    FieldValue: MemoryFieldValue,
    bucket: () => null,
    saveAudio: false,
    transcribe: async () => { called++; return { text: '不該出現', candidates: null }; },
    detectKeywords: () => [],
    organizeTranscript: async () => { throw new Error('不該整理'); },
  });
  const { conversationId } = await service.create('u1', { customerId: 'c1' });
  const r = await service.addSegment(conversationId, 'u1', { buffer: Buffer.from('x'), seq: 0, level: 0.001 });
  assert.equal(r.silent, true);
  assert.equal(r.text, '');
  assert.equal(called, 0);
  await assert.rejects(service.finalize(conversationId, 'u1', { totalSegments: 1 }), (e) => e.status === 400);
});

test('重複：第 6 版開電風扇時的「它的表面是一盒」只留一次，忽略標點', () => {
  const text = cleanSegments([
    { text: '它的表面是一盒。它的表面是一盒。它的表面是一盒。', no_speech_prob: 0.4, avg_logprob: -0.6, compression_ratio: 1.8 },
    { text: '它的表面是一盒', no_speech_prob: 0.4, avg_logprob: -0.6, compression_ratio: 1.0 },
    { text: '想看 SUV。', no_speech_prob: 0.1, avg_logprob: -0.3, compression_ratio: 1.0 },
    { text: '它的表面是一盒！', no_speech_prob: 0.4, avg_logprob: -0.6, compression_ratio: 1.0 }, // 不連續也算重複
    { text: '想看SUV', no_speech_prob: 0.1, avg_logprob: -0.3, compression_ratio: 1.0 },
  ]);
  assert.equal(text, '它的表面是一盒。想看 SUV。');
});

test('collapseRepeat：正常口語不動', () => {
  assert.equal(collapseRepeat('好好好，那我們來看車'), '好好好，那我們來看車');
  assert.equal(collapseRepeat('對對對'), '對對對');
  assert.equal(collapseRepeat('預算 150 萬，預算 150 萬左右'), '預算 150 萬，預算 150 萬左右');
  assert.equal(collapseRepeat('我叫陳怡君。我叫陳怡君。'), '我叫陳怡君。');
});

test('字幕類幻覺：「本集完」這種無聲時常見的句子丟掉', () => {
  const text = cleanSegments([
    { text: '本集完', no_speech_prob: 0.3, avg_logprob: -0.5, compression_ratio: 1.0 },
    { text: '想看 SUV', no_speech_prob: 0.1, avg_logprob: -0.3, compression_ratio: 1.0 },
  ]);
  assert.equal(text, '想看 SUV');
});

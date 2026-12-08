// AI 助理的回覆（示範版）：用關鍵字判斷問題，從 App 裡的資料組出回答
// 客戶資料來自後端（getDashboard），新建的客戶、錄音分析的結果都會自動讀到，不用另外設定
// 之後接後端時，把 askAssistant 改成呼叫 Gemini 的 API（把客戶資料一起當成 prompt 送出），
// 回傳一樣的格式 { text, actions } 就好，聊天畫面不用改。
// actions：回覆下方的按鈕，例如 { label: '看回訪話術', path: '/revisit', params: { id: 'c1' } }
import { revisit } from '../data/mockData';
import { dayLabel, todayISO } from './date';
import { compareWithRival, dealAnalysis, recommendCars } from './insights';

export const SUGGESTIONS = [
  '今天該先聯絡誰？',
  '陳志豪適合推哪台車？',
  'X5 跟 Benz GLE 差在哪？',
  '幫我寫給林雅婷的 LINE',
  '幫我新增待辦',
];

// 建議問題改用業務員自己的客戶（最新建立的客戶排第一個），新客戶一建檔就能點
export function suggestionsFor(customers = []) {
  const latest = newestCustomers(customers)[0];
  const top = customers.find((c) => c.status !== 'won' && c.id !== latest?.id);
  const list = ['今天該先聯絡誰？'];
  if (latest) list.push(`整理${latest.name}的資料`);
  if (top) list.push(`${top.name}適合推哪台車？`);
  if (latest) list.push(`${latest.name}的成交機率？`);
  list.push('幫我新增待辦');
  return list.length >= 4 ? list : SUGGESTIONS;
}

// Firestore 時間可能是 { _seconds }、{ seconds }、ISO 字串或毫秒，都轉成毫秒；轉不了回傳 0
function toMillis(t) {
  if (!t) return 0;
  if (typeof t === 'number') return t;
  if (typeof t === 'string') return Date.parse(t) || 0;
  const sec = t._seconds ?? t.seconds;
  return typeof sec === 'number' ? sec * 1000 : 0;
}

// 最新建立的客戶排前面（沒有建立時間的，用最近聯絡的天數排）
export function newestCustomers(customers = []) {
  return [...customers].sort(
    (a, b) => toMillis(b.createdAt) - toMillis(a.createdAt) || (a.lastContactDays ?? 99) - (b.lastContactDays ?? 99)
  );
}

/**
 * 從問題裡找出是哪位客戶
 * - 全名：「整理陳怡君的資料」
 * - 名字：「怡君」（三個字以上的姓名取後兩個字）
 * - 稱呼：「陳小姐」「陳先生」（同姓只有一位才算）
 * - 「最新的客戶」「剛剛的客戶」「新客戶」：最新建立的那位
 * 同名的客戶有好幾位時，取最新的一位
 */
export function findCustomer(q, customers = []) {
  const ordered = newestCustomers(customers);
  const full = ordered.filter((c) => c.name && q.includes(c.name)).sort((a, b) => b.name.length - a.name.length);
  if (full.length) return full[0];
  const given = ordered.find((c) => c.name && c.name.length >= 3 && q.includes(c.name.slice(-2)));
  if (given) return given;
  const title = q.match(/([\u4e00-\u9fff])(先生|小姐|太太|姐|哥)/);
  if (title) {
    const same = ordered.filter((c) => c.name && c.name.startsWith(title[1]));
    if (same.length === 1) return same[0];
  }
  if (/最新|剛剛|剛才|新客戶|最近建/.test(q)) return ordered[0] || null;
  return null;
}

const STATUS_LABEL = { new: '新客戶', following: '追蹤中', won: '已成交' };
const TEMP_LABEL = { hot: '熱', warm: '溫', cold: '冷' };

// 整理一位客戶的資料：狀態、需求與情緒標籤、上次對話重點、AI 推薦、待辦、回訪
export function customerBrief(customer, { todos = [], followUps = [], consents = [], brand = 'BMW' } = {}) {
  const c = customer;
  const lines = [];
  const head = [STATUS_LABEL[c.status] || '新客戶', c.stage, TEMP_LABEL[c.temperature] ? `${TEMP_LABEL[c.temperature]}客戶` : null]
    .filter(Boolean)
    .join('・');
  lines.push(`${c.name}｜${head}`);
  const contact = c.lastContactDays ? `${c.lastContactDays} 天前` : '今天';
  const prob = c.closeAnalysis?.percentage ?? c.closeProbability;
  lines.push(`上次聯絡：${contact}${prob ? `　成交機率 ${prob}%` : ''}${c.source ? `　來源：${c.source}` : ''}`);

  const section = (title, items) => {
    const list = items.filter(Boolean);
    if (list.length) lines.push('', title, ...list.map((t) => `• ${t}`));
  };

  // 購車需求：AI 標籤（信心低於 75% 且業務還沒確認的，標「待確認」）；沒有標籤就用需求表單
  const hard = (c.hardNeeds || []).filter((t) => t && t.value);
  const pending = (t) => t.review !== 'confirmed' && t.review !== 'edited' && typeof t.confidence === 'number' && t.confidence < 0.75;
  if (hard.length) {
    section('購車需求', hard.map((t) => `${t.category}：${t.value}${pending(t) ? '（待確認）' : ''}`));
  } else {
    const n = c.needs || {};
    section('購車需求', [
      n.type && `車型：${n.type}`,
      n.budget && n.budget !== '尚未提及' && `預算：${n.budget}`,
      n.usage && `用途：${n.usage}`,
      (n.lookingAt || []).length > 0 && `在看：${n.lookingAt.join('、')}`,
      (n.features || []).length > 0 && `在意：${n.features.join('、')}`,
    ]);
  }
  section('情緒價值（可以聊的話題）', (c.emotionalValues || []).filter((t) => t && t.label).map((t) => `${t.category}：${t.label}`));

  const summary = c.latestAnalysis?.summary || {};
  section('上次對話重點', (summary.key_points || []).slice(0, 4));
  section('客戶的顧慮', (summary.concerns || []).slice(0, 3));

  const recs = (c.recommendedCars || []).slice(0, 2).map((r) => `${r.car_name || r.name || r.car_id}${r.reason ? `：${r.reason}` : ''}`);
  section(`推薦 ${brand} 車款`, recs);
  const rivals = (c.rivalCars || []).map((r) => `${r.name}${r.source === 'mentioned' ? '（客戶提到）' : ''}`);
  section('在比較的對手車', rivals.length ? [rivals.join('、')] : []);

  const myTodos = todos.filter((t) => t.customerId === c.id && !t.done).slice(0, 3);
  section('待辦', myTodos.map((t) => `${t.task}${t.date ? `（${dayLabel(t.date)}）` : ''}`));
  const myFollow = followUps.filter((f) => f.customerId === c.id).sort((a, b) => (a.date > b.date ? 1 : -1))[0];
  section('回訪', myFollow ? [`${dayLabel(myFollow.date)}：${myFollow.reason || '回訪'}`] : []);

  const next = c.latestAnalysis?.lifecycle?.next_action;
  if (next) lines.push('', `建議下一步：${next}`);
  const consent = consents.find((x) => x.customerId === c.id && x.status === 'active');
  lines.push('', consent ? '錄音授權：已同意' : '錄音授權：尚未取得（錄音前要先取得同意）');

  if (!hard.length && !(c.emotionalValues || []).length && !(summary.key_points || []).length) {
    lines.push('', '這位客戶還沒有錄音分析，錄一段對話後我就能整理得更完整。');
  }
  return lines.join('\n');
}

export function askAssistant(question, { customers, todos, profile, followUps = [], consents = [] }) {
  const q = question.trim();
  const brand = profile.brand || 'BMW';
  const customer = findCustomer(q, customers);

  // 0. 打招呼
  if (/^(嗨|hi|hello|哈囉|你好|您好|安安|早安|午安|晚安)[!！。~～\s]*$/i.test(q)) {
    const names = [...new Set(newestCustomers(customers).map((c) => c.name))].slice(0, 3);
    return {
      text: `嗨 ${profile.name || ''}！${names.length ? `最近的客戶有：${names.join('、')}。\n\n可以問我「整理${names[0]}的資料」，我會把需求、情緒標籤、上次對話重點和待辦整理給你。` : '可以先新增客戶，或錄一段對話，我就能幫你整理客戶資料。'}`,
      actions: names.length ? [{ label: `整理 ${names[0]} 的資料`, ask: `整理${names[0]}的資料` }] : [],
    };
  }

  // 整理客戶資料（明確問「整理／資料／近況／是誰」時優先）
  if (customer && /整理|資料|摘要|近況|狀況|是誰|介紹|重點|標籤|需求/.test(q) && !/推|LINE|訊息|機率/.test(q)) {
    return {
      text: customerBrief(customer, { todos, followUps, consents, brand }),
      actions: [{ label: `打開${customer.name}的資料`, path: `/customer/${customer.id}` }],
    };
  }

  // 1. 今天該聯絡誰
  if (/誰|先聯絡|回訪|今天/.test(q) && !customer) {
    const today = todayISO();
    // 依回訪日期排序，最急的排前面
    const list = [...followUps].sort((a, b) => (a.date > b.date ? 1 : -1)).slice(0, 3);
    const lines = list.map((f, i) => {
      const c = customers.find((x) => x.id === f.customerId);
      return `${i + 1}. ${c?.name}（${dayLabel(f.date)}，成交機率 ${c?.closeProbability}%）：${f.reason}`;
    });
    const todayTodos = todos.filter((t) => !t.done && t.date === today).length;
    return {
      text: `建議的聯絡順序：\n${lines.join('\n')}\n\n另外今天還有 ${todayTodos} 件待辦。先從成交機率最高、時間最急的開始。`,
      actions: list.slice(0, 1).map((f) => ({
        label: `看 ${customers.find((x) => x.id === f.customerId)?.name} 的話術`,
        path: '/revisit',
        params: { id: f.customerId },
      })),
    };
  }

  // 2. 某位客戶適合推哪台車
  if (customer && /推|車|適合|建議/.test(q) && !/LINE|訊息/.test(q)) {
    const recs = recommendCars(customer, brand);
    const lines = recs.map(
      (r, i) => `${i + 1}. ${r.name}（示範價格 ${r.priceFrom} 萬起）\n   理由：${r.reasons.join('、') || '同級熱門車款'}${r.overBudget ? '\n   ⚠️ 超出預算，可搭配分期方案' : ''}`
    );
    return {
      text: `${customer.name}的需求：${customer.needs?.type || '未知車型'}、預算${customer.needs?.budget || '未提及'}、${
        customer.needs?.usage || ''
      }。\n\n建議推薦 ${brand}：\n${lines.join('\n')}`,
      actions: [{ label: `打開${customer.name}的資料`, path: `/customer/${customer.id}` }],
    };
  }

  // 3. 競品比較
  if (/差|比較|對手|競品|GLE|GLC|RAV4|Tesla/.test(q)) {
    const target = customer || customers.find((c) => (c.needs?.lookingAt || []).some((n) => q.includes(n.split(' ').pop())));
    const cmp = target ? compareWithRival(target, brand) : null;
    if (cmp) {
      return {
        text: `${cmp.ours.name} vs ${cmp.rivalName}\n\n我們的優勢：\n${cmp.ourStrengths.map((s) => `＋ ${s}`).join('\n')}\n\n對手的優勢：\n${cmp.theirStrengths
          .map((s) => `－ ${s}`)
          .join('\n')}\n\n建議說法：「${cmp.pitch}」\n\n（示範內容，正式版會依原廠規格由 AI 產生）`,
        actions: [{ label: `打開${target.name}的資料`, path: `/customer/${target.id}` }],
      };
    }
  }

  // 4. 幫我寫 LINE 訊息
  if (customer && /LINE|訊息|寫/.test(q)) {
    const r = revisit[customer.id];
    const opener = r ? r.openers[0].text : `${customer.name}您好，最近好嗎？上次聊到的車款有新的優惠，想跟您分享一下。`;
    return {
      text: `可以這樣傳給${customer.name}：\n\n「${opener}${r ? ' 有空的話這週可以再來店裡坐坐，我幫您安排。' : ''}」\n\n你可以直接複製，或改成自己的語氣。`,
      actions: [{ label: '看完整回訪話術', path: '/revisit', params: { id: customer.id } }],
    };
  }

  // 5. 新增待辦
  if (/待辦|提醒我|記得/.test(q)) {
    const task = q.replace(/幫我|新增|待辦|提醒我|記得|[，。：:]/g, '').trim();
    return {
      text: task ? `好的，幫你準備好這件待辦：「${task}」，按下面按鈕選日期就完成了。` : '好的，按下面的按鈕，選好日期和內容就能加到行事曆。',
      actions: [{ label: '＋ 新增待辦', path: '/todo-add', params: { task, customerId: customer?.id || '' } }],
    };
  }

  // 6. 成交機率
  if (customer && /機率|成交|分析/.test(q)) {
    const d = dealAnalysis(customer);
    return {
      text: `${customer.name}目前成交機率 ${d.percentage}%（${d.level}）。\n\n${d.why}\n\n建議下一步：${d.suggestion}`,
      actions: [{ label: `打開${customer.name}的資料`, path: `/customer/${customer.id}` }],
    };
  }

  // 「陳小姐」「陳先生」但同姓的客戶不只一位：請業務講全名
  const title = q.match(/([\u4e00-\u9fff])(先生|小姐|太太|姐|哥)/);
  if (!customer && title) {
    const same = [...new Set(customers.filter((c) => c.name && c.name.startsWith(title[1])).map((c) => c.name))];
    if (same.length > 1) {
      return { text: `姓${title[1]}的客戶有好幾位：${same.join('、')}。請告訴我是哪一位？`, actions: same.slice(0, 3).map((n) => ({ label: `整理 ${n} 的資料`, ask: `整理${n}的資料` })) };
    }
  }

  // 7. 只講到客戶名字、沒有特別問什麼：整理這位客戶的資料
  if (customer) {
    return {
      text: customerBrief(customer, { todos, followUps, consents, brand }),
      actions: [{ label: `打開${customer.name}的資料`, path: `/customer/${customer.id}` }],
    };
  }

  // 其他
  const latest = newestCustomers(customers)[0];
  return {
    text: `我可以幫你：\n• 整理客戶資料（需求、情緒標籤、上次對話重點、待辦）\n• 排今天的聯絡順序\n• 依客戶需求推薦自家車款\n• 比較自家車和對手車款\n• 寫回訪的 LINE 訊息\n• 新增待辦到行事曆\n\n問的時候帶上客戶名字，我會回答得更準${latest ? `，例如「整理${latest.name}的資料」` : ''}。`,
    actions: latest ? [{ label: `整理 ${latest.name} 的資料`, ask: `整理${latest.name}的資料` }] : [],
  };
}

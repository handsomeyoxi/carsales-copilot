// 芷璇新增：從確認後的逐字稿找客戶的姓名（「我叫陳怡君」「我是陳怡君」「敝姓陳」，或業務稱呼的「陳小姐」）
// 只是先幫業務填好，業務在「建立客戶資料」頁還可以修改；找不到就回傳空字串
// 先找客戶說的話，找不到再找「不確定」是誰說的；業務自己的自我介紹不算
const NAME = '([\\u4e00-\\u9fa5]{2,4})';
const END = '(?=[，。！？、,.!?\\s]|$)';
const PATTERNS = [
  new RegExp(`我(?:叫|的名字是|的名字叫)\\s*${NAME}${END}`),
  new RegExp(`我是\\s*([\\u4e00-\\u9fa5]{2,3})${END}`),
];
const SURNAME = /(?:敝姓|我姓)\s*([一-龥])/;
// 「我是想」「我是說」這類不是名字
const NOT_NAME = /^(想|說|覺得|要|來|在|從|業務|客戶|老闆|一個|那個|這個)/;

// 業務稱呼客戶「陳小姐」「林先生」：用常見姓氏過濾，避免把「老先生」「好小姐」這類詞當成姓
const SURNAMES = '陳林黃張李王吳劉蔡楊許鄭謝洪郭邱曾廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾游彭詹胡施沈余盧梁趙顏柯翁魏孫戴范方宋鄧杜傅侯曹薛丁卓阮馬董温唐藍蔣石古紀姚連馮歐程湯黃田康姜白汪鄒尤巫鐘黎涂龔嚴韓袁金童陸夏柳凃邵';
const TITLE = new RegExp(`([${SURNAMES}])(小姐|先生|太太|大哥|姐)`);

export function guessName(lines = []) {
  const order = [...lines.filter((l) => l.speaker === 'customer'), ...lines.filter((l) => l.speaker === 'unknown')];
  for (const l of order) {
    const text = String(l.text || '');
    for (const re of PATTERNS) {
      const m = text.match(re);
      if (m && !NOT_NAME.test(m[1])) return m[1];
    }
  }
  for (const l of order) {
    const m = String(l.text || '').match(SURNAME);
    if (m) return `${m[1]}先生／小姐`;
  }
  // 沒有自我介紹時，找對話裡的稱呼（不管誰說的，語音辨識常把說話者分錯）
  for (const l of lines) {
    const m = String(l.text || '').match(TITLE);
    if (m) return m[1] + (m[2] === '姐' ? '小姐' : m[2]);
  }
  return '';
}

// 「新客戶 12/07 19:27」這種錄音時先用的暫時名稱
export function isTempName(name) {
  return !name || /^新客戶/.test(String(name).trim());
}

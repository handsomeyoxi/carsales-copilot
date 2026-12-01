// AI 智慧摘要（一般頁面，一定帶某位客戶的 id 進來：/summary?id=c1）
// 三個分頁：購車需求（硬需求 Agent）／情緒價值（情緒價值 Agent）／成交分析（生命週期＋成交機率）
// 標籤驗證機制：每個標籤顯示 AI 信心值，業務員可「確認」或「修正」，系統統計標籤正確率
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import ProbabilityBar from '../src/components/ProbabilityBar';
import BackHeader from '../src/components/BackHeader';
import SectionTitle from '../src/components/SectionTitle';
import StageTracker from '../src/components/StageTracker';
import Tag from '../src/components/Tag';
import { toAnalysis } from '../src/api';
import { useCustomers } from '../src/context/CustomerContext';
import { analysis } from '../src/data/mockData';
import { colors, radius } from '../src/theme';

const LOW = 0.75; // AI 信心低於 75% 的標籤標成「待確認」

const tabs = [
  { key: 'hard', label: '購車需求' },
  { key: 'emotion', label: '情緒價值' },
  { key: 'deal', label: '成交分析' },
];

// 一個可驗證的標籤列
function TagRow({ item, tone, review, onConfirm, onSave, isLast }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.value);
  const value = review?.value ?? item.value;
  const low = item.confidence < LOW;

  return (
    <View style={[styles.itemRow, !isLast && styles.divider]}>
      <View style={styles.itemTop}>
        <Tag label={item.label} tone={tone} style={{ width: 44, alignItems: 'center' }} />
        {editing ? (
          <TextInput style={styles.editInput} value={draft} onChangeText={setDraft} autoFocus />
        ) : (
          <Text style={styles.itemValue}>{value}</Text>
        )}
      </View>

      <View style={styles.itemBottom}>
        {item.byHand ? (
          <Text style={styles.conf}>業務填寫</Text>
        ) : (
          <Text style={[styles.conf, low && !review && { color: colors.orange }]}>
            AI 信心 {Math.round(item.confidence * 100)}%{low && !review ? ' · 待確認' : ''}
          </Text>
        )}

        {editing ? (
          <Pressable
            style={styles.smallBtnPrimary}
            onPress={() => {
              onSave(draft);
              setEditing(false);
            }}
          >
            <Text style={styles.smallBtnPrimaryText}>儲存</Text>
          </Pressable>
        ) : review ? (
          <Text style={styles.reviewed}>{review.status === 'edited' ? '✎ 已修正' : '✓ 已確認'}</Text>
        ) : (
          <View style={{ flexDirection: 'row' }}>
            <Pressable style={styles.smallBtn} onPress={onConfirm}>
              <Text style={styles.smallBtnText}>✓ 正確</Text>
            </Pressable>
            <Pressable style={styles.smallBtn} onPress={() => setEditing(true)}>
              <Text style={styles.smallBtnText}>✎ 修正</Text>
            </Pressable>
          </View>
        )}
      </View>

      {/* 芷璇新增：客戶改變想法（例如預算）→ 顯示舊值、改變的日期、客戶原話 */}
      {item.previous && !sameText(item.previous.value, value) ? (
        <View style={styles.changeBox}>
          <Text style={styles.changeText}>
            原本 <Text style={styles.changeOld}>{item.previous.value}</Text> → {changeDate(item.previous.changedAt)}談話改為{' '}
            <Text style={styles.changeNew}>{value}</Text>
          </Text>
          {item.evidence ? <Text style={styles.changeQuote}>客戶原話：「{item.evidence}」</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

// 只差空白或大小寫（「150 萬」和「150萬」）算沒有改變，不顯示變化框
function sameText(a, b) {
  const norm = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();
  return norm(a) === norm(b);
}

// 「2026-11-30T13:49:00Z」→「11/30 」；沒有日期就回傳「這次」
function changeDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? `${d.getMonth() + 1}/${d.getDate()} ` : '這次';
}

function AgentSection({ title, items, tone, customerId }) {
  const { tagReviews, reviewCustomerTag } = useCustomers();
  if (items.length === 0) {
    return (
      <View>
        <Text style={styles.agentTitle}>{title}</Text>
        <Text style={styles.empty}>這次對話沒有抓到這類標籤</Text>
      </View>
    );
  }
  return (
    <View>
      <Text style={styles.agentTitle}>{title}</Text>
      <View style={styles.card}>
        {items.map((item, i) => (
          <TagRow
            key={item.id}
            item={item}
            tone={tone}
            // 剛按的（tagReviews）優先，其次是後端存的（業務員之前確認過的標籤）
            review={tagReviews[item.id] ?? item.review}
            isLast={i === items.length - 1}
            onConfirm={() => reviewCustomerTag(customerId, item, 'confirmed', item.value)}
            onSave={(v) => {
              const value = v.trim();
              if (!value) return;
              reviewCustomerTag(customerId, item, value === item.value ? 'confirmed' : 'edited', value);
            }}
          />
        ))}
      </View>
    </View>
  );
}

// 芷璇新增：購車需求分頁下方「推薦自家車款」
function RecommendSection({ cars }) {
  if (!cars || cars.length === 0) return null;
  return (
    <View style={{ marginTop: 18 }}>
      <Text style={styles.agentTitle}>推薦自家車款</Text>
      {cars.map((car, i) => (
        <View key={car.car_id || i} style={styles.recCard}>
          <View style={styles.recTop}>
            <Text style={styles.recName}>{car.car_name}</Text>
            {i === 0 && cars.length > 1 ? <Text style={styles.recBadge}>最適合</Text> : null}
          </View>
          {!!car.reason && <Text style={styles.recReason}>{car.reason}</Text>}
          {car.matched_needs && car.matched_needs.length > 0 ? (
            <Text style={styles.recNeeds}>對應需求：{car.matched_needs.join('・')}</Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

// 一排可以點的按鈕
function Chips({ items, selected, onSelect, dark }) {
  return (
    <View style={styles.chips}>
      {items.map((label, i) => (
        <Pressable
          key={`${label}-${i}`}
          onPress={() => onSelect(i)}
          style={[styles.chip, i === selected && (dark ? styles.chipOnDark : styles.chipOn)]}
        >
          <Text style={[styles.chipText, i === selected && styles.chipTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function ProsCons({ title, pros, cons, ours }) {
  return (
    <View style={[styles.carBox, ours ? styles.carOurs : styles.carTheirs]}>
      <Text style={[styles.carName, ours && { color: colors.primary }]}>{title}</Text>
      {pros.length > 0 && <Text style={styles.proTitle}>＋ 優點</Text>}
      {pros.map((t) => (
        <Text key={`p-${t}`} style={styles.pcItem}>
          ・{t}
        </Text>
      ))}
      {cons.length > 0 && <Text style={styles.conTitle}>－ 缺點</Text>}
      {cons.map((t) => (
        <Text key={`c-${t}`} style={styles.pcItem}>
          ・{t}
        </Text>
      ))}
    </View>
  );
}

// 芷璇新增：成交分析分頁「競品比較」：選自家推薦車款 × 選對手 → 雙方優缺點、怎麼比、客戶問到缺點怎麼回
function CompareSection({ cars, rivals }) {
  const [carIdx, setCarIdx] = useState(0);
  const [rivalIdx, setRivalIdx] = useState(0);
  const withCompare = (cars || []).filter((c) => c.comparisons && c.comparisons.length > 0);
  if (withCompare.length === 0) return null;

  const car = withCompare[Math.min(carIdx, withCompare.length - 1)];
  // 對手的順序照 rivals（客戶提到的在前面），只列這台車有比較資料的對手
  const order = (rivals || []).map((r) => r.name);
  const pairs = [...car.comparisons].sort((a, b) => {
    const ia = order.indexOf(a.rival_car);
    const ib = order.indexOf(b.rival_car);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const pair = pairs[Math.min(rivalIdx, pairs.length - 1)];
  const sourceOf = (name) => {
    const r = (rivals || []).find((x) => x.name === name);
    return r && r.source === 'mentioned' ? '客戶提到' : '同級';
  };

  return (
    <>
      <SectionTitle title="競品比較" />
      <View style={styles.card}>
        <View style={{ paddingVertical: 8 }}>
          <Text style={styles.stepText}>① 選自家推薦車款</Text>
          <Chips
            items={withCompare.map((c, i) => (i === 0 && withCompare.length > 1 ? `${c.car_name}（最適合）` : c.car_name))}
            selected={withCompare.indexOf(car)}
            onSelect={(i) => {
              setCarIdx(i);
              setRivalIdx(0);
            }}
          />
          <Text style={styles.stepText}>② 選要比較的對手</Text>
          <Chips
            dark
            items={pairs.map((p) => `${p.rival_car}・${sourceOf(p.rival_car)}`)}
            selected={pairs.indexOf(pair)}
            onSelect={setRivalIdx}
          />

          {!!car.versus_summary && (
            <View style={styles.tipBox}>
              <Text style={styles.tipText}>📊 {car.versus_summary}</Text>
            </View>
          )}

          <View style={styles.vsRow}>
            <ProsCons ours title={`自家 ${car.car_name}`} pros={pair.our_pros || []} cons={pair.our_cons || []} />
            <View style={{ width: 8 }} />
            <ProsCons title={`對手 ${pair.rival_car}`} pros={pair.rival_pros || []} cons={pair.rival_cons || []} />
          </View>

          {!!pair.pitch && (
            <View style={styles.tipBox}>
              <Text style={styles.tipText}>
                <Text style={styles.tipLabel}>💬 怎麼比：</Text>「{pair.pitch}」
              </Text>
            </View>
          )}
          {!!pair.rebuttal && (
            <View style={styles.tipBox}>
              <Text style={styles.tipText}>
                <Text style={styles.tipLabel}>🛡 客戶問到 {car.car_name} 的缺點：</Text>「{pair.rebuttal}」
              </Text>
            </View>
          )}
          <View style={styles.warnBox}>
            <Text style={styles.warnText}>⚠ 對手車款的資料是 AI 整理的，價格、配備請業務再確認</Text>
          </View>
        </View>
      </View>
    </>
  );
}

function DealSection({ data, customerId }) {
  const { lifecycle, probability, summary } = data;
  const hasProbability = probability.percentage !== null && probability.percentage !== undefined;
  return (
    <View>
      {summary.length > 0 && (
        <>
          <SectionTitle title="AI 對話摘要" />
          <View style={styles.card}>
            {summary.map((s) => (
              <Text key={s} style={styles.bullet}>
                • {s}
              </Text>
            ))}
          </View>
        </>
      )}

      <SectionTitle title="客戶生命週期" />
      <View style={styles.card}>
        <StageTracker stage={lifecycle.stage} />
        {!!lifecycle.reason && <Text style={styles.reason}>判斷理由：{lifecycle.reason}</Text>}
        {!!lifecycle.nextAction && <Text style={styles.next}>👉 下一步：{lifecycle.nextAction}</Text>}
      </View>

      <SectionTitle title={hasProbability ? `成交機率（${probability.level || `${probability.percentage}%`}）` : '成交機率（尚未分析）'} />
      <View style={styles.card}>
        <ProbabilityBar value={hasProbability ? probability.percentage : 0} height={10} />
        {probability.positive.length > 0 && <Text style={styles.signalTitle}>有利信號</Text>}
        {probability.positive.map((s) => (
          <Text key={s} style={[styles.signal, { color: colors.green }]}>
            ＋ {s}
          </Text>
        ))}
        {probability.risk.length > 0 && <Text style={styles.signalTitle}>風險信號</Text>}
        {probability.risk.map((s) => (
          <Text key={s} style={[styles.signal, { color: colors.red }]}>
            － {s}
          </Text>
        ))}
        {!!probability.suggestion && (
          <View style={styles.suggestBox}>
            <Text style={styles.suggestText}>💡 {probability.suggestion}</Text>
          </View>
        )}
      </View>

      <CompareSection cars={data.recommended} rivals={data.rivals} />

      <Pressable
        style={styles.primaryBtn}
        onPress={() => router.push({ pathname: '/revisit', params: { id: customerId } })}
      >
        <Text style={styles.primaryText}>前往回訪軍師 →</Text>
      </Pressable>
    </View>
  );
}

export default function SummaryScreen() {
  const { id = 'c1' } = useLocalSearchParams();
  const { getCustomer, tagReviews, dataSource } = useCustomers();
  const customer = getCustomer(id);
  // 接上後端時用客戶身上的 AI 分析結果；後端沒開時才用假資料
  const data = dataSource === 'api' ? toAnalysis(customer) : analysis[id];
  const [tab, setTab] = useState('hard');

  // 標籤驗證統計
  let total = 0;
  let reviewed = 0;
  let correct = 0;
  let pendingLow = 0;
  if (data) {
    [...data.hard, ...data.emotion].forEach((t) => {
      total += 1;
      const r = tagReviews[t.id] ?? t.review;
      if (r) {
        reviewed += 1;
        if (r.status === 'confirmed') correct += 1;
      } else if (t.confidence < LOW) {
        pendingLow += 1;
      }
    });
  }
  const accuracy = reviewed ? Math.round((correct / reviewed) * 100) : null;

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <BackHeader
          title={`${customer ? customer.name : '新客戶'} · ${data ? '分析完成' : '尚未分析'}`}
          right={
            // 芷璇改：有錄音過的客戶，右上角變成「逐字稿」按鈕，可以對照 AI 是根據哪些話分析的
            customer && customer.latestConversationId ? (
              <Pressable style={styles.transcriptBtn} onPress={() => router.push({ pathname: '/transcript', params: { id } })}>
                <Text style={styles.transcriptBtnText}>📝 逐字稿</Text>
              </Pressable>
            ) : (
              <Tag label="AI 摘要" tone="purple" />
            )
          }
        />

        {!data ? (
          <Text style={styles.empty}>這位客戶還沒有錄音紀錄，按下方中間的 🎙️ 錄一段對話吧！</Text>
        ) : (
          <>
            {!!data.recordedAt && (
              <Text style={styles.meta}>
                {[
                  `${data.recordedAt} 錄音`,
                  data.duration,
                  data.asrConfidence ? `語音辨識信心 ${data.asrConfidence}%` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            )}

            {/* 標籤驗證進度 */}
            <View style={styles.verifyBox}>
              <View style={{ flex: 1 }}>
                <Text style={styles.verifyTitle}>
                  AI 標籤驗證 {reviewed} / {total}
                </Text>
                <Text style={styles.verifyText}>
                  {pendingLow > 0 ? `還有 ${pendingLow} 個低信心標籤待確認` : '低信心標籤都確認完了 👍'}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={styles.accNumber}>{accuracy === null ? '—' : `${accuracy}%`}</Text>
                <Text style={styles.verifyText}>標籤正確率</Text>
              </View>
            </View>

            <View style={styles.segment}>
              {tabs.map((t) => (
                <Pressable
                  key={t.key}
                  style={[styles.segBtn, tab === t.key && styles.segActive]}
                  onPress={() => setTab(t.key)}
                >
                  <Text style={[styles.segText, tab === t.key && styles.segTextActive]}>{t.label}</Text>
                </Pressable>
              ))}
            </View>

            {tab === 'hard' && (
              <>
                <AgentSection title="硬需求 AGENT" items={data.hard} tone="green" customerId={id} />
                <RecommendSection cars={data.recommended} />
              </>
            )}
            {tab === 'emotion' && (
              <AgentSection title="情緒價值 AGENT" items={data.emotion} tone="pink" customerId={id} />
            )}
            {tab === 'deal' && <DealSection data={data} customerId={id} />}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  transcriptBtn: { backgroundColor: colors.primary, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
  transcriptBtnText: { color: '#fff', fontSize: 13, fontWeight: '600' },
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { padding: 20 },
  empty: { color: colors.subText, fontSize: 14, marginTop: 20 },
  meta: { fontSize: 12, color: colors.subText, marginTop: -8, marginBottom: 12 },
  verifyBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primaryLight,
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 12,
  },
  verifyTitle: { fontSize: 14, fontWeight: '600', color: colors.primary },
  verifyText: { fontSize: 12, color: colors.subText, marginTop: 2 },
  accNumber: { fontSize: 20, fontWeight: '600', color: colors.primary },
  segment: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: 3,
    marginBottom: 16,
  },
  segBtn: { flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 6 },
  segActive: { backgroundColor: colors.blueLight },
  segText: { fontSize: 14, color: colors.subText },
  segTextActive: { color: colors.text, fontWeight: '600' },
  agentTitle: { fontSize: 12, color: colors.subText, letterSpacing: 1, marginBottom: 8 },
  card: { backgroundColor: colors.card, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 4 },
  itemRow: { paddingVertical: 10 },
  divider: { borderBottomWidth: 1, borderBottomColor: colors.border },
  itemTop: { flexDirection: 'row', alignItems: 'center' },
  itemValue: { fontSize: 14, color: colors.text, marginLeft: 12, flex: 1 },
  editInput: {
    flex: 1,
    marginLeft: 12,
    fontSize: 14,
    color: colors.text,
    backgroundColor: '#fff',
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  itemBottom: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 6,
    paddingLeft: 56,
  },
  conf: { fontSize: 11, color: colors.subText },
  reviewed: { fontSize: 12, color: colors.green },
  changeBox: { backgroundColor: colors.orangeLight, borderRadius: radius.sm, padding: 8, marginTop: 8, marginLeft: 56 },
  changeText: { fontSize: 12, color: colors.text, lineHeight: 18 },
  changeOld: { color: colors.subText, textDecorationLine: 'line-through' },
  changeNew: { color: colors.orange, fontWeight: '700' },
  changeQuote: { fontSize: 11, color: colors.subText, marginTop: 3, lineHeight: 16 },
  smallBtn: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: '#fff',
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
    marginLeft: 6,
  },
  smallBtnText: { fontSize: 12, color: colors.text },
  smallBtnPrimary: {
    backgroundColor: colors.primary,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  smallBtnPrimaryText: { fontSize: 12, color: '#fff' },
  // 芷璇新增：推薦自家車款、競品比較
  recCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 12, marginBottom: 8 },
  recTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  recName: { fontSize: 15, fontWeight: '700', color: colors.primary, flex: 1 },
  recBadge: { fontSize: 11, fontWeight: '700', color: '#fff', backgroundColor: colors.primary, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },
  recReason: { fontSize: 13, color: colors.text, lineHeight: 19, marginTop: 4 },
  recNeeds: { fontSize: 12, color: colors.subText, marginTop: 4 },
  stepText: { fontSize: 12, color: colors.subText, marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 6, marginBottom: 4 },
  chip: { borderWidth: 1, borderColor: colors.border, backgroundColor: '#fff', borderRadius: radius.pill, paddingHorizontal: 11, paddingVertical: 5, marginRight: 6, marginBottom: 6 },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipOnDark: { backgroundColor: colors.text, borderColor: colors.text },
  chipText: { fontSize: 12, color: colors.text },
  chipTextOn: { color: '#fff', fontWeight: '700' },
  vsRow: { flexDirection: 'row', marginTop: 8 },
  carBox: { flex: 1, borderRadius: radius.sm, padding: 9 },
  carOurs: { backgroundColor: colors.primaryLight },
  carTheirs: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.border },
  carName: { fontSize: 13, fontWeight: '700', color: colors.text, marginBottom: 4 },
  proTitle: { fontSize: 11, fontWeight: '700', color: colors.green, marginTop: 4 },
  conTitle: { fontSize: 11, fontWeight: '700', color: colors.red, marginTop: 6 },
  pcItem: { fontSize: 12, color: colors.text, lineHeight: 18 },
  tipBox: { backgroundColor: '#fff', borderRadius: radius.sm, padding: 9, marginTop: 8 },
  tipText: { fontSize: 12.5, color: colors.text, lineHeight: 19 },
  tipLabel: { fontWeight: '700', color: colors.primary },
  warnBox: { backgroundColor: colors.orangeLight, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 6, marginTop: 8 },
  warnText: { fontSize: 11.5, color: colors.orange },
  bullet: { fontSize: 14, color: colors.text, lineHeight: 22, paddingVertical: 2 },
  reason: { fontSize: 13, color: colors.subText, marginTop: 12 },
  next: { fontSize: 13, color: colors.text, marginTop: 6, marginBottom: 6 },
  signalTitle: { fontSize: 12, color: colors.subText, marginTop: 12, marginBottom: 2 },
  signal: { fontSize: 13, lineHeight: 20 },
  suggestBox: { backgroundColor: '#fff', borderRadius: radius.sm, padding: 10, marginTop: 12, marginBottom: 8 },
  suggestText: { fontSize: 13, color: colors.text, lineHeight: 20 },
  primaryBtn: {
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 16,
  },
  primaryText: { color: '#fff', fontSize: 15, fontWeight: '600' },
});

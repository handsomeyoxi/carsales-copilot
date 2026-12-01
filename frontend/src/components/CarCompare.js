// 競品比較（芷璇新增）：選自家推薦車款 × 選對手 → 雙方優缺點、怎麼比、客戶問到缺點怎麼回
// AI 摘要頁（summary.js）和客戶詳情的「③ 成交機率」（customer-section.js）共用
// cars：後端 recommendedCars（每台有 comparisons）；rivals：後端 rivalCars [{ name, source }]
// 沒有任何比較資料時不顯示
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import SectionTitle from './SectionTitle';
import { colors, radius } from '../theme';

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

// 成交分析：選自家推薦車款 × 選對手 → 雙方優缺點、怎麼比、客戶問到缺點怎麼回
export default function CarCompare({ cars, rivals }) {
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

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 4 },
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
});

// 錄音流程 ③-3：建立客戶資料（芷璇新增）
// 直接按錄音、選「新客戶」時，錄音前系統只用「新客戶 12/07 19:27」暫時建檔
// 確認逐字稿後先到這頁：姓名從逐字稿的自我介紹自動帶入（例如「我叫陳怡君」），全部都可以修改，存好再開始 AI 分析
// 按「稍後再填」就保留暫時名稱，AI 分析如果聽到姓名，後端會自動補上
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import Chip from '../../src/components/Chip';
import { useCustomers } from '../../src/context/CustomerContext';
import { colors, radius } from '../../src/theme';

const SOURCES = ['展間來訪', '電話詢問', 'LINE', '朋友介紹'];
const TEMPS = [
  { key: 'hot', label: '熱', color: colors.red, bg: colors.redLight },
  { key: 'warm', label: '溫', color: colors.orange, bg: colors.orangeLight },
  { key: 'cold', label: '冷', color: colors.blue, bg: colors.blueLight },
];

export default function NewCustomerInfoScreen() {
  const { id, seconds = '0', guessed = '' } = useLocalSearchParams();
  const { getCustomer, updateCustomer } = useCustomers();
  const customer = getCustomer(id);

  const [name, setName] = useState(guessed);
  const [phone, setPhone] = useState(customer && customer.phone ? customer.phone : '');
  const [source, setSource] = useState((customer && customer.source) || '展間來訪');
  const [temperature, setTemperature] = useState((customer && customer.temperature) || 'warm');
  const [error, setError] = useState('');

  // 下一步：開始 AI 分析（逐字稿在確認頁已經交給錄音器了）
  function goAnalyze() {
    router.replace({ pathname: '/record/analyzing', params: { id, seconds, live: '1', reviewed: '1' } });
  }

  function save() {
    const n = name.trim();
    if (!n) {
      setError('請輸入客戶姓名，或按下方「稍後再填」');
      return;
    }
    updateCustomer(id, { name: n, phone: phone.trim(), source, temperature });
    goAnalyze();
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>建立客戶資料</Text>
        <Text style={styles.sub}>{customer ? customer.name : '新客戶'} · 確認後開始 AI 分析</Text>

        <View style={styles.tip}>
          <Text style={styles.tipText}>
            {guessed
              ? '已經從對話中找到客戶的姓名，請確認或修改。'
              : '對話中沒有聽到客戶的姓名，請輸入；不確定的欄位可以先空著，之後再補。'}
          </Text>
        </View>

        <Text style={styles.label}>姓名 *</Text>
        <View style={[styles.inputWrap, guessed && name === guessed && styles.inputAi]}>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={(t) => {
              setName(t);
              setError('');
            }}
            placeholder="例如：陳怡君"
            placeholderTextColor={colors.placeholder}
          />
          {guessed && name === guessed ? <Text style={styles.aiTag}>從對話帶入</Text> : null}
        </View>
        {!!error && <Text style={styles.error}>{error}</Text>}

        <Text style={styles.label}>電話</Text>
        <View style={styles.inputWrap}>
          <TextInput
            style={styles.input}
            value={phone}
            onChangeText={setPhone}
            placeholder="可以之後再補"
            placeholderTextColor={colors.placeholder}
            keyboardType="phone-pad"
          />
        </View>

        <Text style={styles.label}>來源管道</Text>
        <View style={styles.wrap}>
          {SOURCES.map((s) => (
            <Chip key={s} label={s} selected={source === s} onPress={() => setSource(s)} />
          ))}
        </View>

        <Text style={styles.label}>購買意願</Text>
        <View style={styles.wrap}>
          {TEMPS.map((t) => (
            <Chip
              key={t.key}
              label={t.label}
              selected={temperature === t.key}
              selectedColor={t.color}
              selectedBg={t.bg}
              onPress={() => setTemperature(t.key)}
            />
          ))}
        </View>

        <Text style={styles.note}>購車需求（車款、預算、用途）會在 AI 分析後自動整理，之後可以在客戶詳情修改。</Text>
      </ScrollView>

      <View style={styles.footer}>
        <Pressable style={styles.primaryBtn} onPress={save}>
          <Text style={styles.btnText}>儲存，開始 AI 分析 →</Text>
        </Pressable>
        <Pressable onPress={goAnalyze} hitSlop={8}>
          <Text style={styles.later}>稍後再填（先用暫時名稱）</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { padding: 20, paddingBottom: 12 },
  title: { fontSize: 20, fontWeight: '700', color: colors.text },
  sub: { fontSize: 13, color: colors.subText, marginTop: 2, marginBottom: 14 },
  tip: { backgroundColor: colors.primaryLight, borderRadius: radius.md, padding: 12, marginBottom: 16 },
  tipText: { fontSize: 13, color: colors.text, lineHeight: 20 },
  label: { fontSize: 13, color: colors.subText, marginBottom: 6 },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  inputAi: { borderColor: colors.primary, backgroundColor: '#F7F6FE' },
  input: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 11 },
  aiTag: { fontSize: 11, fontWeight: '700', color: colors.primary },
  error: { fontSize: 12, color: colors.red, marginTop: -8, marginBottom: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 14 },
  note: { fontSize: 12, color: colors.subText, lineHeight: 18, marginTop: 4 },
  footer: { padding: 16, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.bg },
  primaryBtn: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  later: { textAlign: 'center', fontSize: 13, color: colors.subText, marginTop: 12 },
});

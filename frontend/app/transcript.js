// 逐字稿（芷璇新增）：/transcript?id=客戶id
// 從 AI 摘要頁右上角的「📝 逐字稿」進來，顯示這位客戶最近一次錄音、業務確認過的對話
// 方便業務對照 AI 的標籤是根據哪些話判斷的
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import * as api from '../src/api';
import BackHeader from '../src/components/BackHeader';
import { useCustomers } from '../src/context/CustomerContext';
import { colors, radius } from '../src/theme';

const LABEL = { sales: '業務', customer: '客戶', unknown: '不確定' };

export default function TranscriptScreen() {
  const { id } = useLocalSearchParams();
  const { getCustomer } = useCustomers();
  const customer = getCustomer(id);
  const conversationId = customer && customer.latestConversationId;
  const [lines, setLines] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!conversationId) return;
    api
      .fetchConversation(conversationId)
      .then((c) => {
        // 業務確認過的版本存在 conversationText；沒有的話用整理後的原始結果
        const fromText = api.textToUtterances(c.conversationText);
        const utterances = fromText.length ? fromText : (c.transcript && c.transcript.utterances) || [];
        setLines(utterances);
      })
      .catch((e) => setError(e.message));
  }, [conversationId]);

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <BackHeader title={`${customer ? customer.name : '客戶'} · 逐字稿`} />

        {!conversationId ? (
          <Text style={styles.empty}>這位客戶還沒有錄音過的逐字稿。</Text>
        ) : error ? (
          <Text style={styles.error}>讀取失敗：{error}</Text>
        ) : !lines ? (
          <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
        ) : (
          <>
            <Text style={styles.meta}>最近一次錄音 · 共 {lines.length} 句 · 已由業務確認</Text>
            {lines.map((l, i) => {
              const isSales = l.speaker === 'sales';
              return (
                <View key={i} style={[styles.row, isSales ? styles.rowSales : styles.rowCustomer]}>
                  <Text style={[styles.who, { color: isSales ? colors.primary : '#C2185B' }]}>{LABEL[l.speaker] || LABEL.unknown}</Text>
                  <View style={[styles.bubble, isSales ? styles.salesBubble : styles.customerBubble]}>
                    <Text style={styles.text}>{l.text}</Text>
                  </View>
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { padding: 20 },
  empty: { color: colors.subText, fontSize: 14, marginTop: 12 },
  error: { color: colors.red, fontSize: 13, marginTop: 12 },
  meta: { fontSize: 12, color: colors.subText, marginBottom: 14 },
  row: { marginBottom: 10, maxWidth: '88%' },
  rowSales: { alignSelf: 'flex-start' },
  rowCustomer: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  who: { fontSize: 11, fontWeight: '700', marginBottom: 3 },
  bubble: { borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 9 },
  salesBubble: { backgroundColor: colors.primaryLight },
  customerBubble: { backgroundColor: '#FCE4EC' },
  text: { fontSize: 14, color: colors.text, lineHeight: 21 },
});

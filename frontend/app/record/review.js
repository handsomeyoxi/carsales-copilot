// 錄音流程 ③-2：確認逐字稿（芷璇新增）
// 錄音結束 → 等最後一段上傳完 → stt-server 整理成「業務／客戶」對話 → 業務確認、修改 → 才開始 AI 分析
// 改過的逐字稿會一起送給 AI（後端也會存回這筆對話紀錄），AI 就不會根據聽錯的字做判斷
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import * as api from '../../src/api';
import { useCustomers } from '../../src/context/CustomerContext';
import { colors, radius } from '../../src/theme';
import { getRecorder } from '../../src/utils/recorder';
import { guessName, isTempName } from '../../src/utils/guessName';

// 點說話者標籤就輪流切換
const SPEAKERS = [
  { key: 'sales', label: '業務', color: colors.primary, bg: colors.primaryLight },
  { key: 'customer', label: '客戶', color: '#C2185B', bg: '#FCE4EC' },
  { key: 'unknown', label: '不確定', color: colors.subText, bg: colors.border },
];
const speakerOf = (key) => SPEAKERS.find((s) => s.key === key) || SPEAKERS[2];

export default function ReviewTranscriptScreen() {
  const { id, seconds = '0' } = useLocalSearchParams();
  const { getCustomer } = useCustomers();
  const customer = getCustomer(id);
  const [phase, setPhase] = useState('loading'); // loading → ready；失敗是 error
  const [error, setError] = useState('');
  const [lines, setLines] = useState([]); // [{ speaker, text, original, edited }]
  const [editing, setEditing] = useState(null); // 正在改第幾句
  const [draft, setDraft] = useState('');
  const info = useRef(null);

  // 停掉最後一段 → 等上傳完 → 整理逐字稿（失敗可以重試，不用重錄）
  async function prepare() {
    setPhase('loading');
    setError('');
    try {
      const rec = getRecorder();
      if (!rec) throw new Error('找不到這次的錄音，請回到客戶頁重新錄一次');
      if (!info.current) info.current = await rec.stop();
      const { conversationId, totalSegments, durationSec } = info.current;
      const result = await api.finishRecording(conversationId, { totalSegments, durationSec });
      const utterances = result.utterances && result.utterances.length ? result.utterances : api.textToUtterances(result.conversationText);
      setLines(utterances.map((u) => ({ speaker: u.speaker, text: u.text, original: u.original || '', edited: false })));
      setPhase('ready');
    } catch (e) {
      setError(e.message || '逐字稿整理失敗');
      setPhase('error');
    }
  }

  useEffect(() => {
    prepare();
  }, []);

  function update(index, patch) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch, edited: true } : l)));
  }
  function cycleSpeaker(index) {
    const order = SPEAKERS.map((s) => s.key);
    const next = order[(order.indexOf(lines[index].speaker) + 1) % order.length];
    update(index, { speaker: next });
  }
  function saveEdit() {
    update(editing, { text: draft.trim() });
    setEditing(null);
  }

  // 確認 → 把改好的逐字稿交給分析頁
  function confirm() {
    const rec = getRecorder();
    if (rec) rec.reviewedText = api.utterancesToText(lines);
    // 芷璇加：直接按錄音、選「新客戶」（還是暫時名稱）→ 先到「建立客戶資料」，姓名從對話自動帶入
    if (customer && isTempName(customer.name)) {
      router.replace({ pathname: '/record/new-customer', params: { id, seconds, guessed: guessName(lines) } });
      return;
    }
    router.replace({ pathname: '/record/analyzing', params: { id, seconds, live: '1', reviewed: '1' } });
  }

  const mins = Math.floor(Number(seconds) / 60);
  const secs = Number(seconds) % 60;
  const editedCount = lines.filter((l) => l.edited).length;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <Text style={styles.title}>確認逐字稿</Text>
        <Text style={styles.sub}>
          {customer ? customer.name : '客戶'} · 錄音 {mins} 分 {secs} 秒
        </Text>
      </View>

      {phase === 'loading' && (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.loadingText}>正在把錄音整理成對話…</Text>
          <Text style={styles.loadingHint}>大約 10～30 秒</Text>
        </View>
      )}

      {phase === 'error' && (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable style={styles.retryBtn} onPress={prepare}>
            <Text style={styles.btnText}>重試</Text>
          </Pressable>
        </View>
      )}

      {phase === 'ready' && (
        <>
          <ScrollView contentContainerStyle={styles.container}>
            <View style={styles.tip}>
              <Text style={styles.tipText}>
                AI 已經把錄音整理成對話。請確認<Text style={styles.bold}>說話的人</Text>和<Text style={styles.bold}>內容</Text>
                ，點標籤可以切換業務／客戶，點文字可以修改。確認後才會開始 AI 分析。
              </Text>
            </View>

            {lines.map((line, i) => {
              const sp = speakerOf(line.speaker);
              return (
                <View key={i} style={styles.row}>
                  <Pressable onPress={() => cycleSpeaker(i)} style={[styles.speaker, { backgroundColor: sp.bg }]}>
                    <Text style={[styles.speakerText, { color: sp.color }]}>{sp.label} ⇄</Text>
                  </Pressable>
                  <View style={{ flex: 1 }}>
                    {editing === i ? (
                      <View style={styles.editBox}>
                        <TextInput style={styles.editInput} value={draft} onChangeText={setDraft} multiline autoFocus />
                        <Pressable style={styles.saveBtn} onPress={saveEdit}>
                          <Text style={styles.saveText}>完成</Text>
                        </Pressable>
                      </View>
                    ) : (
                      <Pressable
                        style={[styles.bubble, line.edited && styles.bubbleEdited]}
                        onPress={() => {
                          setEditing(i);
                          setDraft(line.text);
                        }}
                      >
                        <Text style={styles.lineText}>{line.text}</Text>
                        {line.original ? <Text style={styles.original}>台語原話：{line.original}</Text> : null}
                        {line.edited ? <Text style={styles.editedHint}>✎ 已修改</Text> : null}
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          </ScrollView>

          <View style={styles.footer}>
            <Text style={styles.footerHint}>{editedCount > 0 ? `已修改 ${editedCount} 句` : '沒有要改的話，直接確認就好'}</Text>
            <Pressable style={styles.primaryBtn} onPress={confirm} disabled={editing !== null}>
              <Text style={styles.btnText}>確認逐字稿，開始 AI 分析 →</Text>
            </Pressable>
          </View>
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 },
  title: { fontSize: 20, fontWeight: '700', color: colors.text },
  sub: { fontSize: 13, color: colors.subText, marginTop: 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  loadingText: { fontSize: 15, color: colors.text, marginTop: 12 },
  loadingHint: { fontSize: 12, color: colors.subText, marginTop: 4 },
  errorText: { fontSize: 14, color: colors.red, textAlign: 'center', lineHeight: 20 },
  retryBtn: { backgroundColor: colors.red, borderRadius: radius.md, paddingVertical: 12, paddingHorizontal: 32, marginTop: 14 },
  container: { paddingHorizontal: 20, paddingBottom: 20 },
  tip: { backgroundColor: colors.primaryLight, borderRadius: radius.md, padding: 12, marginBottom: 14 },
  tipText: { fontSize: 13, color: colors.text, lineHeight: 20 },
  bold: { fontWeight: '700', color: colors.primary },
  row: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10 },
  speaker: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4, marginRight: 8, marginTop: 6, minWidth: 64, alignItems: 'center' },
  speakerText: { fontSize: 12, fontWeight: '700' },
  bubble: { backgroundColor: colors.card, borderRadius: radius.md, padding: 10, borderWidth: 1, borderColor: colors.card },
  bubbleEdited: { borderColor: colors.primary },
  lineText: { fontSize: 14, color: colors.text, lineHeight: 21 },
  original: { fontSize: 11, color: colors.subText, marginTop: 4 },
  editedHint: { fontSize: 11, color: colors.primary, marginTop: 4 },
  editBox: { backgroundColor: '#fff', borderRadius: radius.md, borderWidth: 1, borderColor: colors.primary, padding: 8 },
  editInput: { fontSize: 14, lineHeight: 21, color: colors.text, minHeight: 44 },
  saveBtn: { alignSelf: 'flex-end', backgroundColor: colors.primary, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 5, marginTop: 6 },
  saveText: { color: '#fff', fontSize: 12 },
  footer: { padding: 16, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.bg },
  footerHint: { fontSize: 12, color: colors.subText, textAlign: 'center', marginBottom: 8 },
  primaryBtn: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
});

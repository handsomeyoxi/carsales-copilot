// 重設密碼頁（芷璇新增）
// 業務員按「忘記密碼」→ 收到信 → 點信裡的連結會打開這一頁（網址帶 mode=resetPassword&oobCode=…）
// 為什麼不用 Firebase 預設的重設頁：預設頁會用信裡附的 apiKey，那把金鑰它不認，一律顯示「已過期」。
// 這一頁改用我們網站自己的金鑰去重設，畫面也是 Car Hold Man 的樣子。
// Firebase Console → Authentication → 範本 → 密碼重設 → 自訂動作網址 要填：
//   https://carsales-copilot.web.app/reset-password
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { confirmPasswordReset, verifyPasswordResetCode } from 'firebase/auth';
import { auth } from '../src/firebase';
import { colors, radius } from '../src/theme';

// Firebase 錯誤代碼 → 中文（括號裡留代碼，出問題時方便查）
function resetErrorMessage(e) {
  const code = (e && e.code) || '';
  const map = {
    'auth/expired-action-code': '這個連結已經過期了，請回登入頁重新按「忘記密碼」',
    'auth/invalid-action-code': '這個連結已經用過或失效了，請用最新那封信的連結，或回登入頁重新按「忘記密碼」',
    'auth/user-disabled': '這個帳號已被停用',
    'auth/user-not-found': '找不到這個帳號',
    'auth/weak-password': '密碼太簡單，請至少輸入 8 個字元',
    'auth/network-request-failed': '網路連線失敗，請稍後再試',
  };
  return `${map[code] || '重設失敗，請回登入頁重新按「忘記密碼」'}${code ? `（${code}）` : ''}`;
}

export default function ResetPasswordScreen() {
  const { mode, oobCode } = useLocalSearchParams();
  const [step, setStep] = useState('checking'); // checking → form → done；出錯 → error
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // 一打開就先檢查連結還有沒有效，順便拿到是哪個帳號
  useEffect(() => {
    if (!oobCode || (mode && mode !== 'resetPassword')) {
      setError('這個連結不完整，請直接點信裡的連結，或回登入頁重新按「忘記密碼」');
      setStep('error');
      return;
    }
    verifyPasswordResetCode(auth, String(oobCode))
      .then((mail) => {
        setEmail(mail);
        setStep('form');
      })
      .catch((e) => {
        setError(resetErrorMessage(e));
        setStep('error');
      });
  }, [oobCode, mode]);

  async function handleSave() {
    setError('');
    if (password.length < 8) return setError('新密碼至少要 8 個字元');
    if (password !== password2) return setError('兩次輸入的密碼不一樣');
    setBusy(true);
    try {
      await confirmPasswordReset(auth, String(oobCode), password);
      setStep('done');
    } catch (e) {
      setError(resetErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.container}>
        <View style={styles.logoBox}>
          <Text style={{ fontSize: 34 }}>🔑</Text>
        </View>
        <Text style={styles.title}>重設密碼</Text>
        <Text style={styles.sub}>Car Hold Man</Text>

        {step === 'checking' && <Text style={styles.hint}>正在確認連結…</Text>}

        {step === 'form' && (
          <>
            <Text style={styles.hint}>帳號：{email}</Text>
            <Text style={styles.label}>新密碼</Text>
            <TextInput
              style={styles.input}
              placeholder="至少 8 個字元"
              placeholderTextColor={colors.placeholder}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
            />
            <Text style={styles.label}>再輸入一次新密碼</Text>
            <TextInput
              style={styles.input}
              placeholder="再輸入一次"
              placeholderTextColor={colors.placeholder}
              value={password2}
              onChangeText={setPassword2}
              secureTextEntry
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable style={[styles.btn, busy && { opacity: 0.6 }]} onPress={handleSave} disabled={busy}>
              <Text style={styles.btnText}>{busy ? '儲存中…' : '儲存新密碼'}</Text>
            </Pressable>
          </>
        )}

        {step === 'done' && (
          <>
            <Text style={styles.success}>✓ 密碼已更新，請用新密碼登入</Text>
            <Pressable style={styles.btn} onPress={() => router.replace('/')}>
              <Text style={styles.btnText}>回登入頁</Text>
            </Pressable>
          </>
        )}

        {step === 'error' && (
          <>
            <Text style={styles.error}>{error}</Text>
            <Pressable style={styles.btn} onPress={() => router.replace('/')}>
              <Text style={styles.btnText}>回登入頁</Text>
            </Pressable>
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { flex: 1, paddingHorizontal: 24, justifyContent: 'center' },
  logoBox: {
    width: 72,
    height: 72,
    borderRadius: 18,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  title: { fontSize: 22, textAlign: 'center', marginTop: 12, color: colors.text },
  sub: { fontSize: 13, textAlign: 'center', color: colors.subText, marginTop: 4, marginBottom: 24 },
  hint: { fontSize: 14, color: colors.subText, textAlign: 'center', marginBottom: 16 },
  label: { fontSize: 14, color: colors.subText, marginBottom: 8 },
  input: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    marginBottom: 16,
    color: colors.text,
  },
  error: { color: colors.red, fontSize: 13, marginBottom: 12, lineHeight: 19, textAlign: 'center' },
  success: { color: colors.green, fontSize: 15, marginBottom: 16, textAlign: 'center' },
  btn: { backgroundColor: colors.primary, borderRadius: radius.md, paddingVertical: 14, alignItems: 'center' },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});

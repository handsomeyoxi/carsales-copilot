// 返回上一頁（芷璇新增）
// 網頁版按 F5 重新整理、或直接打開某一頁的網址時，瀏覽紀錄是空的，router.back() 會沒反應
// （開發模式還會跳出「The action 'GO_BACK' was not handled」）
// 這時改成跳到 fallback 指定的頁面，預設回首頁
import { router } from 'expo-router';

export function goBack(fallback = '/home') {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}

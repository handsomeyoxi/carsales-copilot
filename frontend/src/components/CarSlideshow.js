// 首頁的新車幻燈片：依業務員的品牌，隨機順序輪播該品牌車款，每 4 秒換一張
// 版面：車名在上、整台車置中、下面一行簡短資訊
// 芷璇改：優先用後端給的車款（cars，依業務員品牌產生），有維基百科照片就顯示照片
//   照片是 CC BY-SA 授權：一定要顯示 image.credit，並連到 image.fileUrl（授權規定）
// 後端沒有資料時，才用 cars.js 的示範車款＋通用示意車圖（依 SUV / 轎車 / 電動車）
import { useEffect, useMemo, useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { catalog } from '../data/cars';
import { colors, radius } from '../theme';

const carImages = {
  SUV: require('../assets/cars/suv.png'),
  轎車: require('../assets/cars/sedan.png'),
  電動車: require('../assets/cars/ev.png'),
};

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 後端車款 → 幻燈片用的格式
function fromBackend(c) {
  const img = c.image && (c.image.thumbUrl || c.image.url) ? c.image : null;
  return {
    id: c.id,
    name: c.name,
    type: c.type || '',
    priceFrom: c.priceFrom,
    photo: img ? img.thumbUrl || img.url : null,
    credit: img ? img.credit || 'Wikimedia Commons' : null,
    creditUrl: img ? img.fileUrl || img.pageUrl || null : null,
  };
}

export default function CarSlideshow({ brand, cars: backendCars, onPressCar }) {
  const cars = useMemo(() => {
    // 只用這個品牌的車（剛換品牌、還沒重新載入時，舊品牌的車不要顯示）
    const fromApi = (backendCars || [])
      .filter((c) => c && c.name && (!c.brand || c.brand === brand))
      .map(fromBackend);
    if (fromApi.length > 0) return shuffle(fromApi);

    const list = catalog[brand];
    // 還沒有車款資料的品牌：先放一張品牌示意卡
    if (!list) return brand ? [{ id: 'placeholder', name: brand, type: '轎車', placeholder: true }] : [];
    return shuffle(list);
  }, [brand, backendCars]);
  const [index, setIndex] = useState(0);
  const [width, setWidth] = useState(0); // 幻燈片實際寬度，用來算照片高度（3:2）

  useEffect(() => {
    if (cars.length < 2) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % cars.length), 4000);
    return () => clearInterval(timer);
  }, [cars.length]);

  if (cars.length === 0) {
    return (
      <View style={[styles.slide, { justifyContent: 'center' }]}>
        <Text style={styles.sub}>到「我的」設定代理品牌後，這裡會輪播新車</Text>
      </View>
    );
  }

  const car = cars[index % cars.length];
  const go = (d) => setIndex((i) => (i + d + cars.length) % cars.length);
  const price = car.priceFrom ? `・參考價格 ${car.priceFrom} 萬起` : '';
  const info = car.placeholder ? '新車資料準備中' : `${car.type}${price}`;

  return (
    <View>
      <Pressable
        style={[styles.slide, !car.photo && styles.slideFixed]}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onPress={() => onPressCar && !car.placeholder && onPressCar(car)}
      >
        {/* 沒照片：地板的光暈 */}
        {!car.photo && <View style={styles.glow} />}

        <Text style={styles.name}>{car.name}</Text>
        {!!info && <Text style={styles.sub}>{info}</Text>}

        {/* 有照片：照片照 3:2 的比例放在車名下面，高度＝寬度 × 2/3，整台車才不會被裁掉
            （網頁版的 aspectRatio、height: undefined 不可靠，所以用 onLayout 量寬度自己算） */}
        {car.photo && (
          <Image
            source={{ uri: car.photo }}
            style={[styles.photo, { height: width ? Math.round((width * 2) / 3) : 220 }]}
            resizeMode="cover"
          />
        )}

        {!car.photo && (
          <Image source={carImages[car.type] || carImages['轎車']} style={styles.car} resizeMode="contain" />
        )}

        {cars.length > 1 && (
          <>
            <Pressable style={[styles.arrow, { left: 8 }]} onPress={() => go(-1)} hitSlop={8}>
              <Text style={styles.arrowText}>‹</Text>
            </Pressable>
            <Pressable style={[styles.arrow, { right: 8 }]} onPress={() => go(1)} hitSlop={8}>
              <Text style={styles.arrowText}>›</Text>
            </Pressable>
          </>
        )}
      </Pressable>

      {/* 照片來源：CC BY-SA 規定要標註，點了打開維基共享資源的原始檔案頁 */}
      {car.photo && car.credit ? (
        <Pressable onPress={() => car.creditUrl && Linking.openURL(car.creditUrl)} hitSlop={6}>
          <Text style={styles.credit} numberOfLines={1}>
            📷 {car.credit}
          </Text>
        </Pressable>
      ) : null}

      {cars.length > 1 && (
        <View style={styles.dots}>
          {cars.map((c, i) => (
            <View key={c.id || i} style={[styles.dot, i === index % cars.length && styles.dotOn]} />
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  slide: {
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: '#1B2633',
    alignItems: 'center',
    paddingTop: 18,
  },
  glow: {
    position: 'absolute',
    bottom: -70,
    width: 340,
    height: 150,
    borderRadius: 170,
    backgroundColor: '#33475C',
  },
  name: { color: '#fff', fontSize: 22, fontWeight: '600', letterSpacing: 0.5 },
  sub: { color: 'rgba(255,255,255,0.65)', fontSize: 12, marginTop: 4 },
  car: { width: '76%', height: 120, marginTop: 6 },
  slideFixed: { height: 200 }, // 沒照片（示意車圖）時固定高度；有照片時高度跟著照片
  photo: { width: '100%', marginTop: 12 },
  arrow: {
    position: 'absolute',
    top: '55%',
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowText: { color: '#fff', fontSize: 18, marginTop: -2 },
  credit: { fontSize: 10, color: colors.subText, textAlign: 'right', marginTop: 4, textDecorationLine: 'underline' },
  dots: { flexDirection: 'row', justifyContent: 'center', marginTop: 8 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.border, marginHorizontal: 3 },
  dotOn: { width: 18, backgroundColor: colors.primary },
});

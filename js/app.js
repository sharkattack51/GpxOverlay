(() => {
  // ---------- 設定の保存（localStorage） ----------
  // パネルの設定値とベースマップの種類だけを保存する。GPS の座標・日時は含めない（それは IndexedDB のキャッシュ）。
  // 範囲は index.html の min/max に合わせる。壊れた値・古い値は既定値へ丸める
  const SETTINGS_KEY = 'gpxoverlay.settings';
  const DEFAULTS = { opacity: 0.15, weight: 2, color: '#ff6a2b', gradient: false, colorTo: '#2bb5ff', additive: false, coverage: false, coverHeat: false, coverColor: '#3ddc97', coverOp: 0.09, privacyKm: 0, oldDays: 90, place: false, elevFit: true, tiles: true, tileOp: 1, dark: true, base: 'blank' };
  const BASE_IDS = ['blank', 'pale', 'std', 'photo', 'relief', 'osm'];
  const numIn = (v, min, max, def) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  function sanitizeSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {}, D = DEFAULTS;
    return {
      opacity: numIn(r.opacity, 0, 1, D.opacity),
      weight: numIn(r.weight, 1, 6, D.weight),
      color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : D.color,
      gradient: typeof r.gradient === 'boolean' ? r.gradient : D.gradient,
      colorTo: /^#[0-9a-f]{6}$/i.test(r.colorTo) ? r.colorTo : D.colorTo,
      additive: typeof r.additive === 'boolean' ? r.additive : D.additive,
      coverage: typeof r.coverage === 'boolean' ? r.coverage : D.coverage,
      coverHeat: typeof r.coverHeat === 'boolean' ? r.coverHeat : D.coverHeat,
      coverColor: /^#[0-9a-f]{6}$/i.test(r.coverColor) ? r.coverColor : D.coverColor,
      coverOp: numIn(r.coverOp, 0.02, 0.6, D.coverOp),
      privacyKm: numIn(r.privacyKm, 0, 5, D.privacyKm),
      oldDays: Math.round(numIn(r.oldDays, 0, 3650, D.oldDays)),
      place: typeof r.place === 'boolean' ? r.place : D.place,
      elevFit: typeof r.elevFit === 'boolean' ? r.elevFit : D.elevFit,
      tiles: typeof r.tiles === 'boolean' ? r.tiles : D.tiles,
      tileOp: numIn(r.tileOp, 0.1, 1, D.tileOp),
      dark: typeof r.dark === 'boolean' ? r.dark : D.dark,
      base: BASE_IDS.includes(r.base) ? r.base : D.base
    };
  }
  function loadSettings() {
    try { return sanitizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY))); }
    catch (err) { return sanitizeSettings(null); } // localStorage が使えない・JSON が壊れている
  }
  const saved = loadSettings();

  // ---------- 地図 ----------
  // フィットボタンの範囲。関東は起動時の表示と、読み込み後の自動フィットにも使う
  const AREA_JAPAN = [[30.9, 128.7], [45.6, 145.9]]; // 北海道〜九州（沖縄・離島は含めない）
  const AREA_KANTO = [[35.1, 138.9], [35.9, 139.95]]; // 東京（本土）＋神奈川
  const lineRenderer = L.canvas({ tolerance: 6 }); // ルートの線の描画先。細い線でもクリックしやすくする
  const map = L.map('map', {
    preferCanvas: true,
    renderer: lineRenderer,
    zoomControl: true,
    zoomSnap: 0.1, // ズームの刻み。数値入力で 0.1 刻みの小数を使えるようにする
    wheelPxPerZoomLevel: 40 // ホイール 1 段階分のズーム量。小さいほど速い（Leaflet 既定は 60）
  }).fitBounds(AREA_KANTO); // 既定は関東（フィットボタンの「関東」と同じ範囲）

  // 加算表現: 線の Canvas の合成モードを 'lighter' にして、重なりを明るく（オレンジ→黄→白）描く。線だけに掛かる
  // （タイルは別ペイン、アニメーションは専用の animRenderer）。Leaflet の Canvas は移動・ズームのたびに
  // canvas.width を再代入してコンテキストの状態を捨てるため、'update' のたびに設定し直す（_ctx は Leaflet 1.9.4 の内部プロパティ）。
  // Canvas は最初の線が追加されるまで作られないので、_ctx の有無を見る
  let additive = false;
  function applyBlend() {
    if (lineRenderer._ctx) lineRenderer._ctx.globalCompositeOperation = additive ? 'lighter' : 'source-over';
  }
  lineRenderer.on('update', applyBlend);
  // ベースマップ（API キー不要のもの）。CARTO は API キー必須になったため使わない
  // 地理院タイル。提供ズームを超える拡大は maxNativeZoom で最大ズームの画像を拡大表示する（空白にしない）。
  // 提供範囲は公式の一覧 https://maps.gsi.go.jp/development/ichiran.html で確認済み
  const GSI_ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';
  const gsiLayer = (id, ext, opts = {}) =>
    L.tileLayer(`https://cyberjapandata.gsi.go.jp/xyz/${id}/{z}/{x}/{y}.${ext}`, {
      attribution: GSI_ATTR, maxZoom: 18, ...opts
    });
  const gsi = gsiLayer('pale', 'png');
  const gsiStd = gsiLayer('std', 'png');
  const gsiBlank = gsiLayer('blank', 'png', { minNativeZoom: 5, maxNativeZoom: 14 }); // 提供 5〜14。既定
  const gsiPhoto = gsiLayer('seamlessphoto', 'jpg', {
    attribution: GSI_ATTR + '（GRUS画像を含む場合あり © Axelspace）'
  });
  const gsiRelief = gsiLayer('relief', 'png', { // 提供 5〜15
    minNativeZoom: 5, maxNativeZoom: 15,
    attribution: GSI_ATTR + '（海域部は海上保安庁海洋情報部の資料を使用して作成）'
  });
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    maxZoom: 19
  });
  const basemaps = { blank: gsiBlank, pale: gsi, std: gsiStd, photo: gsiPhoto, relief: gsiRelief, osm };
  let baseId = saved.base;
  basemaps[baseId].addTo(map); // 起動時のベースマップは前回の選択（初回・保存なしは白地図）
  L.control.layers({
    '地理院 淡色（日本国内）': gsi,
    '地理院 標準（日本国内）': gsiStd,
    '地理院 白地図（日本国内）': gsiBlank,
    '地理院 写真（日本国内）': gsiPhoto,
    '地理院 色別標高図（日本国内）': gsiRelief,
    'OpenStreetMap（国外向け）': osm
  }, null, { position: 'topleft' }).addTo(map);
  map.on('baselayerchange', e => { baseId = BASE_IDS.find(id => basemaps[id] === e.layer); saveSettings(); });

  // ---------- フィットボタン（左上、ズーム/レイヤー切替の下） ----------
  // ルート＝地図に出ている全ルート（fitAll）、日本・関東＝上の AREA_JAPAN / AREA_KANTO（関東は東京都（島しょ部を除く）＋神奈川県）
  const fitControl = L.control({ position: 'topleft' });
  fitControl.onAdd = () => {
    const bar = L.DomUtil.create('div', 'leaflet-bar fit-bar');
    [['ルートにフィット', 'ルート', () => fitAll()],
     ['日本にフィット', '日本', () => map.fitBounds(AREA_JAPAN)],
     ['関東（東京・神奈川）にフィット', '関東', () => map.fitBounds(AREA_KANTO)]].forEach(([title, label, run]) => {
      const a = L.DomUtil.create('a', '', bar);
      a.href = '#'; a.title = title; a.textContent = label;
      a.setAttribute('role', 'button'); a.setAttribute('aria-label', title);
      L.DomEvent.on(a, 'click', e => { L.DomEvent.stop(e); run(); }); // stop: 地図のクリック（選択解除）に伝えない・# へ飛ばない
    });
    L.DomEvent.disableClickPropagation(bar);
    return bar;
  };
  fitControl.addTo(map);

  // ---------- 選択ルートのアニメーション用の描画先とボタン ----------
  // 動く点・通過済みの線は専用の Canvas に描く。毎フレームの再描画が、数千本ある通常の線の Canvas に及ばないようにする
  // （ペインは CSS で pointer-events: none。線のクリックを塞がない）
  map.createPane('animPane').style.zIndex = 450;
  const animRenderer = L.canvas({ pane: 'animPane', padding: 0.1 });
  let elevPlay = null; // 標高グラフ上の再生位置を動かす関数 (km | null) => void。グラフ（renderElevation）が作るたびに差し替え、グラフが無ければ null
  let anim = null; // アニメーション中の状態 { pts, cum, trail, dot, speed, t0, raf }。動いていなければ null
  let selected = null; // クリックで強調中のラン（アニメーションの対象）。anim と同じく、起動時の syncAnimButton 呼び出しより前に宣言する
  const animButton = document.getElementById('animBtn'); // 選択ルートの情報パネル（#info）内のボタン。$ はこの後で宣言されるので直接引く
  // 関連ルート: 選択中のランと同じコースのラン（表示中のみ）。[{ run, sim }]（sim は一致率 0〜1、高い順）。select / applyYearFilter で更新する。
  // select / applyStyle が init 時から参照するので、他の状態と同じく早めに宣言する（TDZ 回避）
  let similar = [];
  let simOpen = false; // 関連ルートの一覧の開閉（既定は畳む。選択のたびに #info を作り直すので、状態をここに持つ。保存はしない）
  const SIM_STYLE = { color: '#ffd54a', weight: 3, opacity: 0.9 }; // 関連ルートの強調（選択中は白・太さ 4 で最前面）
  animButton.onclick = () => { anim ? stopAnim() : startAnim(); }; // #info は選択中だけ出るので、未選択では押せない
  syncAnimButton();

  // 統計パネルの開閉状態（保存しない）。applyYearFilter（renderStats）が読むので、早めに宣言する（TDZ 回避）。
  // 開くボタンは #showStats（左下のアイコン）、閉じるのはパネル見出しの×。詳しくは下の「統計パネル」
  let statsOpen = false;
  let rankOpen = false; // ランキングパネルの開閉状態（保存しない）。applyYearFilter（renderRank）が読むので同じく早めに宣言する
  let oldOpen = false; // 「最近行っていないルート」パネルの開閉状態（保存しない）。applyYearFilter（renderOld）が読むので同じく早めに宣言する
  let oldPick = null; // 同パネルで抽選済みのコースの代表ラン（Run[]）。開閉では保持する（更新ボタンでだけ引き直す）。年フィルタの追随で据え置くためにも持つ
  let recentDays = 90; // 「最近行っていないルート」で抽選から外す直近の日数（#oldDays。saveSettings が読む。0 で除外なし）。renderOld が読む
  const courseCache = new Map(); // 同パネルの groupCourses の結果キャッシュ（キー: 年フィルタの範囲 `${yearLo}:${yearHi}`）。runs が変わる addRun・クリアで破棄する

  // ---------- ズームの数値入力（＋/－ボタンの間） ----------
  // 0.1 刻みに丸めて、現在のタイル種別の最小〜最大に収める。空・非数は null（呼び出し側で現在値に戻す）
  const clampZoom = (v, min, max) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 10) / 10)) : null;
  };
  const fmtZoom = z => String(Number(z.toFixed(1))); // 11 → "11"、11.5 → "11.5"（浮動小数の誤差を出さない）
  const zoomInput = L.DomUtil.create('input', 'zoom-input');
  zoomInput.type = 'number';
  zoomInput.step = '0.1';
  zoomInput.title = 'ズーム（数値を入力して Enter）';
  zoomInput.setAttribute('aria-label', 'ズーム');
  const zoomBar = map.zoomControl.getContainer();
  zoomBar.insertBefore(zoomInput, zoomBar.querySelector('.leaflet-control-zoom-out'));
  const syncZoom = () => {
    zoomInput.min = map.getMinZoom();
    zoomInput.max = map.getMaxZoom(); // タイル種別で変わる（地理院 18 / OSM 19）
    zoomInput.value = fmtZoom(map.getZoom());
  };
  zoomInput.onchange = () => {
    const z = clampZoom(zoomInput.value, map.getMinZoom(), map.getMaxZoom());
    if (z !== null) map.setZoom(z);
    syncZoom();
  };
  // 入力中のキー・ホイール操作が地図（矢印キーで移動、ホイールでズーム）に伝わらないようにする
  ['keydown', 'dblclick', 'wheel'].forEach(t => L.DomEvent.on(zoomInput, t, L.DomEvent.stopPropagation));
  map.on('zoomend zoomlevelschange', syncZoom);
  syncZoom();

  // ---------- 状態 ----------
  const runs = []; // { name, date, km, line, latlngs, cum }（cum は addRun で付与。キャッシュには保存しない）
  const names = new Set();
  const style = { opacity: 0.15, weight: 2, color: '#ff6a2b' };
  const gradient = { on: false, to: '#2bb5ff' }; // 年でグラデーション: color（古い年）→ to（新しい年）を補間
  let privacyM = 0; // プライバシー半径（m）。始点・終点からこの距離を表示から隠す。0 で OFF
  let placeOn = false; // 始点・終点の地名表示（#place。saveSettings が読む）。ON のときだけ地理院の API へ座標を送る
  let elevFit = true; // 標高グラフの y 軸。true: そのルートの最低〜最高に合わせる（自動スケール）/ false: 0 m 始まりで上端を全ランの最高標高に固定（絶対値）（#elevFit。saveSettings が読む。renderInfo が読むためここで宣言）
  let yearMin = 0, yearMax = 0; // 日時付きランの最古年・最新年
  let yearLo = 0, yearHi = 0;   // 年フィルタで表示する範囲（両端を含む）

  let hoverDot = null; // 標高グラフのホバー位置を地図に出す点。グラフから離れる・#info を作り直す・選択解除で消す（保存しない）

  const $ = id => document.getElementById(id);

  // ---------- GPX パース ----------
  function haversineKm(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // Douglas-Peucker（緯度経度を簡易的にメートル換算して判定）
  function simplify(pts, tolM) {
    if (pts.length < 3) return pts;
    const k = Math.cos(pts[0][0] * Math.PI / 180);
    const xy = pts.map(p => [p[1] * 111320 * k, p[0] * 110540]);
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      let maxD = 0, idx = -1;
      const [x1, y1] = xy[s], [x2, y2] = xy[e];
      const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
      for (let i = s + 1; i < e; i++) {
        let t = len2 ? ((xy[i][0] - x1) * dx + (xy[i][1] - y1) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = x1 + t * dx, py = y1 + t * dy;
        const d = Math.hypot(xy[i][0] - px, xy[i][1] - py);
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > tolM && idx > 0) {
        keep[idx] = 1;
        stack.push([s, idx], [idx, e]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function parseGpx(text, name) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return null;
    const pts = [];
    let firstTime = null;
    for (const el of doc.getElementsByTagName('trkpt')) {
      const lat = parseFloat(el.getAttribute('lat'));
      const lon = parseFloat(el.getAttribute('lon'));
      if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
      if (!firstTime) {
        const t = el.getElementsByTagName('time')[0];
        if (t) firstTime = new Date(t.textContent.trim());
      }
      // 標高があれば 3 要素目に載せる（無ければ 2 要素。null を入れると Leaflet が 0 に変換するため入れない）
      const e = el.getElementsByTagName('ele')[0];
      const ele = e ? parseFloat(e.textContent) : NaN;
      pts.push(Number.isFinite(ele) ? [lat, lon, ele] : [lat, lon]);
    }
    if (pts.length < 2) return null;
    let km = 0;
    for (let i = 1; i < pts.length; i++) km += haversineKm(pts[i - 1], pts[i]);
    return { name, date: firstTime && !isNaN(firstTime) ? firstTime : null, km, latlngs: simplify(pts, 2) };
  }

  // ---------- プライバシー半径 ----------
  // 各点までの累積距離（m）
  function cumulativeM(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversineKm(pts[i - 1], pts[i]) * 1000);
    return cum;
  }

  // 始点側・終点側からそれぞれ経路に沿って m だけ除いた座標列を返す（表示用。元の latlngs は変えない）。
  // 間引き後の頂点は疎なので、境界点は区間内を線形補間してちょうど m の位置に置く
  function trimEnds(r, m) {
    const pts = r.latlngs, cum = r.cum, total = cum[cum.length - 1];
    if (m <= 0) return pts;
    if (total <= 2 * m) return [];
    const at = d => {
      let i = 1;
      while (cum[i] < d) i++;
      const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      const a = pts[i - 1], b = pts[i];
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (a.length > 2 && b.length > 2) p.push(a[2] + (b[2] - a[2]) * t); // 両隣に標高があるときだけ補間する
      return p;
    };
    const from = m, to = total - m;
    return [at(from), ...pts.filter((_, i) => cum[i] > from && cum[i] < to), at(to)];
  }

  function applyPrivacy() {
    stopAnim(); // 隠す範囲が変わると、動いている点が隠した区間に出てしまうため止める
    runs.forEach(r => r.line.setLatLngs(trimEnds(r, privacyM)));
    updateCoverage(); // 踏破は隠した後の経路で判定するため、半径が変わったら更新する
    renderInfo(); // 半径が 0 でなくなったら始点・終点の地名も隠す（0 に戻れば再表示）
  }

  // ---------- 線の色（年グラデーション） ----------
  // #rrggbb を RGB 線形補間する（t は 0〜1）。純粋関数
  const lerpColor = (a, b, t) => '#' + [1, 3, 5].map(i => {
    const x = parseInt(a.slice(i, i + 2), 16), y = parseInt(b.slice(i, i + 2), 16);
    return Math.round(x + (y - x) * t).toString(16).padStart(2, '0');
  }).join('');
  // グラデーション OFF・日時不明・年が 1 種類以下は単色（style.color）。基準はデータ全体の最古年〜最新年なので、
  // 年フィルタを動かしても各年の色は変わらない
  function runColor(r) {
    if (!gradient.on || !r.date || yearMax <= yearMin) return style.color;
    return lerpColor(style.color, gradient.to, (r.date.getFullYear() - yearMin) / (yearMax - yearMin));
  }

  // ---------- 描画 ----------
  function addRun(r) {
    r.cum = cumulativeM(r.latlngs);
    r.line = L.polyline(trimEnds(r, privacyM), {
      color: runColor(r), weight: style.weight, opacity: style.opacity,
      lineCap: 'round', lineJoin: 'round', smoothFactor: 1
    }).addTo(map);
    r.line.on('click', e => { L.DomEvent.stopPropagation(e); select(r); });
    runs.push(r);
    courseCache.clear(); // ラン一覧が変わったので、「最近行っていないルート」のコース分けは作り直す
  }

  const baseStyle = r => ({ color: runColor(r), weight: style.weight, opacity: style.opacity });

  function select(r) {
    stopAnim(); // 選択が変わる・解除されたら、前のルートの点を残さず止める
    if (selected) selected.line.setStyle(baseStyle(selected));
    selected = r;
    if (r) r.line.setStyle({ color: '#fff', weight: 4, opacity: 1 });
    refreshSimilar(); // 関連ルートの強調と #info の表示（選択解除なら強調を戻して #info を隠す）
  }

  // 関連ルートを選択のたびに探し直し、強調を付け替えて #info を描く。前回の強調は共通スタイルへ戻す（選択中のランは白のまま）
  function refreshSimilar() {
    similar.forEach(({ run }) => { if (run !== selected) run.line.setStyle(baseStyle(run)); });
    similar = selected ? findSimilar(selected) : [];
    similar.forEach(({ run }) => run.line.setStyle(SIM_STYLE).bringToFront());
    if (selected) selected.line.bringToFront(); // 選択中の白線を黄色より手前に
    renderInfo();
  }

  // ---------- 始点・終点の地名（地理院の逆ジオコーダ。API キー不要） ----------
  // 設定の「地名を表示」が ON で、プライバシー半径が 0 のときだけ、選択ルートの始点・終点の座標を送る。
  // 送る座標は小数 3 桁（約 100m）に丸める。結果はメモリ内にだけ持ち、保存しない。失敗時は何も出さない
  const GSI_REV_URL = 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress';
  const GSI_MUNI_URL = 'https://maps.gsi.go.jp/js/muni.js'; // 市区町村コード → 名前の表（JS ファイルだが実行せず、文字列として読む）
  const placeCache = new Map(); // "lat,lon"（丸め後） → Promise<地名 | null>
  let muniPromise = null;
  function loadMuni() {
    if (!muniPromise) {
      muniPromise = fetch(GSI_MUNI_URL).then(res => { if (!res.ok) throw new Error(res.status); return res.text(); }).then(text => {
        const m = new Map(); // 例: GSI.MUNI_ARRAY["13101"] = '13,東京都,13101,千代田区';（キーは北海道が先頭ゼロなし。区の前の全角空白は除く）
        for (const x of text.matchAll(/MUNI_ARRAY\["(\d+)"\]\s*=\s*'[^,']*,([^,']*),\d+,([^']*)'/g)) m.set(x[1], (x[2] + x[3]).replace(/\s/g, ''));
        return m;
      }).catch(() => { muniPromise = null; return null; }); // 失敗は次回やり直す
    }
    return muniPromise;
  }
  function lookupPlace(lat, lon) {
    const la = lat.toFixed(3), lo = lon.toFixed(3), key = `${la},${lo}`;
    if (!placeCache.has(key)) {
      const p = Promise.all([fetch(`${GSI_REV_URL}?lat=${la}&lon=${lo}`).then(res => (res.ok ? res.json() : null)), loadMuni()])
        .then(([j, muni]) => {
          const g = j && j.results; // 圏外（国外・海上）は {} が返る
          // 住所は丸める: 都道府県＋市区町村＋町名まで（末尾の「〜丁目」は除く。例: 丸の内一丁目 → 丸の内）。先頭の「東京都」は省く（例: 東京都千代田区丸の内 → 千代田区丸の内）
          return g && g.muniCd ? (((muni && muni.get(String(parseInt(g.muniCd, 10)))) || '') + (g.lv01Nm || '').replace(/[〇一二三四五六七八九十百\d０-９]+丁目$/, '')).replace(/^東京都/, '') : null;
        })
        .catch(() => null)
        .then(v => { if (!v) placeCache.delete(key); return v || null; }); // 失敗・圏外は保持せず、次回また試す
      placeCache.set(key, p);
    }
    return placeCache.get(key);
  }
  // div に選択ルートの始点・中継地点・終点の地名を入れる。選択や設定が変わった後に届いた古い応答は捨てる
  // 中継地点は経路に沿った総距離の中間点（1 か所）。始点・終点と同じ扱い（座標は約 100m に丸め、半径 0 のときだけ）
  async function showPlaces(r, div) {
    const pts = r.latlngs;
    if (!pts.length) return;
    const mid = pointAt(pts, r.cum, r.cum[r.cum.length - 1] / 2).pos;
    const names = await Promise.all([pts[0], mid, pts[pts.length - 1]].map(p => lookupPlace(p[0], p[1])));
    if (!div.isConnected || selected !== r || !placeOn || privacyM > 0) return;
    if (!names.some(Boolean)) return;
    if (names[1] && (names[1] === names[0] || names[1] === names[2])) names.splice(1, 1); // 中継が始点または終点と同じ名前なら中継を省略（始点と終点が同じ場合は畳まない）
    div.textContent = div.title = names.map(n => n || '').join(' 〜 ').trim(); // 開始 〜 中継 〜 終了（取れなかった地点は空欄）。1 行表示（CSS）で省略されても title で全文が見える
  }

  // 標高グラフのホバー位置を示す点（アニメーションと同じ最上位ペイン。クリックを塞がない）。1 個を使い回す
  function showHover(pos) {
    if (hoverDot) hoverDot.setLatLng(pos);
    else hoverDot = L.circleMarker(pos, { renderer: animRenderer, radius: 6, color: '#ff6a2b', weight: 3,
      fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(map);
  }
  function hideHover() {
    if (hoverDot) { hoverDot.remove(); hoverDot = null; }
  }

  // #info: 選択中ランの日時・距離（ファイル名は出さない）、始点・終点の地名（設定 ON のとき）と、関連ルートの見出し・一覧（見出しをクリックで開閉）。表示する文字列は textContent だけで入れる
  function renderInfo() {
    const panel = $('info'), box = $('infoBody'), simBox = $('infoSim'); // panel は固定の設定行（地名・標高グラフのチェック）を含む。作り直すのは box（日時・地名・グラフ）と simBox（関連ルート）だけ
    hideHover(); // 作り直す前のグラフ上のホバー点を残さない（消えた要素では pointerleave が来ないため）
    elevPlay = null; // 古いグラフへは描かない（グラフを出すときは renderElevation が差し替える）
    if (!selected) { panel.style.display = 'none'; return; }
    const r = selected, el = (tag, cls, text) => {
      const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
    };
    const when = d => d.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    simBox.replaceChildren();
    box.replaceChildren(el('div', 'info-head', `${r.date ? r.date.toLocaleString('ja-JP') : '(日時不明)'}\n${r.km.toFixed(2)} km`));
    if (placeOn && privacyM === 0) { // 始点・終点を隠す設定のときは、地名も取得・表示しない
      const pl = el('div', 'info-place');
      box.appendChild(pl);
      showPlaces(r, pl);
    }
    // 標高グラフ。プライバシー半径で隠した後の経路で描く。標高が無い（旧キャッシュ・標高なし GPX）・全部隠れたときは何も出さない
    const shown = trimEnds(r, privacyM), prof = elevationProfile(shown);
    if (prof.length > 1) {
      const st = elevationStats(prof), shownCum = cumulativeM(shown); // グラフの x（距離）は shown の累積距離なので、地図上の位置も同じ経路で引く
      box.append(el('div', 'info-elev-sum', `↑ 上り ${Math.round(st.up)} m ・ ↓ 下り ${Math.round(st.down)} m ・ 最高 ${Math.round(st.max)} m`),
        renderElevation(prof, km => (km == null ? hideHover() : showHover(pointAt(shown, shownCum, km * 1000).pos))));
    }
    if (similar.length) { // 関連ルートが無いときは何も出さない
      const dates = [r, ...similar.map(x => x.run)].map(x => x.date).filter(Boolean).sort((a, b) => a - b);
      const span = dates.length ? `（初回 ${fmtDate(dates[0])} 〜 最新 ${fmtDate(dates[dates.length - 1])}）` : '';
      const det = el('details', 'sim-box'), sum = el('summary', 'sim-title', `同じコースを ${similar.length + 1} 回${span}`); // 選択中のラン自身を含む
      sum.title = '一覧を開閉';
      det.open = simOpen;
      det.ontoggle = () => { simOpen = det.open; };
      const list = el('div', 'sim-list');
      similar.forEach(({ run, sim }) => {
        const b = el('button', 'sim-item', `${run.date ? when(run.date) : '(日時不明)'} ・ ${run.km.toFixed(1)} km ・ 一致 ${Math.round(sim * 100)}%`);
        b.onclick = () => select(run); // 一覧の項目をクリックでそのルートを選択（一覧は新しい選択で作り直される）
        list.appendChild(b);
      });
      det.append(sum, list);
      simBox.appendChild(det);
    }
    panel.style.display = 'block';
  }

  // ---------- 年フィルタ ----------
  // 日時不明（null）は年を判定できないので常に表示する
  const inYears = (date, lo, hi) => date == null || (date.getFullYear() >= lo && date.getFullYear() <= hi);

  // 統計は表示中のランだけで集計する
  function updateStats() {
    if (!runs.length) {
      $('statCount').textContent = '0'; $('statTotal').textContent = '/0';
      $('statKm').textContent = '0.0'; $('statSub').textContent = '未読み込み';
      return;
    }
    const shown = runs.filter(r => inYears(r.date, yearLo, yearHi));
    const total = shown.reduce((s, r) => s + r.km, 0);
    const dates = shown.map(r => r.date).filter(Boolean).sort((a, b) => a - b);
    const f = d => d.toLocaleDateString('ja-JP');
    const sub = [];
    if (dates.length) sub.push(`${f(dates[0])} 〜 ${f(dates[dates.length - 1])}`);
    $('statCount').textContent = shown.length.toLocaleString('ja-JP');
    $('statTotal').textContent = `/${runs.length.toLocaleString('ja-JP')}`; // 常に全件数を併記（100/819）
    $('statKm').textContent = total.toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    $('statSub').textContent = sub.join('\n');
  }

  // ---------- 統計パネル ----------
  // 表示中のラン（年フィルタ後）のサマリーと、累計距離の推移（折れ線）。runs・キャッシュ・localStorage には触れない。
  // ラン名など外部（GPX）由来の文字列は textContent だけで入れる（innerHTML は使わない）
  const EARTH_KM = 40075; // 地球 1 周（赤道）
  const fmtKm = v => v.toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtDate = d => d.toLocaleDateString('ja-JP');

  // 件数・合計・平均・最長・日時不明の本数・日付の最古/最新。純粋関数
  function summarize(list) {
    let total = 0, longest = null, first = null, last = null, undated = 0;
    for (const r of list) {
      total += r.km;
      if (!longest || r.km > longest.km) longest = r;
      if (!r.date) { undated++; continue; }
      if (!first || r.date < first) first = r.date;
      if (!last || r.date > last) last = r.date;
    }
    return { count: list.length, totalKm: total, avgKm: list.length ? total / list.length : 0, longest, undated, first, last };
  }

  // 日時付きのランを日付昇順に並べた [時刻(ms), 累計 km]。日時不明は除く。入力は変更しない。純粋関数
  function cumulativeSeries(list) {
    let sum = 0;
    return list.filter(r => r.date).sort((a, b) => a.date - b.date).map(r => [r.date.getTime(), sum += r.km]);
  }

  // 1・2・5 × 10^k の目盛り間隔（max を約 n 分割）。max <= 0 は 1。純粋関数
  function niceStep(max, n) {
    if (!(max > 0)) return 1;
    const raw = max / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  }

  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (name, attrs = {}, cls = '') => {
    const e = document.createElementNS(SVGNS, name);
    if (cls) e.setAttribute('class', cls);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  };
  const CH = { W: 316, H: 160, l: 38, r: 14, t: 8, b: 20 }; // グラフの viewBox と余白
  let statsGeom = null; // ホバー用: { pts, t0, span, X, Y, cross, hot }。グラフが無いとき null

  function setStatsOpen(open) {
    statsOpen = open;
    $('statsPanel').classList.toggle('show', open);
    document.body.classList.toggle('statsopen', open); // 開いている間は #showStats を隠す（CSS）
    renderStats();
  }
  $('showStats').onclick = () => setStatsOpen(true);
  $('hideStats').onclick = () => setStatsOpen(false);

  function renderStats() {
    if (!statsOpen) return; // 閉じている間は計算しない
    const list = runs.filter(r => inYears(r.date, yearLo, yearHi));
    renderSummary(summarize(list));
    renderChart(cumulativeSeries(list));
  }

  function renderSummary(s) {
    const dl = $('statsSummary');
    dl.replaceChildren();
    const add = (label, value, sub, cls) => {
      const box = document.createElement('div'); if (cls) box.className = cls;
      const dt = document.createElement('dt'); dt.textContent = label;
      const dd = document.createElement('dd'); dd.textContent = value;
      if (sub) { const sm = document.createElement('small'); sm.textContent = sub; dd.appendChild(sm); }
      box.append(dt, dd); dl.appendChild(box);
    };
    const none = s.count === 0;
    add('件数', `${s.count.toLocaleString('ja-JP')} 件`);
    add('合計距離', none ? '—' : `${fmtKm(s.totalKm)} km`, none ? '' : `地球 ${(s.totalKm / EARTH_KM).toFixed(2)} 周分`);
    add('平均距離', none ? '—' : `${fmtKm(s.avgKm)} km`);
    add('最長距離', none ? '—' : `${fmtKm(s.longest.km)} km`, none ? '' : (s.longest.date ? fmtDate(s.longest.date) : s.longest.name));
    add('期間', s.first ? `${fmtDate(s.first)} 〜 ${fmtDate(s.last)}` : '—', '', 'wide');
    if (s.undated) {
      const note = document.createElement('div'); note.className = 'note';
      note.textContent = `日時不明 ${s.undated} 本（推移のグラフには含めません）`;
      dl.appendChild(note);
    }
  }

  function renderChart(pts) {
    const box = $('statsChartBox'), svg = $('statsChart'), tip = $('statsTip');
    svg.replaceChildren(); tip.style.display = 'none'; statsGeom = null;
    box.classList.toggle('empty', pts.length < 2); // 1 点以下では推移にならない
    if (pts.length < 2) return;
    const { W, H, l, r, t, b } = CH;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0], span = (t1 - t0) || 1;
    const step = niceStep(pts[pts.length - 1][1], 4), top = Math.ceil(pts[pts.length - 1][1] / step - 1e-9) * step || 1;
    const X = ms => l + (ms - t0) / span * (W - l - r);
    const Y = v => H - b - v / top * (H - t - b);
    // y: 横のグリッドと km の目盛り
    for (let v = 0; v <= top + step / 2; v += step) {
      svg.appendChild(svgEl('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v) }, v === 0 ? 'axis' : 'grid'));
      const tx = svgEl('text', { x: l - 4, y: Y(v) + 3, 'text-anchor': 'end' }, 'tick');
      tx.textContent = v.toLocaleString('ja-JP'); svg.appendChild(tx);
    }
    // x: 年の境目（1 月 1 日）。6 本を超えたら間引く。1 年に収まるときは両端の日付
    const y0 = new Date(t0).getFullYear(), y1 = new Date(t1).getFullYear();
    let years = []; for (let y = y0 + 1; y <= y1; y++) years.push(y);
    const every = Math.ceil(years.length / 6);
    years = years.filter((_, i) => i % every === 0);
    const xlabel = (x, text, anchor) => {
      const tx = svgEl('text', { x, y: H - 5, 'text-anchor': anchor }, 'tick'); tx.textContent = text; svg.appendChild(tx);
    };
    if (years.length) years.forEach(y => {
      const x = X(new Date(y, 0, 1).getTime());
      svg.appendChild(svgEl('line', { x1: x, x2: x, y1: t, y2: H - b }, 'grid'));
      xlabel(x, String(y), 'middle');
    });
    else { xlabel(l, fmtDate(new Date(t0)), 'start'); xlabel(W - r, fmtDate(new Date(t1)), 'end'); }
    // 折れ線と塗り
    const line = pts.map(([ms, v], i) => `${i ? 'L' : 'M'}${X(ms).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    svg.appendChild(svgEl('path', { d: `${line}L${X(t1).toFixed(1)},${Y(0)}L${X(t0).toFixed(1)},${Y(0)}Z` }, 'area'));
    svg.appendChild(svgEl('path', { d: line }, 'line'));
    // ホバー: 縦のクロスヘアと点、ツールチップ（グラフ全体を当たり判定にする）
    const cross = svgEl('line', { y1: t, y2: H - b, visibility: 'hidden' }, 'cross');
    const hot = svgEl('circle', { r: 4, visibility: 'hidden' }, 'hot');
    svg.append(cross, hot);
    statsGeom = { pts, t0, span, X, Y, cross, hot };
    svg.onpointerleave = () => { cross.setAttribute('visibility', 'hidden'); hot.setAttribute('visibility', 'hidden'); tip.style.display = 'none'; };
    svg.onpointermove = e => {
      const g = statsGeom; if (!g) return;
      const rect = svg.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width * W;
      const ms = g.t0 + (px - l) / (W - l - r) * g.span;
      let lo = 0, hi = g.pts.length - 1; // 時刻が ms 以上の最初の点（二分探索）。直前の点のほうが近ければそちら
      while (lo < hi) { const mid = (lo + hi) >> 1; if (g.pts[mid][0] >= ms) hi = mid; else lo = mid + 1; }
      if (lo > 0 && ms - g.pts[lo - 1][0] < g.pts[lo][0] - ms) lo--;
      const [pt, pv] = g.pts[lo], cx = g.X(pt), cy = g.Y(pv);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
      hot.setAttribute('cx', cx); hot.setAttribute('cy', cy); hot.setAttribute('visibility', 'visible');
      tip.replaceChildren(document.createTextNode(`${fmtDate(new Date(pt))} 累計 `));
      const bold = document.createElement('b'); bold.textContent = `${fmtKm(pv)} km`; tip.appendChild(bold);
      tip.style.display = 'block';
      const sx = cx / W * rect.width, sy = cy / H * rect.height;
      // ツールチップは position: fixed（ビューポート基準）。パネルのスクロール領域に影響させない
      tip.style.left = `${rect.left + (sx + 10 + tip.offsetWidth > rect.width ? sx - 10 - tip.offsetWidth : sx + 10)}px`;
      tip.style.top = `${rect.top + Math.max(0, sy - tip.offsetHeight - 8)}px`;
    };
  }

  // ---------- ランキングパネル ----------
  // 表示中のラン（年フィルタ後）の距離・最高標高の TOP5。runs・キャッシュ・localStorage には触れない（最高標高だけ run に計算結果 peak を持つ）。
  // 最高標高は選択時の標高グラフの「最高」と同じ値（3 点平均でならした後の最大）。プライバシー半径は考慮せず元の座標で計算する（距離と同じ扱い）。
  // 日時と数値だけを出す（ラン名など外部由来の文字列は出さない）
  const RANK_N = 5;

  // valueOf(r) が有限値のものを降順（同値は元の順）で上位 n 件 [{ r, v }]。入力は変更しない。純粋関数
  function topN(list, valueOf, n) {
    return list.map(r => ({ r, v: valueOf(r) })).filter(x => Number.isFinite(x.v)).sort((a, b) => b.v - a.v).slice(0, n);
  }

  // 最高標高 m（標高が無いラン・標高の点が 2 点未満なら null）。初回だけ計算して r.peak に持つ（キャッシュには保存されない）
  function peakOf(r) {
    if (r.peak === undefined) {
      const prof = elevationProfile(r.latlngs);
      r.peak = prof.length > 1 ? elevationStats(prof).max : null;
    }
    return r.peak;
  }

  function setRankOpen(open) {
    rankOpen = open;
    $('rankPanel').classList.toggle('show', open);
    document.body.classList.toggle('rankopen', open); // 開いている間は #showStats / #showRank を隠す（CSS）
    renderRank();
  }
  $('showRank').onclick = () => setRankOpen(true);
  $('hideRank').onclick = () => setRankOpen(false);

  function renderRank() {
    if (!rankOpen) return; // 閉じている間は計算しない
    const list = runs.filter(r => inYears(r.date, yearLo, yearHi));
    fillRank($('rankDist'), topN(list, r => r.km, RANK_N), v => `${fmtKm(v)} km`, 'データがありません');
    fillRank($('rankElev'), topN(list, peakOf, RANK_N), v => `${Math.round(v).toLocaleString('ja-JP')} m`, '標高データがありません');
  }

  // 1 つのリスト（<ol>）を作り直す。項目クリックでそのルートを選択し、地図をそのルートに合わせる
  function fillRank(ol, items, fmt, emptyText) {
    ol.replaceChildren();
    if (!items.length) {
      const li = document.createElement('li'); li.className = 'rank-empty'; li.textContent = emptyText; ol.appendChild(li);
      return;
    }
    items.forEach(({ r, v }, i) => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.className = 'rank-item';
      [['rank-no', String(i + 1)],
       ['rank-date', r.date ? r.date.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '(日時不明)'],
       ['rank-val', fmt(v)]].forEach(([cls, text]) => {
        const sp = document.createElement('span'); sp.className = cls; sp.textContent = text; b.appendChild(sp);
      });
      b.onclick = () => focusRun(r);
      li.appendChild(b); ol.appendChild(li);
    });
  }

  // そのランを選択し、地図をそのランの範囲に合わせる（ランキング・最近行っていないルートの項目クリック）
  function focusRun(r) {
    select(r);
    const bd = r.line.getBounds();
    if (bd.isValid()) map.fitBounds(bd, { padding: [30, 30] }); // プライバシー半径で全部隠れたランは範囲が無いので動かさない
  }

  // ---------- 最近行っていないルート ----------
  // 表示中のラン（年フィルタ後）を「同じコース」にまとめ、ご無沙汰のコースほど出やすい重み付きランダムで OLD_N 件を抽選して出す（古い順の固定リストだと毎回同じ顔ぶれになるため）。表示だけの機能で、runs・キャッシュ・localStorage には触れない。
  // 重み = (経過日数 + 1) × √走った回数（回数をそのまま掛けると、何百回も走った自宅周回が支配的になるため平方根で抑える）。引き直すのは「↻ 別の候補」のときだけ（開閉では前回の抽選を保つ。初回の表示だけは自動で抽選する）。
  // 「最近」の基準は今日ではなく表示中のランの最新日時（過去データを眺める用途でも全部が古く見えないように）。
  // 一致の判定は関連ルートと同じ（元の座標の署名 r.sig・一致率 SIM_MIN。プライバシー半径とは無関係）。日時と数値だけを出す（ラン名など外部由来の文字列は出さない）
  // 基準日から recentDays 日以内のコースは抽選しない（設定パネルの #oldDays で変更。既定 90 日）。対象が OLD_N 件に満たないときだけ、直近のうち古いものから補う。
  // コースへのまとめ方は和集合署名（groupCourses 参照）。結果は年フィルタの範囲ごとに courseCache に持つ
  const OLD_N = 5;
  const BOX_MARGIN = 0.002; // 外接矩形の余白（度。約 200m）。署名のマスの 3×3 近傍（約 100m）より広く取る
  const DAY_MS = 86400000;

  // ランの外接矩形 [南, 西, 北, 東]（度）。重ならない 2 本は一致率が SIM_MIN に届かないので、署名の比較を省くための前処理。r.box にキャッシュ
  function boxOf(r) {
    if (!r.box) {
      let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
      for (const p of r.latlngs) { if (p[0] < s) s = p[0]; if (p[0] > n) n = p[0]; if (p[1] < w) w = p[1]; if (p[1] > e) e = p[1]; }
      r.box = [s, w, n, e];
    }
    return r.box;
  }
  const boxesNear = (a, b) => a[0] - BOX_MARGIN <= b[2] && b[0] - BOX_MARGIN <= a[2] && a[1] - BOX_MARGIN <= b[3] && b[1] - BOX_MARGIN <= a[3];

  // list を同じコースにまとめる。[{ lead, count, last, sig, box }]（lead: 代表＝最新のラン、count: 走った回数、last: 日時付きの最新の Date。日時付きが無ければ null、
  // sig: メンバー全員のマスの和集合、box: メンバー全員の外接矩形の和）。
  // 貪欲法（和集合署名）: 日時の新しい順（日時不明は最後）に走査し、既存コースの和集合 sig にランのマスの SIM_MIN 以上が含まれ（片方向。外接矩形も近い）、
  // かつランの署名サイズが代表の 1/COURSE_SIZE_RATIO〜COURSE_SIZE_RATIO 倍なら仲間に入れて sig・box を広げ、無ければ新コースの代表にする。
  // 代表だけと比べる方式だと、コースの形が少しずつ変わったときに古いランが代表と一致せず別コースに割れる（それを防ぐ）。
  // 片方向にすると「長いコースの一部だけのラン」も含まれてしまうので、署名サイズ比で弾く（現行の双方向判定の代わり）。入力は変更しない
  const COURSE_SIZE_RATIO = 2;
  function groupCourses(list) {
    const sorted = [...list].sort((x, y) => (y.date || 0) - (x.date || 0));
    const courses = [];
    sorted.forEach(r => {
      const a = sigOf(r), box = boxOf(r);
      const c = courses.find(c => {
        if (!boxesNear(box, c.box)) return false;
        const lead = sigOf(c.lead).size;
        if (a.size * COURSE_SIZE_RATIO < lead || a.size > lead * COURSE_SIZE_RATIO) return false;
        return coverFrac(a, c.sig, SIM_MIN) >= SIM_MIN;
      });
      if (c) {
        c.count++;
        a.forEach(k => c.sig.add(k));
        c.box = [Math.min(c.box[0], box[0]), Math.min(c.box[1], box[1]), Math.max(c.box[2], box[2]), Math.max(c.box[3], box[3])];
      } else courses.push({ lead: r, count: 1, last: r.date || null, sig: new Set(a), box: [...box] }); // sig は r.sig（関連ルートのキャッシュ）を壊さないようコピーする
    });
    return courses;
  }

  // 経過日数 → 「N 日前」/「N か月前」/「N.N 年前」。純粋関数
  function agoLabel(days) {
    if (days < 60) return `${Math.floor(days)} 日前`;
    if (days < 730) return `${Math.floor(days / 30.4)} か月前`;
    return `${(days / 365.25).toFixed(1)} 年前`;
  }

  // 重み付きの非復元抽選で items から最大 n 件を選ぶ（指数分布の乱数 -ln(U)/w が小さい順。重いほど選ばれやすい）。rnd は [0,1) の乱数（テスト用に差し替え可）。
  // 重みが正でないものは選ばない。入力は変更しない。純粋関数（rnd を除く）
  function weightedSample(items, weightOf, n, rnd = Math.random) {
    return items.map(it => ({ it, w: weightOf(it) })).filter(x => x.w > 0)
      .map(x => ({ it: x.it, key: -Math.log(1 - rnd()) / x.w }))
      .sort((a, b) => a.key - b.key).slice(0, n).map(x => x.it);
  }

  function setOldOpen(open) {
    oldOpen = open;
    $('oldPanel').classList.toggle('show', open);
    document.body.classList.toggle('oldopen', open); // 開いている間は 3 つのボタンを隠す（CSS）
    renderOld();
  }
  $('showOld').onclick = () => setOldOpen(true);
  $('hideOld').onclick = () => setOldOpen(false);
  $('oldReroll').onclick = () => renderOld(true);

  // reroll が true なら引き直す（直前に出したコースは、残りが足りる限り除いて、同じ顔ぶれが続かないようにする）。
  // false（年フィルタの追随など）は、前回の抽選のうち今も代表が残っているコースを据え置き、足りない分だけ補う（つまみを動かすたびに入れ替わらないように）
  function renderOld(reroll = false) {
    if (!oldOpen) return; // 閉じている間は計算しない
    const ol = $('oldList'), base = $('oldBase');
    ol.replaceChildren();
    const list = runs.filter(r => inYears(r.date, yearLo, yearHi));
    const dated = list.filter(r => r.date);
    if (!dated.length) {
      base.textContent = ''; oldPick = null;
      const li = document.createElement('li'); li.className = 'rank-empty'; li.textContent = 'データがありません'; ol.appendChild(li);
      return;
    }
    const ref = Math.max(...dated.map(r => r.date.getTime())); // 基準日＝表示中のランの最新日時
    base.textContent = `基準: 最新ラン ${fmtDate(new Date(ref))}`;
    const cacheKey = `${yearLo}:${yearHi}`; // list は年フィルタの範囲だけで決まる。runs が変わる addRun・クリアで courseCache ごと破棄する
    if (!courseCache.has(cacheKey)) courseCache.set(cacheKey, groupCourses(list).filter(c => c.last));
    const all = courseCache.get(cacheKey);
    // 直近 recentDays 日以内のコースは抽選から外す（最近走ったコースを出さない）。対象が OLD_N 件に満たなければ、直近のうち古いものから足りない分だけ補う
    const ageOf = c => (ref - c.last.getTime()) / DAY_MS;
    const courses = all.filter(c => ageOf(c) >= recentDays);
    if (courses.length < OLD_N) courses.push(...all.filter(c => ageOf(c) < recentDays).sort((x, y) => x.last - y.last).slice(0, OLD_N - courses.length));
    const weightOf = c => (ageOf(c) + 1) * Math.sqrt(c.count);
    const prev = oldPick || [];
    let picks = reroll ? [] : prev.map(lead => courses.find(c => c.lead === lead)).filter(Boolean);
    const taken = new Set(picks.map(c => c.lead));
    let pool = courses.filter(c => !taken.has(c.lead));
    if (reroll) { const rest = pool.filter(c => !prev.includes(c.lead)); if (rest.length >= OLD_N) pool = rest; }
    picks = picks.concat(weightedSample(pool, weightOf, OLD_N - picks.length));
    oldPick = picks.map(c => c.lead);
    picks.sort((x, y) => x.last - y.last).forEach(c => { // 表示は古い順
      const li = document.createElement('li'), b = document.createElement('button');
      b.className = 'rank-item';
      [['rank-date', fmtDate(c.last)],
       ['rank-sub', `${c.count} 回 ・ ${fmtKm(c.lead.km)} km`],
       ['rank-val', agoLabel((ref - c.last.getTime()) / DAY_MS)]].forEach(([cls, text]) => {
        const sp = document.createElement('span'); sp.className = cls; sp.textContent = text; b.appendChild(sp);
      });
      b.onclick = () => focusRun(c.lead);
      li.appendChild(b); ol.appendChild(li);
    });
  }

  // ---------- 標高グラフ（#info 内。選択ルート 1 本） ----------
  // 座標列（[lat, lon, ele?]）→ 等間隔の [距離 km, 標高 m]。標高の無い点は除く。標高のある点が 2 点未満なら空。
  // 間引き後の頂点は疎で間隔が不揃いなので、一定距離ごとにリサンプルしてから 3 点平均でならす（GPS の標高はぶれやすい）。純粋関数
  function elevationProfile(pts) {
    const cum = cumulativeM(pts), s = [];
    pts.forEach((p, i) => { if (p.length > 2 && Number.isFinite(p[2])) s.push([cum[i] / 1000, p[2]]); });
    if (s.length < 2) return [];
    const x0 = s[0][0], x1 = s[s.length - 1][0], len = x1 - x0;
    if (!(len > 0)) return [];
    const step = Math.max(0.02, len / 400), n = Math.ceil(len / step), raw = [];
    let j = 1;
    for (let k = 0; k <= n; k++) {
      const x = Math.min(x0 + k * step, x1);
      while (j < s.length - 1 && s[j][0] < x) j++;
      const [xa, ya] = s[j - 1], [xb, yb] = s[j];
      const t = Math.max(0, Math.min(1, (x - xa) / ((xb - xa) || 1)));
      raw.push([x, ya + (yb - ya) * t]);
    }
    return raw.map(([x], i) => [x, (raw[Math.max(0, i - 1)][1] + raw[i][1] + raw[Math.min(raw.length - 1, i + 1)][1]) / 3]);
  }

  // 上り・下りの合計 m と最高 m。3m 未満の上下動は数えない（しきい値つき）。純粋関数
  function elevationStats(prof) {
    let up = 0, down = 0, ref = prof[0][1], max = ref;
    for (const [, y] of prof) {
      if (y > max) max = y;
      if (y - ref >= 3) { up += y - ref; ref = y; }
      else if (ref - y >= 3) { down += ref - y; ref = y; }
    }
    return { up, down, max };
  }

  // 標高グラフの y 軸の範囲 { bottom, top, step }。zero が true なら 0 m 始まりで、上端は allMax（全ランの最高標高）と hi の大きいほうに固定する
  // （どのルートでも同じスケールで高低差を比べられる。海面下の点があれば下端をその分だけ下げる）。zero が false なら lo〜hi に合わせる。純粋関数
  function elevScale(lo, hi, zero, allMax = -Infinity) {
    const base = zero ? Math.min(0, lo) : lo, peak = zero ? Math.max(hi, allMax) : hi;
    const step = niceStep(Math.max(peak - base, 10), 3), bottom = Math.floor(base / step) * step;
    return { bottom, top: Math.max(Math.ceil(peak / step) * step, bottom + step), step };
  }

  // 読み込み済み全ランの最高標高 m（生の座標の 3 要素目。標高がまったく無ければ -Infinity）。0 m 基準の上端固定に使う
  function maxEle() {
    let m = -Infinity;
    for (const r of runs) for (const p of r.latlngs) if (p.length > 2 && p[2] > m) m = p[2];
    return m;
  }

  const EL = { W: 480, H: 96, l: 34, r: 8, t: 6, b: 16 }; // 標高グラフの viewBox と余白
  // onHover(km): ホバー中の距離 km（グラフから離れたら null）。地図上の位置の表示は呼び出し側が行う
  function renderElevation(prof, onHover) {
    const { W, H, l, r, t, b } = EL, svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}` }, 'info-elev');
    const xs = prof[0][0], xe = prof[prof.length - 1][0];
    let lo = Infinity, hi = -Infinity;
    prof.forEach(p => { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; });
    const { bottom, top, step } = elevScale(lo, hi, !elevFit, elevFit ? -Infinity : maxEle());
    const X = v => l + (v - xs) / ((xe - xs) || 1) * (W - l - r);
    const Y = v => H - b - (v - bottom) / (top - bottom) * (H - t - b);
    const text = (x, y, anchor, s, cls = 'tick') => {
      const e = svgEl('text', { x, y, 'text-anchor': anchor }, cls); e.textContent = s; svg.appendChild(e); return e;
    };
    for (let v = bottom; v <= top + step / 2; v += step) { // y: 標高 m の目盛り（下端が軸）
      svg.appendChild(svgEl('line', { x1: l, x2: W - r, y1: Y(v), y2: Y(v) }, v === bottom ? 'axis' : 'grid'));
      text(l - 4, Y(v) + 3, 'end', v.toLocaleString('ja-JP'));
    }
    const xstep = niceStep(xe - xs, 4); // x: 距離 km の目盛り（スタート位置の 0 は左端に置く）
    for (let v = Math.ceil(xs / xstep) * xstep; v <= xe + 1e-9; v += xstep) text(X(v), H - 3, 'middle', `${+v.toFixed(2)}${v + xstep > xe ? ' km' : ''}`);
    const line = prof.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join('');
    svg.appendChild(svgEl('path', { d: `${line}L${X(xe).toFixed(1)},${Y(bottom)}L${X(xs).toFixed(1)},${Y(bottom)}Z` }, 'area'));
    svg.appendChild(svgEl('path', { d: line }, 'line'));
    // 再生位置（アニメーション中）: 縦線と点。startAnim の tick が elevPlay(km) で動かす。ホバーのクロスヘアより下に重ねる
    const pLine = svgEl('line', { y1: t, y2: H - b, visibility: 'hidden' }, 'play-line');
    const pDot = svgEl('circle', { r: 4, visibility: 'hidden' }, 'play-dot');
    svg.append(pLine, pDot);
    elevPlay = km => {
      const v = km == null ? 'hidden' : 'visible';
      pLine.setAttribute('visibility', v); pDot.setAttribute('visibility', v);
      if (km == null) return;
      const f = (Math.max(xs, Math.min(xe, km)) - xs) / ((xe - xs) || 1) * (prof.length - 1), i = Math.min(prof.length - 2, Math.floor(f)); // 等間隔の点の間を線形補間
      const y = prof[i][1] + (prof[i + 1][1] - prof[i][1]) * (f - i), cx = X(xs + f / (prof.length - 1) * (xe - xs));
      pLine.setAttribute('x1', cx); pLine.setAttribute('x2', cx); pDot.setAttribute('cx', cx); pDot.setAttribute('cy', Y(y));
    };
    // ホバー: クロスヘアと点、右上に「距離・標高」を出す（追加の DOM は持たず SVG の中で完結させる）
    const cross = svgEl('line', { y1: t, y2: H - b, visibility: 'hidden' }, 'cross');
    const hot = svgEl('circle', { r: 4, visibility: 'hidden' }, 'hot');
    svg.append(cross, hot);
    const readout = text(W - r, t + 9, 'end', '', 'readout');
    svg.onpointerleave = () => { cross.setAttribute('visibility', 'hidden'); hot.setAttribute('visibility', 'hidden'); readout.textContent = ''; onHover(null); };
    svg.onpointermove = e => {
      const rect = svg.getBoundingClientRect();
      const x = xs + ((e.clientX - rect.left) / rect.width * W - l) / (W - l - r) * (xe - xs);
      const i = Math.max(0, Math.min(prof.length - 1, Math.round((x - xs) / ((xe - xs) / (prof.length - 1)))));
      const cx = X(prof[i][0]);
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
      hot.setAttribute('cx', cx); hot.setAttribute('cy', Y(prof[i][1])); hot.setAttribute('visibility', 'visible');
      readout.textContent = `${prof[i][0].toFixed(2)} km ・ ${Math.round(prof[i][1])} m`;
      onHover(prof[i][0]);
    };
    return svg;
  }

  // 範囲外の線は地図から外す（クリックもされない）。runs・キャッシュは変えない。差のあるものだけ出し入れする
  function applyYearFilter() {
    stopAnim(); // 表示するランが変わるため止める
    runs.forEach(r => {
      const v = inYears(r.date, yearLo, yearHi);
      if (v !== map.hasLayer(r.line)) { if (v) r.line.addTo(map); else r.line.remove(); }
    });
    if (selected && !map.hasLayer(selected.line)) select(null);
    else if (selected) refreshSimilar(); // 表示中のランが変わったので、関連ルートの一覧と強調も探し直す
    updateStats();
    renderStats(); // 統計パネルが開いていれば追随（読み込み・クリアも refreshYears 経由でここに来る）
    renderRank(); // ランキングパネルも同様に追随
    renderOld(); // 最近行っていないルートのパネルも同様に追随
    updateCoverage(); // 表示中のランが変わったので踏破エリアも更新（読み込み・クリアも refreshYears 経由でここに来る）
  }

  // つまみ・ラベル・塗りを yearLo/yearHi に合わせる
  function syncYearUI() {
    $('yLo').value = yearLo; $('yHi').value = yearHi;
    const span = (yearMax - yearMin) || 1;
    $('yearSlider').style.setProperty('--lo', (yearLo - yearMin) / span);
    $('yearSlider').style.setProperty('--hi', (yearHi - yearMin) / span);
    // 2 本が同じ位置に重なっても掴めるよう、左つまみが中央より右なら左を、そうでなければ右を手前にする
    $('yLo').style.zIndex = yearLo > (yearMin + yearMax) / 2 ? 2 : 1;
    $('yHi').style.zIndex = yearLo > (yearMin + yearMax) / 2 ? 1 : 2;
  }

  // 読み込み・クリアのたびに、年の範囲を再計算して全範囲へリセットする（古い絞り込みを残さない）
  function refreshYears() {
    const years = runs.filter(r => r.date).map(r => r.date.getFullYear());
    yearMin = years.length ? Math.min(...years) : 0;
    yearMax = years.length ? Math.max(...years) : 0;
    yearLo = yearMin; yearHi = yearMax;
    if (gradient.on) applyStyle(); // 色の基準（最古〜最新年）が変わるので塗り直す
    ['yLo', 'yHi'].forEach(id => { $(id).min = yearMin; $(id).max = yearMax; });
    $('yearBar').classList.toggle('show', yearMax > yearMin); // 年が 1 種類以下なら絞る意味がない
    syncYearUI();
    applyYearFilter();
  }

  // 地図に出ているルート全体へフィットする（年フィルタで外れた線は含めない）
  function fitAll() {
    if (!runs.length) return;
    const b = L.latLngBounds([]);
    runs.forEach(r => {
      if (!map.hasLayer(r.line)) return;
      const lb = r.line.getBounds(); if (lb.isValid()) b.extend(lb); // 全体が隠れた線は無視
    });
    if (b.isValid()) map.fitBounds(b, { padding: [30, 30] });
  }

  function applyStyle() {
    const sim = new Set(similar.map(x => x.run)); // 関連ルートの強調は共通スタイルで上書きしない
    runs.forEach(r => { if (r !== selected && !sim.has(r)) r.line.setStyle(baseStyle(r)); });
    $('opv').textContent = style.opacity.toFixed(2);
    $('wv').textContent = style.weight;
  }

  // ---------- 踏破エリア ----------
  // 走ったマス（緯度経度の格子）を塗りつぶし、踏破数と面積を出す。マスは約 5km 四方（DLON は東京付近で 5km になる値。
  // 緯度が上がると東西幅は狭まる）。対象は表示中のラン（年フィルタ後）で、始点・終点を隠した後の経路（プライバシー半径）で判定する。
  // 5km のマスは粗いので、半径が小さいと自宅のマスは塗られる（隠すのは表示する線だけ、という方針の範囲内）
  const COVER_DLAT = 0.045, COVER_DLON = 0.055, COVER_STEP_KM = 1;
  const CELL_OFF = 1e6, CELL_K = 4194304; // マスの数値キー (iy + OFF) * K + (ix + OFF)。インデックスが負でも一意（安全整数の範囲内）
  const cellKey = (iy, ix) => (iy + CELL_OFF) * CELL_K + (ix + CELL_OFF);

  // 経路 pts が通るマスの集合（数値キー）。純粋関数。間引き（Douglas-Peucker）で直線区間が長くなり、頂点だけではマスを
  // 取りこぼすため、各区間を stepKm 以下の間隔で線形補間して標本点を取る
  function pathCells(pts, dLat, dLon, stepKm) {
    const set = new Set();
    if (!pts.length) return set;
    const add = (lat, lon) => set.add(cellKey(Math.floor(lat / dLat), Math.floor(lon / dLon)));
    add(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(haversineKm(a, b) / stepKm));
      for (let k = 1; k <= n; k++) add(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
    }
    return set;
  }

  // 線の下・タイルの上の専用ペイン（z-index はタイル 200 と線 400 の間）と専用 Canvas。線のクリックを塞がない
  map.createPane('coverPane').style.zIndex = 350;
  const coverRenderer = L.canvas({ pane: 'coverPane', padding: 0.1 });
  let coverOn = false;    // 踏破エリアを表示するか（#cover。saveSettings が読む）
  let coverHeatOn = false; // ヒートマップ表示か（#coverHeat。saveSettings が読む）。ON のときだけマスを通過ラン数で段階分けして濃淡を付ける
  let coverLayer = null;  // 段階ごとの複数ポリゴン（L.layerGroup。ヒートマップ OFF なら段階 1 の 1 本だけ）。OFF・対象なしのときは null
  const COVER_LEVELS = 6; // ヒートマップの段階数。濃さ = 設定の濃さ × 段階（1〜6。塗りは上限 0.9）
  const coverStyle = { color: '#3ddc97', opacity: 0.09 }; // マスの色と塗りの濃さ（saveSettings が読む。初期値は DEFAULTS と同じ）
  // 枠線の濃さは塗りの 2 倍（上限 1）。既定（0.09）で枠 0.18。level はヒートマップの段階（1〜COVER_LEVELS。OFF のときは常に 1）で、
  // 設定の濃さは最も薄い段階（1）の値になり、段階が上がるほど倍々ではなく線形に濃くなる。色・濃さの変更は描画済みのポリゴンへの setStyle だけで済み、マスの再計算は要らない
  const coverPolyStyle = (level = 1) => {
    const fill = Math.min(0.9, coverStyle.opacity * level);
    return { color: coverStyle.color, fillColor: coverStyle.color, fillOpacity: fill, opacity: Math.min(1, fill * 2) };
  };
  const restyleCover = () => { if (coverLayer) coverLayer.eachLayer(p => p.setStyle(coverPolyStyle(p.options.level))); };

  function updateCoverage() {
    if (coverLayer) { coverLayer.remove(); coverLayer = null; }
    if (!coverOn) return; // OFF の間は計算しない
    const all = new Map(); // マスのキー → 通過したラン数（1 本のランは同じマスで 1 回と数える）
    runs.forEach(r => {
      if (!map.hasLayer(r.line)) return; // 年フィルタで外れたランは数えない
      // ランごとのマス集合は、プライバシー半径が変わったときだけ作り直す（IndexedDB には保存しない）
      if (!r.cov || r.cov.m !== privacyM) r.cov = { m: privacyM, set: pathCells(trimEnds(r, privacyM), COVER_DLAT, COVER_DLON, COVER_STEP_KM) };
      r.cov.set.forEach(k => all.set(k, (all.get(k) || 0) + 1));
    });
    // ヒートマップは通過ラン数の対数で段階分けする（自宅付近のように極端に多いマスに、他が全部薄くなるのを防ぐ）。最多 1 本なら全マス段階 1
    let max = 1;
    all.forEach(c => { if (c > max) max = c; });
    const levelOf = c => coverHeatOn && max > 1 ? 1 + Math.floor(Math.log(c) / Math.log(max) * (COVER_LEVELS - 1)) : 1;
    const byLevel = Array.from({ length: COVER_LEVELS + 1 }, () => []); // 添字 = 段階（0 は使わない）
    all.forEach((c, k) => {
      const iy = Math.floor(k / CELL_K) - CELL_OFF, ix = k % CELL_K - CELL_OFF;
      const s = iy * COVER_DLAT, w = ix * COVER_DLON, n = s + COVER_DLAT, e = w + COVER_DLON;
      byLevel[levelOf(c)].push([[[s, w], [s, e], [n, e], [n, w]]]); // 深さ 3 の配列＝複数ポリゴン（深さ 2 だと 2 つ目以降が穴になる）
    });
    const layers = [];
    byLevel.forEach((polys, level) => {
      if (polys.length) layers.push(L.polygon(polys, { renderer: coverRenderer, interactive: false, weight: 1, level, ...coverPolyStyle(level) }));
    });
    if (layers.length) coverLayer = L.layerGroup(layers).addTo(map);
  }

  // ---------- 関連ルートの検出 ----------
  // 選択したランと同じコース（往復・逆走も同じ扱い）のランを、表示中のランから探す。踏破エリアの pathCells を細かい格子（約 100m）で再利用する。
  // 署名 r.sig は元の座標（プライバシー半径とは無関係）で作り、r にキャッシュする（座標は変わらないので無効化不要。putAll は明示フィールドだけ保存するので IndexedDB には入らない）
  const SIG_DLAT = 0.0009, SIG_DLON = 0.0011, SIG_STEP_KM = 0.05; // 約 100m のマス、50m 間隔で補間
  const SIM_MIN = 0.8; // 一致率のしきい値（目安。実データで調整）

  // a のマスのうち、b のマスの 3×3 近傍に入るものの割合（GPS のずれでマス境界をまたぐ分を吸収する）。純粋関数。a が空なら 0
  // min を渡すと、外れが増えて割合が min に届かないと分かった時点で 0 を返して打ち切る（一致しないペアの比較を早く終わらせる。min 以上なら正確な値）
  function coverFrac(a, b, min = 0) {
    if (!a.size) return 0;
    const maxMiss = a.size * (1 - min) + 1e-9; // 浮動小数の誤差で、ちょうど min のものを打ち切らないための余裕
    let hit = 0, miss = 0;
    for (const k of a) {
      const iy = Math.floor(k / CELL_K) - CELL_OFF, ix = k % CELL_K - CELL_OFF;
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (b.has(cellKey(iy + dy, ix + dx))) { found = true; break; }
      }
      if (found) hit++;
      else if (++miss > maxMiss) return 0;
    }
    return hit / a.size;
  }

  // 一致率: 双方向の被覆率の小さいほう。片方が他方の一部（短い往復など）なら低くなる。純粋関数
  const similarity = (a, b) => Math.min(coverFrac(a, b), coverFrac(b, a));

  const sigOf = r => r.sig || (r.sig = pathCells(r.latlngs, SIG_DLAT, SIG_DLON, SIG_STEP_KM));

  // 表示中の他のランから、一致率が SIM_MIN 以上のものを [{ run, sim }]（日時の新しい順。日時不明は最後、同じ日時なら一致率の高い順）で返す
  function findSimilar(sel) {
    const a = sigOf(sel), out = [];
    runs.forEach(r => {
      if (r === sel || !map.hasLayer(r.line)) return; // 年フィルタで外れたランは数えない
      const b = sigOf(r), f = coverFrac(a, b);
      if (f < SIM_MIN) return; // 片方向で足りなければ逆向きは計算しない
      const sim = Math.min(f, coverFrac(b, a));
      if (sim >= SIM_MIN) out.push({ run: r, sim });
    });
    return out.sort((x, y) => (y.run.date || 0) - (x.run.date || 0) || y.sim - x.sim); // 日時の新しい順（日時不明は最後）。同じ日時なら一致率の高い順
  }

  // ---------- 選択ルートのアニメーション ----------
  // クリックで選択したラン（selected）1 本の開始点→終了点へ点を動かす。通過済みの部分は強調して描く。
  // 保存しているのは座標と開始日時だけ（各点の時刻は無い）ので、実際のペースは再現できない。
  // 経路に沿った距離で進め、ルートの長さによらず ANIM_MS で終点に着く。
  // 動かす経路は表示中の線（プライバシー半径で始点・終点を切り取った後）に合わせる。隠した区間には点を出さない
  const ANIM_MS = 12000, ANIM_HOLD_MS = 800;

  // 累積距離 cum の経路 pts 上で、始点から距離 d（m）進んだ位置。
  // n は「完全に通り過ぎた頂点の数」で、通過済みの線は pts.slice(0, n) に pos を足したもの。純粋関数
  function pointAt(pts, cum, d) {
    const last = pts.length - 1;
    if (d >= cum[last]) return { pos: pts[last], n: last };
    let lo = 1, hi = last; // cum[i] > d となる最小の i（二分探索）
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] > d) hi = mid; else lo = mid + 1; }
    const t = (d - cum[lo - 1]) / ((cum[lo] - cum[lo - 1]) || 1);
    const a = pts[lo - 1], b = pts[lo];
    return { pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], n: lo };
  }

  // ボタンの文言・説明を更新する
  function syncAnimButton() {
    animButton.textContent = anim ? '■ Stop' : '▶ Play';
    animButton.title = anim ? 'アニメーションを止めて元に戻す' : '選択したルートの開始点から終了点へ点を動かす';
  }

  // 止めて点と強調線を消す。選択の変更と、表示を変える操作（プライバシー半径・年フィルタ・クリア）からも呼ぶ（動いていなければ何もしない）
  function stopAnim() {
    if (!anim) return;
    cancelAnimationFrame(anim.raf);
    anim.trail.remove(); anim.dot.remove();
    anim = null;
    if (elevPlay) elevPlay(null); // 標高グラフの再生位置も消す
    syncAnimButton();
  }

  function startAnim() {
    stopAnim();
    if (!selected || !map.hasLayer(selected.line)) return;
    const pts = trimEnds(selected, privacyM);
    if (pts.length < 2) return;
    const cum = cumulativeM(pts), color = runColor(selected);
    anim = {
      pts, cum,
      trail: L.polyline([], { renderer: animRenderer, color, weight: style.weight + 2, opacity: 1,
        lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(map),
      dot: L.circleMarker(pts[0], { renderer: animRenderer, radius: 6, color, weight: 3,
        fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(map),
      speed: Math.max(1, cum[cum.length - 1]) / ANIM_MS, t0: performance.now(), raf: 0
    };
    const tick = now => {
      if (!anim) return;
      const elapsed = now - anim.t0, { pos, n } = pointAt(anim.pts, anim.cum, elapsed * anim.speed);
      anim.trail.setLatLngs(anim.pts.slice(0, n).concat([pos]));
      anim.dot.setLatLng(pos);
      if (elevPlay) elevPlay(Math.min(elapsed * anim.speed, anim.cum[anim.cum.length - 1]) / 1000); // 標高グラフの x は同じ経路（trimEnds 後）の累積距離 km
      if (elapsed >= ANIM_MS + ANIM_HOLD_MS) stopAnim(); // 到着後に少し見せてから元に戻す
      else anim.raf = requestAnimationFrame(tick);
    };
    anim.raf = requestAnimationFrame(tick);
    syncAnimButton();
  }

  // ---------- 読み込み ----------
  // ロード中表示（進捗バー付き）。total が 0 のときは不定表示
  function showLoading(text, done = 0, total = 0) {
    $('loading').classList.add('show');
    $('loadText').textContent = total ? `${text} ${done} / ${total}` : text;
    if (total) { $('loadBar').max = total; $('loadBar').value = done; }
    else $('loadBar').removeAttribute('value');
  }
  function hideLoading() { $('loading').classList.remove('show'); }

  // 重い同期処理の合間にブラウザへ制御を返し、表示を更新させる（約 40ms ごと）
  let lastYield = 0;
  async function yieldIfNeeded(force = false) {
    const now = performance.now();
    if (force || now - lastYield > 40) {
      await new Promise(r => setTimeout(r, 0));
      lastYield = performance.now();
    }
  }

  // 描画（読み込みとキャッシュ読み込みで共有）。進捗を表示しながら 1 本ずつ追加する
  async function drawRuns(list) {
    for (let i = 0; i < list.length; i++) {
      showLoading('地図に描画中', i + 1, list.length);
      names.add(list[i].name);
      addRun(list[i]);
      await yieldIfNeeded();
    }
  }

  // ---------- キャッシュ（IndexedDB） ----------
  // 解析済みの経路だけを保存する（元の GPX/zip は保存しない。標高は latlngs の 3 要素目として入る。旧キャッシュには無い）。
  // キー 'runs' = 全ランの経路、'meta' = 件数と保存日時（起動時の表示を軽くするため分離）
  const DB_NAME = 'gpxoverlay', STORE = 'cache';

  function idbRun(mode, work) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction(STORE, mode);
          const req = work(tx.objectStore(STORE));
          tx.oncomplete = () => { db.close(); resolve(req.result); };
          tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
        } catch (err) { // put のクローン失敗などで同期的に投げられた場合も、待たされ続けないようにする
          db.close(); reject(err);
        }
      };
    });
  }

  // IndexedDB が使えない / 失敗したときは null を返し、通常の読み込みを妨げない
  async function cacheOp(mode, work) {
    try { return await idbRun(mode, work); }
    catch (err) { console.warn('キャッシュ操作に失敗しました', err); return null; }
  }

  function putAll(s) {
    const savedAt = Date.now();
    const data = runs.map(r => ({ name: r.name, date: r.date ? r.date.getTime() : null, km: r.km, latlngs: r.latlngs }));
    s.put({ savedAt, count: data.length }, 'meta');
    return s.put({ savedAt, runs: data }, 'runs');
  }

  function deleteAll(s) { s.delete('meta'); return s.delete('runs'); }

  // キャッシュの有無に応じて、選択画面の項目とパネルのボタンを更新する
  async function refreshCacheUI() {
    const meta = await cacheOp('readonly', s => s.get('meta'));
    $('cacheBox').classList.toggle('show', !!meta);
    $('cacheDelPanel').disabled = !meta;
    if (meta) $('cacheInfo').textContent =
      `キャッシュ: ${meta.count} 件（${new Date(meta.savedAt).toLocaleString('ja-JP')} 保存）`;
  }

  async function loadCache() {
    showLoading('キャッシュを読み込み中…');
    await yieldIfNeeded(true);
    try {
      const data = await cacheOp('readonly', s => s.get('runs'));
      if (!data) throw new Error('キャッシュを取得できませんでした');
      const list = data.runs.filter(r => !names.has(r.name))
        .map(r => ({ ...r, date: r.date == null ? null : new Date(r.date) }));
      await drawRuns(list);
      refreshYears();
      if (list.length) map.fitBounds(AREA_KANTO); // 読み込み後は関東へ（全ルートへは「ルート」ボタン）
      drop.classList.toggle('hidden', runs.length > 0);
    } catch (err) {
      console.error(err);
      $('statSub').textContent = `キャッシュの読み込みに失敗しました: ${err.message}`;
    } finally {
      hideLoading();
    }
  }

  async function loadFiles(fileList) {
    const files = [...fileList];
    showLoading('ファイルを展開中…');
    await yieldIfNeeded(true);
    try {
      // 1. 対象エントリを集める（同名は重複として除外）
      const items = [];
      const seen = new Set(names);
      const push = (name, read) => {
        const base = name.split('/').pop();
        if (seen.has(base)) return;
        seen.add(base);
        items.push({ base, read });
      };
      for (const f of files) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.zip')) {
          const zip = await JSZip.loadAsync(f);
          Object.values(zip.files)
            .filter(z => !z.dir && z.name.toLowerCase().endsWith('.gpx') &&
              !z.name.startsWith('__MACOSX') && !z.name.split('/').pop().startsWith('.'))
            .forEach(z => push(z.name, () => z.async('string')));
        } else if (lower.endsWith('.gpx')) {
          push(f.name, () => f.text());
        }
      }

      // 2. 解析
      const parsed = [];
      let skipped = 0;
      for (let i = 0; i < items.length; i++) {
        showLoading('解析中', i + 1, items.length);
        const run = parseGpx(await items[i].read(), items[i].base);
        if (run) parsed.push(run); else skipped++;
        await yieldIfNeeded();
      }

      // 3. 描画
      await drawRuns(parsed);

      refreshYears();
      if (skipped) $('statSub').textContent += `\n(経路なし/不正 ${skipped} 件をスキップ)`;
      if (parsed.length) map.fitBounds(AREA_KANTO); // 読み込み後は関東へ（全ルートへは「ルート」ボタン）
      drop.classList.toggle('hidden', runs.length > 0);

      // 4. 現在の全ランをキャッシュへ保存（失敗しても読み込み結果には影響しない）
      if (parsed.length) { showLoading('キャッシュに保存中…'); await cacheOp('readwrite', putAll); }
      await refreshCacheUI();
    } catch (err) {
      console.error(err);
      $('statSub').textContent = `読み込みに失敗しました: ${err.message}`;
      drop.classList.toggle('hidden', runs.length > 0);
    } finally {
      hideLoading();
    }
  }

  // ---------- UI イベント ----------
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => {
    e.preventDefault(); drop.classList.remove('hidden'); drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach(t => window.addEventListener(t, e => {
    e.preventDefault(); drop.classList.remove('over');
    if (t === 'dragleave' && e.relatedTarget === null && runs.length) drop.classList.add('hidden');
  }));
  window.addEventListener('drop', e => { if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files); });

  $('pick').onclick = $('add').onclick = () => $('file').click();
  $('file').onchange = e => { if (e.target.files.length) loadFiles(e.target.files); e.target.value = ''; };
  $('clear').onclick = () => {
    stopAnim(); runs.forEach(r => r.line.remove()); runs.length = 0; names.clear(); courseCache.clear();
    select(null); refreshYears(); drop.classList.remove('hidden');
    refreshCacheUI();
  };
  $('cacheLoad').onclick = loadCache;
  $('cacheDel').onclick = $('cacheDelPanel').onclick = async () => {
    await cacheOp('readwrite', deleteAll);
    await refreshCacheUI();
  };
  $('op').oninput = e => { style.opacity = parseFloat(e.target.value); applyStyle(); };
  $('w').oninput = e => { style.weight = parseFloat(e.target.value); applyStyle(); };
  $('color').oninput = e => { style.color = e.target.value; applyStyle(); };
  $('grad').onchange = e => { gradient.on = e.target.checked; $('colorTo').disabled = !gradient.on; applyStyle(); };
  $('colorTo').oninput = e => { gradient.to = e.target.value; applyStyle(); };
  // 色だけを初期値（開始色=オレンジ、終了色=水色）へ戻す。チェックの ON/OFF は変えない
  $('resetColor').onclick = () => {
    $('color').value = DEFAULTS.color; $('colorTo').value = DEFAULTS.colorTo;
    ['color', 'colorTo'].forEach(id => $(id).oninput({ target: $(id) }));
    saveSettings(); // プログラムからの変更は input イベントが出ないので明示的に保存する
  };
  // 設定パネルの表示 ON/OFF（状態は body のクラス 1 つだけ。値は保存しない）
  $('hidePanel').onclick = () => document.body.classList.add('nopanel');
  $('showPanel').onclick = () => document.body.classList.remove('nopanel');
  $('dark').onchange = e => $('map').classList.toggle('dark', e.target.checked);
  $('cover').onchange = e => {
    coverOn = e.target.checked;
    $('coverColor').disabled = $('coverOp').disabled = $('coverHeat').disabled = !coverOn; // OFF の間は色・濃さ・ヒートマップを操作できない（#grad と #colorTo と同じ）
    updateCoverage();
  };
  $('coverHeat').onchange = e => { coverHeatOn = e.target.checked; updateCoverage(); };
  $('place').onchange = e => { placeOn = e.target.checked; renderInfo(); };
  $('elevFit').onchange = e => { elevFit = e.target.checked; renderInfo(); };
  // 踏破エリアの色・濃さ。描画済みのポリゴンのスタイルだけを変える（OFF や対象なしで coverLayer が無ければ、state の更新だけ）
  $('coverColor').oninput = e => { coverStyle.color = e.target.value; restyleCover(); };
  $('coverOp').oninput = e => {
    coverStyle.opacity = parseFloat(e.target.value);
    $('coverOpv').textContent = coverStyle.opacity.toFixed(2);
    restyleCover();
  };
  // 加算表現の ON/OFF。合成モードを切り替え、出ている線を描き直す（redraw は Leaflet が 1 フレームにまとめる）
  $('glow').onchange = e => {
    additive = e.target.checked;
    applyBlend();
    runs.forEach(r => { if (map.hasLayer(r.line)) r.line.redraw(); });
  };
  // プライバシー半径（km 入力）。空欄・負数・数値でない値は 0、max を超える値は max に丸める。
  // 入力ごとに全線を更新すると重いので、1 フレームに 1 回へまとめる
  let privacyRaf = 0;
  $('pr').oninput = e => {
    const km = parseFloat(e.target.value), max = parseFloat(e.target.max);
    privacyM = Number.isFinite(km) ? Math.min(Math.max(km, 0), max) * 1000 : 0;
    if (!privacyRaf) privacyRaf = requestAnimationFrame(() => { privacyRaf = 0; applyPrivacy(); });
  };
  // 「最近行っていないルート」で除く直近の日数。空欄・負数・数値でない値は 0（除外なし）、max を超える値は max に丸める。
  // 開いているパネルへ追随する（引き直しではなく、据え置き中のコースのうち直近になったものだけ入れ替わる）
  $('oldDays').oninput = e => {
    const d = parseFloat(e.target.value), max = parseFloat(e.target.max);
    recentDays = Number.isFinite(d) ? Math.round(Math.min(Math.max(d, 0), max)) : 0;
    renderOld();
  };
  // 年フィルタのつまみ。lo > hi にならないよう、動かした側をもう片方に寄せる。
  // ラベルは即時、地図への反映は 1 フレームに 1 回へまとめる
  let yearRaf = 0;
  const onYearInput = isLo => () => {
    const lo = parseInt($('yLo').value, 10), hi = parseInt($('yHi').value, 10);
    if (isLo) yearLo = Math.min(lo, yearHi); else yearHi = Math.max(hi, yearLo);
    syncYearUI();
    if (!yearRaf) yearRaf = requestAnimationFrame(() => { yearRaf = 0; applyYearFilter(); });
  };
  $('yLo').oninput = onYearInput(true);
  $('yHi').oninput = onYearInput(false);
  $('to').oninput = e => {
    $('map').style.setProperty('--tile-op', e.target.value);
    $('tov').textContent = parseFloat(e.target.value).toFixed(2);
  };
  $('tiles').onchange = e => {
    $('map').classList.toggle('nomap', !e.target.checked);
    $('to').disabled = !e.target.checked;
  };
  // 設定の保存・復元。値の変更は #control 内の input / change を 1 か所で拾って保存する
  // （子のハンドラが先に state を更新してから、バブリングでここに来る）。ベースマップは baselayerchange で保存
  function saveSettings() {
    const s = {
      opacity: style.opacity, weight: style.weight, color: style.color, gradient: gradient.on, colorTo: gradient.to, additive, coverage: coverOn, coverHeat: coverHeatOn, coverColor: coverStyle.color, coverOp: coverStyle.opacity,
      privacyKm: Math.round(privacyM) / 1000, // 0.1 km などで浮動小数の誤差を出さない
      oldDays: recentDays,
      place: placeOn, elevFit,
      tiles: $('tiles').checked, tileOp: parseFloat($('to').value), dark: $('dark').checked, base: baseId
    };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
    catch (err) { console.warn('設定を保存できませんでした', err); } // 保存できなくても動作は続ける
  }
  ['control', 'info'].forEach(id => ['input', 'change'].forEach(t => $(id).addEventListener(t, saveSettings))); // #info にも設定（地名・標高グラフ）のチェックがある

  // 設定値を各コントロールに入れ、既存のハンドラを呼んで state・地図へ反映する
  function applySettings(s) {
    $('op').value = s.opacity; $('w').value = s.weight; $('color').value = s.color; $('colorTo').value = s.colorTo; $('pr').value = s.privacyKm; $('oldDays').value = s.oldDays;
    $('to').value = s.tileOp; $('tiles').checked = s.tiles; $('dark').checked = s.dark; $('grad').checked = s.gradient; $('glow').checked = s.additive; $('cover').checked = s.coverage; $('coverHeat').checked = s.coverHeat; $('place').checked = s.place; $('elevFit').checked = s.elevFit;
    $('coverColor').value = s.coverColor; $('coverOp').value = s.coverOp;
    ['op', 'w', 'color', 'colorTo', 'pr', 'oldDays', 'to', 'coverColor', 'coverOp'].forEach(id => $(id).oninput({ target: $(id) }));
    ['tiles', 'dark', 'grad', 'glow', 'coverHeat', 'cover', 'place', 'elevFit'].forEach(id => $(id).onchange({ target: $(id) }));
  }

  // 初期値に戻す（ベースマップも白地図へ）。保存済みの設定は消す
  $('resetSettings').onclick = () => {
    Object.values(basemaps).forEach(l => map.removeLayer(l));
    basemaps[DEFAULTS.base].addTo(map);
    applySettings(DEFAULTS);
    try { localStorage.removeItem(SETTINGS_KEY); } catch (err) { /* 使えない環境では何もしない */ }
  };

  // 初期表示。前回の設定を復元する（コントロールは autocomplete="off" でブラウザのフォーム復元を止めている）
  applySettings(saved);
  map.on('click', () => select(null));
  refreshCacheUI(); // リロード直後に、キャッシュがあれば選択画面へ表示する
})();

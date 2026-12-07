import { useEffect, useMemo, useRef, useState } from 'react';
import './BusBoard.css';

const KMB_BASE = 'https://data.etabus.gov.hk/v1/transport/kmb';
const CTB_BASE = 'https://rt.data.gov.hk/v2/transport/citybus';

// 保留舊版本使用的儲存位置。
const STORAGE_KEY = 'hk-bus-board-settings-v1';
// 顏色與現有巴士路線分開儲存，避免改動舊資料格式。
const GROUP_COLOR_STORAGE_KEY = "hk-bus-board-group-colors-v1";

const GROUP_COLORS = [
  { id: "blue", label: "海藍色" },
  { id: "purple", label: "薰衣草紫" },
  { id: "teal", label: "青綠色" },
  { id: "orange", label: "暖橙色" },
  { id: "rose", label: "玫瑰粉" },
  { id: "slate", label: "石板藍" },
];

function isValidGroupColor(value) {
  return GROUP_COLORS.some((color) => color.id === value);
}

// 舊分組沒有指定顏色時，按分組名稱決定預設色。
// 相同名稱會得到相同預設色；不同名稱有機會得到相同顏色。
function defaultGroupColor(groupName) {
  let hash = 0;

  for (const character of groupName) {
    hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  }

  return GROUP_COLORS[hash % GROUP_COLORS.length].id;
}

function readGroupColors() {
  try {
    const saved = localStorage.getItem(GROUP_COLOR_STORAGE_KEY);

    if (!saved) return {};

    const parsed = JSON.parse(saved);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const validEntries = Object.entries(parsed).filter(
      ([groupName, color]) =>
        typeof groupName === "string" && isValidGroupColor(color)
    );

    return Object.fromEntries(validEntries);
  } catch {
    return {};
  }
}

const ETA_REFRESH_MS = 60 * 1000;
const ETA_MAX_AGE_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;

function pathPart(value) {
  return encodeURIComponent(String(value));
}

function companyLabel(company) {
  return company === 'CTB' ? '城巴' : '九巴／龍運';
}

function makeId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function formatTime(value) {
  if (!value) return '時間未提供';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '時間未提供';
  }

  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

/**
 * 向 API 取得 JSON。
 * signal 用於使用者切換方向或離開畫面時取消請求。
 */
async function fetchJson(url, signal) {
  const controller = new AbortController();

  const onAbort = () => controller.abort();

  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener('abort', onAbort, { once: true });
  }

  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function getKmb(path, signal) {
  const result = await fetchJson(`${KMB_BASE}${path}`, signal);

  if (!result || !Array.isArray(result.data)) {
    throw new Error('九巴資料格式不正確');
  }

  return result;
}

async function getCtb(path, signal) {
  const result = await fetchJson(`${CTB_BASE}${path}`, signal);

  if (!result || result.data == null) {
    throw new Error('城巴資料格式不正確');
  }

  return result;
}

/**
 * 讀取舊設定：
 * 舊資料沒有 company 欄位時，預設為九巴／龍運。
 */
function readSavedItems() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);

    if (!saved) return [];

    const parsed = JSON.parse(saved);

    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(
        (item) =>
          item &&
          typeof item.id === 'string' &&
          typeof item.group === 'string' &&
          typeof item.route === 'string' &&
          typeof item.bound === 'string' &&
          typeof item.stopId === 'string' &&
          (item.company === 'CTB' || typeof item.serviceType === 'string')
      )
      .map((item) => ({
        ...item,
        company: item.company === 'CTB' ? 'CTB' : 'KMB',
      }));
  } catch {
    return [];
  }
}

function getMinutes(eta, now) {
  if (!eta) return null;

  const timestamp = new Date(eta).getTime();

  if (!Number.isFinite(timestamp)) return null;

  const difference = timestamp - now;

  if (difference < 0) return null;

  return Math.ceil(difference / 60000);
}

function minuteText(minutes) {
  if (minutes === null) return '—';
  if (minutes <= 1) return '即將到站';
  return `${minutes} 分鐘`;
}

function isRecentTimestamp(value, now) {
  if (!value) return false;

  const time = new Date(value).getTime();

  if (!Number.isFinite(time)) return false;

  const age = now - time;

  return age <= ETA_MAX_AGE_MS && age >= -2 * 60 * 1000;
}

/**
 * 城巴每個車站要分別取得名稱。
 * 限制同時請求數，避免一次發出大量請求。
 */
async function loadCitybusStopNames(routeStops, signal) {
  const uniqueIds = [...new Set(routeStops.map((stop) => stop.stop))];
  const names = new Map();
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < uniqueIds.length) {
      if (signal.aborted) {
        throw new DOMException('已取消', 'AbortError');
      }

      const index = nextIndex;
      nextIndex += 1;

      const stopId = uniqueIds[index];

      const result = await getCtb(`/stop/${pathPart(stopId)}`, signal);

      const stop = result.data;

      if (!stop || Array.isArray(stop)) {
        throw new Error('城巴車站資料格式不正確');
      }

      names.set(stopId, stop.name_tc || stop.name_en || `車站 ${stopId}`);
    }
  }

  const workerCount = Math.min(2, uniqueIds.length);

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return routeStops
    .map((stop) => ({
      ...stop,
      name: names.get(stop.stop) || `車站 ${stop.stop}`,
    }))
    .sort((a, b) => Number(a.seq) - Number(b.seq));
}

/**
 * 查詢路線。
 * 統一轉成供選單使用的格式。
 */
async function searchRoutes(company, wanted, signal) {
  if (company === 'KMB') {
    const result = await getKmb('/route/', signal);

    return result.data
      .filter(
        (route) =>
          String(route.route).toUpperCase() === wanted &&
          (route.bound === 'O' || route.bound === 'I')
      )
      .map((route) => ({
        route: route.route,
        bound: route.bound,
        serviceType: String(route.service_type),
        origin: route.orig_tc || '',
        destination: route.dest_tc || '',
      }))
      .sort(
        (a, b) =>
          a.bound.localeCompare(b.bound) ||
          Number(a.serviceType) - Number(b.serviceType)
      );
  }

  const result = await getCtb(`/route/CTB/${pathPart(wanted)}`, signal);

  // 城巴的單一路線 API 通常回傳一個路線物件。
  const route = result.data;

  if (!route || Array.isArray(route) || !route.route) {
    return [];
  }

  const origin = route.orig_tc || '';
  const destination = route.dest_tc || '';

  // 城巴路線資料列出起點和目的地；
  // 實際有沒有該方向的車站，會在下一步查詢。
  return [
    {
      route: route.route,
      bound: 'O',
      serviceType: '',
      origin,
      destination,
    },
    {
      route: route.route,
      bound: 'I',
      serviceType: '',
      origin: destination,
      destination: origin,
    },
  ];
}

async function loadStops(company, route, signal) {
  const direction = route.bound === 'O' ? 'outbound' : 'inbound';

  if (company === 'KMB') {
    const [routeStopsResult, stopListResult] = await Promise.all([
      getKmb(
        `/route-stop/${pathPart(route.route)}/${direction}/${pathPart(
          route.serviceType
        )}`,
        signal
      ),
      getKmb('/stop', signal),
    ]);

    const stopNames = new Map(
      stopListResult.data.map((stop) => [
        stop.stop,
        stop.name_tc || stop.name_en || stop.stop,
      ])
    );

    return routeStopsResult.data
      .map((stop) => ({
        ...stop,
        name: stopNames.get(stop.stop) || `車站 ${stop.stop}`,
      }))
      .sort((a, b) => Number(a.seq) - Number(b.seq));
  }

  const result = await getCtb(
    `/route-stop/CTB/${pathPart(route.route)}/${direction}`,
    signal
  );

  if (!Array.isArray(result.data)) {
    throw new Error('城巴路線車站資料格式不正確');
  }

  return loadCitybusStopNames(result.data, signal);
}

function useEta(item, refreshKey) {
  const [state, setState] = useState({
    status: 'loading',
    entries: [],
    generatedAt: null,
  });

  useEffect(() => {
    let active = true;
    let currentController = null;

    async function load() {
      currentController?.abort();

      const controller = new AbortController();
      currentController = controller;

      try {
        let result;

        if (item.company === 'CTB') {
          result = await getCtb(
            `/eta/CTB/${pathPart(item.stopId)}/${pathPart(item.route)}`,
            controller.signal
          );

          if (!Array.isArray(result.data)) {
            throw new Error('城巴 ETA 資料格式不正確');
          }
        } else {
          result = await getKmb(
            `/eta/${pathPart(item.stopId)}/${pathPart(item.route)}/${pathPart(
              item.serviceType
            )}`,
            controller.signal
          );
        }

        if (!active || controller.signal.aborted) return;

        const entries = result.data.filter((entry) => {
          if (!entry || entry.dir !== item.bound) {
            return false;
          }

          // 如 API 有提供站序，按選定的站序篩選。
          if (
            item.stopSeq != null &&
            entry.seq != null &&
            String(entry.seq) !== String(item.stopSeq)
          ) {
            return false;
          }

          return true;
        });

        setState({
          status: 'success',
          entries,
          generatedAt:
            result.generated_timestamp ||
            result['generated_timestamp '] ||
            null,
        });
      } catch (error) {
        if (!active || controller.signal.aborted) return;

        setState({
          status: 'error',
          entries: [],
          generatedAt: null,
        });
      }
    }

    function handleVisibility() {
      if (document.visibilityState === 'visible') {
        load();
      }
    }

    load();

    const timer = setInterval(load, ETA_REFRESH_MS);

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      currentController?.abort();
      clearInterval(timer);

      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [
    item.company,
    item.stopId,
    item.route,
    item.serviceType,
    item.bound,
    item.stopSeq,
    refreshKey,
  ]);

  return state;
}

function BusRow({ item, now, refreshKey }) {
  const eta = useEta(item, refreshKey);

  const timestampValid = isRecentTimestamp(eta.generatedAt, now);

  const validEntries = eta.entries
    .filter((entry) => {
      if (!entry.eta || getMinutes(entry.eta, now) === null) {
        return false;
      }

      // 如果班次本身提供資料時間，亦檢查是否過舊。
      if (
        entry.data_timestamp &&
        !isRecentTimestamp(entry.data_timestamp, now)
      ) {
        return false;
      }

      return true;
    })
    .sort((a, b) => new Date(a.eta) - new Date(b.eta))
    .slice(0, 3);

  const noEtaRemark = eta.entries.find(
    (entry) => !entry.eta && entry.rmk_tc
  )?.rmk_tc;

  let content;

  if (eta.status === 'loading') {
    content = <span className="bus-status">正在查詢…</span>;
  } else if (eta.status === 'error') {
    content = <span className="bus-error">到站資料無法取得</span>;
  } else if (!timestampValid) {
    content = (
      <span className="bus-error">資料時間過舊或無效，暫不顯示到站時間</span>
    );
  } else if (validEntries.length === 0) {
    content = (
      <span className="bus-status">{noEtaRemark || '暫無到站資料'}</span>
    );
  } else {
    const [first, ...later] = validEntries;

    content = (
      <div className="bus-arrivals">
        <div className="bus-first">
          {minuteText(getMinutes(first.eta, now))}
        </div>

        {first.dest_tc && first.dest_tc !== item.destination && (
          <div className="bus-note">此班往：{first.dest_tc}</div>
        )}

        {first.rmk_tc && <div className="bus-note">{first.rmk_tc}</div>}

        {later.length > 0 && (
          <div className="bus-later">
            {later.map((entry, index) => (
              <div key={`${entry.eta}-${entry.eta_seq}-${index}`}>
                之後：{minuteText(getMinutes(entry.eta, now))}
                {entry.dest_tc && entry.dest_tc !== item.destination
                  ? ` · 往${entry.dest_tc}`
                  : ''}
                {entry.rmk_tc ? ` · ${entry.rmk_tc}` : ''}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <article className="bus-row">
      <div className="bus-route-number">{item.route}</div>

      <div className="bus-route-details">
        <strong>往 {item.destination || '目的地未提供'}</strong>
        <span>{item.stopName || item.stopId}</span>
        <small>
          {companyLabel(item.company)}
          {item.company !== 'CTB' && ` · 服務類型 ${item.serviceType}`}
        </small>
      </div>

      <div className="bus-eta">{content}</div>

      {eta.status === 'success' && (
        <div className="bus-update">
          資料回應時間：{formatTime(eta.generatedAt)}
        </div>
      )}
    </article>
  );
}

function AddBusForm({ onAdd }) {
  const [company, setCompany] = useState('KMB');
  const [routeInput, setRouteInput] = useState('');
  const [group, setGroup] = useState('屋企');

  const [routes, setRoutes] = useState([]);
  const [routeStatus, setRouteStatus] = useState('idle');
  const [routeError, setRouteError] = useState('');
  const [selectedRouteKey, setSelectedRouteKey] = useState('');

  const [stops, setStops] = useState([]);
  const [stopStatus, setStopStatus] = useState('idle');
  const [stopError, setStopError] = useState('');
  const [selectedStopKey, setSelectedStopKey] = useState('');

  const [message, setMessage] = useState('');

  const searchControllerRef = useRef(null);

  useEffect(() => {
    return () => {
      searchControllerRef.current?.abort();
    };
  }, []);

  function routeKey(route) {
    return `${route.bound}|${route.serviceType}`;
  }

  const selectedRoute = routes.find(
    (route) => routeKey(route) === selectedRouteKey
  );

  const selectedStop = stops.find(
    (stop) => `${stop.stop}|${stop.seq}` === selectedStopKey
  );

  function changeCompany(value) {
    searchControllerRef.current?.abort();

    setCompany(value);
    setRoutes([]);
    setRouteStatus('idle');
    setRouteError('');
    setSelectedRouteKey('');
    setStops([]);
    setStopStatus('idle');
    setStopError('');
    setSelectedStopKey('');
    setMessage('');
  }

  async function handleSearch(event) {
    event.preventDefault();

    const wanted = routeInput.trim().toUpperCase();

    searchControllerRef.current?.abort();

    setRoutes([]);
    setSelectedRouteKey('');
    setStops([]);
    setSelectedStopKey('');
    setStopStatus('idle');
    setStopError('');
    setRouteError('');
    setMessage('');

    if (!wanted) {
      setRouteStatus('idle');
      setRouteError('請先輸入路線號碼。');
      return;
    }

    const controller = new AbortController();
    searchControllerRef.current = controller;

    setRouteStatus('loading');

    try {
      const matching = await searchRoutes(company, wanted, controller.signal);

      if (controller.signal.aborted) return;

      setRoutes(matching);
      setRouteStatus('success');

      if (matching.length === 0) {
        setRouteError('找不到此路線，請檢查公司及號碼。');
      }
    } catch {
      if (controller.signal.aborted) return;

      setRouteStatus('error');
      setRouteError('未能取得路線資料，請檢查公司、號碼及網絡後重試。');
    }
  }

  useEffect(() => {
    setStops([]);
    setSelectedStopKey('');
    setStopError('');

    if (!selectedRoute) {
      setStopStatus('idle');
      return;
    }

    const controller = new AbortController();

    async function run() {
      setStopStatus('loading');

      try {
        const result = await loadStops(
          company,
          selectedRoute,
          controller.signal
        );

        if (controller.signal.aborted) return;

        setStops(result);
        setStopStatus('success');

        if (result.length === 0) {
          setStopError('此方向暫時沒有車站資料，請嘗試另一方向。');
        }
      } catch {
        if (controller.signal.aborted) return;

        setStopStatus('error');
        setStopError('未能取得車站資料，請重新選擇方向再試。');
      }
    }

    run();

    return () => controller.abort();
  }, [company, selectedRouteKey, routes]);

  function addItem() {
    setMessage('');

    if (!group.trim()) {
      setMessage('請輸入地點分組名稱。');
      return;
    }

    if (!selectedRoute || !selectedStop) {
      setMessage('請先選擇方向及車站。');
      return;
    }

    const item = {
      id: makeId(),
      company,
      group: group.trim(),
      route: selectedRoute.route,
      bound: selectedRoute.bound,
      serviceType: selectedRoute.serviceType,
      origin: selectedRoute.origin,
      destination: selectedRoute.destination,
      stopId: selectedStop.stop,
      stopSeq: Number(selectedStop.seq),
      stopName: selectedStop.name,
    };

    if (onAdd(item)) {
      setMessage(
        `已加入：${companyLabel(company)} ${item.route} 往${
          item.destination
        }・${item.stopName}`
      );
    } else {
      setMessage('儲存失敗，請檢查瀏覽器是否允許儲存資料。');
    }
  }

  return (
    <div className="bus-form">
      <label htmlFor="bus-company">1. 選擇巴士公司</label>

      <select
        id="bus-company"
        value={company}
        onChange={(event) => changeCompany(event.target.value)}
      >
        <option value="KMB">九巴／龍運</option>
        <option value="CTB">城巴</option>
      </select>

      <form onSubmit={handleSearch}>
        <label htmlFor="bus-route-input">2. 輸入路線號碼</label>

        <div className="bus-search-row">
          <input
            id="bus-route-input"
            value={routeInput}
            onChange={(event) =>
              setRouteInput(event.target.value.toUpperCase())
            }
            placeholder="輸入路線號碼"
            autoCapitalize="characters"
            autoCorrect="off"
          />

          <button type="submit" disabled={routeStatus === 'loading'}>
            {routeStatus === 'loading' ? '搜尋中…' : '搜尋'}
          </button>
        </div>
      </form>

      {routeError && <p className="bus-error">{routeError}</p>}

      {routes.length > 0 && (
        <>
          <label htmlFor="bus-direction">
            3. 選擇方向
            {company === 'KMB' ? '及服務類型' : ''}
          </label>

          <select
            id="bus-direction"
            value={selectedRouteKey}
            onChange={(event) => {
              setSelectedRouteKey(event.target.value);
              setMessage('');
            }}
          >
            <option value="">請選擇</option>

            {routes.map((route) => (
              <option key={routeKey(route)} value={routeKey(route)}>
                往 {route.destination || '目的地未提供'}
                {' · '}
                {route.origin || '起點未提供'} 出發
                {company === 'KMB' ? ` · 服務類型 ${route.serviceType}` : ''}
                {' · '}
                方向 {route.bound}
              </option>
            ))}
          </select>

          {company === 'CTB' && (
            <p className="bus-caption">
              個別循環線或單向路線可能只有一個方向有車站。
              請以車站次序和實際班次目的地為準。
            </p>
          )}
        </>
      )}

      {selectedRoute && (
        <>
          <label htmlFor="bus-stop">4. 選擇車站</label>

          {stopStatus === 'loading' && (
            <p className="bus-status">正在取得車站資料，請稍候…</p>
          )}

          {stopError && <p className="bus-error">{stopError}</p>}

          {stops.length > 0 && (
            <select
              id="bus-stop"
              value={selectedStopKey}
              onChange={(event) => {
                setSelectedStopKey(event.target.value);
                setMessage('');
              }}
            >
              <option value="">請選擇車站</option>

              {stops.map((stop) => (
                <option
                  key={`${stop.stop}|${stop.seq}`}
                  value={`${stop.stop}|${stop.seq}`}
                >
                  {stop.seq}. {stop.name}
                </option>
              ))}
            </select>
          )}
        </>
      )}

      <label htmlFor="bus-group">5. 地點分組名稱</label>

      <input
        id="bus-group"
        value={group}
        onChange={(event) => setGroup(event.target.value)}
        placeholder="例如 屋企、公司"
        maxLength={30}
      />

      <button
        type="button"
        className="bus-add-button"
        onClick={addItem}
        disabled={!selectedRoute || !selectedStop}
      >
        加入顯示板
      </button>

      {message && (
        <p className="bus-form-message" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

export default function BusBoard({ now, cloudData, readOnly = false }) {
  const [items, setItems] = useState(
    () => cloudData?.routes ?? readSavedItems()
  );  
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [storageError, setStorageError] = useState('');
  const [groupColors, setGroupColors] = useState(
    () => cloudData?.groupColors ?? readGroupColors()
  );
  useEffect(() => {
    if (!cloudData) return;
  
    setItems(cloudData.routes);
    setGroupColors(cloudData.groupColors);
  }, [cloudData]);
    


  const groups = useMemo(() => {
    const map = new Map();

    for (const item of items) {
      if (!map.has(item.group)) {
        map.set(item.group, []);
      }

      map.get(item.group).push(item);
    }

    return [...map.entries()];
  }, [items]);

  function saveItems(nextItems) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextItems));

      setItems(nextItems);
      setStorageError('');
      return true;
    } catch {
      setStorageError('設定未能儲存，請檢查瀏覽器儲存權限。');

      return false;
    }
  }

  function getGroupColor(groupName) {
    const savedColor = groupColors[groupName];
  
    return isValidGroupColor(savedColor)
      ? savedColor
      : defaultGroupColor(groupName);
  }
  
  function changeGroupColor(groupName, color) {
    if (!isValidGroupColor(color)) return;
  
    const nextColors = {
      ...groupColors,
      [groupName]: color,
    };
  
    try {
      localStorage.setItem(
        GROUP_COLOR_STORAGE_KEY,
        JSON.stringify(nextColors)
      );
  
      setGroupColors(nextColors);
      setStorageError("");
    } catch {
      setStorageError("分組顏色未能儲存，請檢查瀏覽器儲存權限。");
    }
  }
  
  function addItem(item) {
    return saveItems([...items, item]);
  }

  function removeItem(id) {
    if (!window.confirm('確定要刪除這條路線嗎？')) {
      return;
    }

    saveItems(items.filter((item) => item.id !== id));
  }

  function moveItem(id, direction) {
    const currentIndex = items.findIndex((item) => item.id === id);

    if (currentIndex < 0) return;

    const current = items[currentIndex];

    const groupIndices = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.group === current.group)
      .map(({ index }) => index);

    const groupPosition = groupIndices.indexOf(currentIndex);
    const targetIndex = groupIndices[groupPosition + direction];

    if (targetIndex === undefined) return;

    const next = [...items];

    [next[currentIndex], next[targetIndex]] = [
      next[targetIndex],
      next[currentIndex],
    ];

    saveItems(next);
  }

  return (
    <section className="card bus-board" aria-label="巴士到站時間">
      <div className="bus-board-heading">
        <h2>🚌 巴士到站時間</h2>

        <div className="bus-heading-actions">
          <button
            type="button"
            className="bus-small-button"
            onClick={() => setRefreshKey((value) => value + 1)}
            disabled={items.length === 0}
          >
            更新
          </button>

          {!readOnly && (
  <button
    type="button"
    className="bus-small-button"
    onClick={() => setSettingsOpen((value) => !value)}
    aria-expanded={settingsOpen}
    aria-controls="bus-settings"
  >
    {settingsOpen ? '收起設定' : '設定'}
  </button>
)}

        </div>
      </div>

      <p className="bus-caption">
        九巴／龍運及城巴 · 約每分鐘查詢一次 · 到站時間只供參考
      </p>

      {storageError && <p className="bus-error">{storageError}</p>}

      {items.length === 0 ? (
        <p className="bus-empty">尚未加入路線。按右上角「設定」開始。</p>
      ) : (
        groups.map(([groupName, groupItems]) => (
          <div
            className={`bus-group group-color-${getGroupColor(groupName)}`}
            key={groupName}
          >
            <h3>📍 {groupName}</h3>        

            {groupItems.map((item) => (
              <BusRow
                key={item.id}
                item={item}
                now={now.getTime()}
                refreshKey={refreshKey}
              />
            ))}
          </div>
        ))
      )}

      <div id="bus-settings">
      {!readOnly && settingsOpen && (
          <div className="bus-settings-panel">
            <h3>新增路線</h3>

            <p className="bus-caption">
              現階段設定只儲存在這個瀏覽器， 尚未同步至 Firebase。
            </p>

            <AddBusForm onAdd={addItem} />

            {items.length > 0 && (
              <div className="bus-manage">
                <h3>管理已加入的路線</h3>
                <p className="bus-caption">
  可為每個地點選擇顏色；同一地點的路線會共用該顏色。
</p>

<div className="group-color-settings">
  {groups.map(([groupName]) => (
    <label className="group-color-setting" key={groupName}>
      <span>
        <i
          className={`group-color-dot group-color-${getGroupColor(groupName)}`}
          aria-hidden="true"
        />
        {groupName}
      </span>

      <select
        value={getGroupColor(groupName)}
        onChange={(event) =>
          changeGroupColor(groupName, event.target.value)
        }
        aria-label={`${groupName}的分組顏色`}
      >
        {GROUP_COLORS.map((color) => (
          <option key={color.id} value={color.id}>
            {color.label}
          </option>
        ))}
      </select>
    </label>
  ))}
</div>


                {groups.map(([groupName, groupItems]) => (
                  <div key={groupName}>
                    <h4>{groupName}</h4>

                    {groupItems.map((item, index) => (
                      <div className="bus-manage-row" key={item.id}>
                        <div className="bus-manage-name">
                          <strong>
                            {companyLabel(item.company)} {item.route} 往
                            {item.destination}
                          </strong>

                          <span>{item.stopName}</span>
                        </div>

                        <div className="bus-manage-actions">
                          <button
                            type="button"
                            onClick={() => moveItem(item.id, -1)}
                            disabled={index === 0}
                            aria-label={`將 ${item.route} 向上移`}
                          >
                            ↑
                          </button>

                          <button
                            type="button"
                            onClick={() => moveItem(item.id, 1)}
                            disabled={index === groupItems.length - 1}
                            aria-label={`將 ${item.route} 向下移`}
                          >
                            ↓
                          </button>

                          <button
                            type="button"
                            className="bus-delete"
                            onClick={() => removeItem(item.id)}
                            aria-label={`刪除 ${item.route}`}
                          >
                            刪除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

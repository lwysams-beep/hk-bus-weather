import { useEffect, useState } from 'react';
import './App.css';
import CloudBusBoard from './CloudBusBoard';
import FirebaseSetup from './FirebaseSetup';
import BoardCheck from './BoardCheck';
import BoardMigration from './BoardMigration';

// 暫時使用示例地點。
// 之後會改為在 Firebase 後台設定。
const LOCATIONS = [
  {
    id: 'location-1',
    name: '屯門',
    station: '屯門',
    latitude: 22.407,
    longitude: 113.970,
  },
  {
    id: 'location-2',
    name: '粉嶺',
    station: '上水',
    latitude: 22.487,
    longitude: 114.142,
  },
];

const HKO_BASE = 'https://data.weather.gov.hk/weatherAPI/opendata/weather.php';

const HK_TIME_ZONE = 'Asia/Hong_Kong';

// 以��港時間取得 YYYY-MM-DD。
function hkDate(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function hkHour(date) {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: HK_TIME_ZONE,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(date)
  );
}

function formatTime(value) {
  if (!value) return '時間未提供';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '時間未提供';

  return new Intl.DateTimeFormat('zh-HK', {
    timeZone: HK_TIME_ZONE,
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function formatTemperature(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${Math.round(value)}°`
    : '—';
}

function uvLevel(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value < 3) return '低';
  if (value < 6) return '中';
  if (value < 8) return '高';
  if (value < 11) return '甚高';
  return '極高';
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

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
    clearTimeout(timeoutId);
  }
}

function hkoUrl(dataType) {
  const params = new URLSearchParams({
    dataType,
    lang: 'tc',
  });

  return `${HKO_BASE}?${params.toString()}`;
}

function forecastUrl(location) {
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: 'weather_code,wind_speed_10m,is_day',
    hourly: 'temperature_2m',
    daily: 'temperature_2m_max,uv_index_max',

    timezone: HK_TIME_ZONE,
    forecast_days: '2',
  });

  return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
}

// 每項資料獨立更新；失敗時清除舊資料，避免誤當即時資訊。
function usePolling(url, intervalMs) {
  const [result, setResult] = useState({
    data: null,
    loading: true,
    error: false,
    fetchedAt: null,
  });

  useEffect(() => {
    let active = true;
    let requestNumber = 0;

    async function load() {
      const currentRequest = ++requestNumber;

      try {
        const data = await fetchJson(url);

        if (!active || currentRequest !== requestNumber) return;

        setResult({
          data,
          loading: false,
          error: false,
          fetchedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (!active || currentRequest !== requestNumber) return;

        setResult({
          data: null,
          loading: false,
          error: true,
          fetchedAt: null,
        });
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') {
        load();
      }
    }

    load();
    const intervalId = setInterval(load, intervalMs);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [url, intervalMs]);

  return result;
}

function useClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return now;
}

function Clock({ now }) {
  const time = new Intl.DateTimeFormat('zh-HK', {
    timeZone: HK_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(now);

  const date = new Intl.DateTimeFormat('zh-HK', {
    timeZone: HK_TIME_ZONE,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(now);

  return (
    <header className="header">
      <div>
        <div className="eyebrow">香港時間</div>
        <div className="clock">{time}</div>
        <div className="muted">{date}</div>
      </div>
      <span className="header-icon" aria-hidden="true">
        ☁️
      </span>
    </header>
  );
}

function Warnings({ warnings, tips }) {
  let warningContent;

  if (warnings.loading) {
    warningContent = <p>正在取得天氣警告…</p>;
  } else if (
    warnings.error ||
    !warnings.data ||
    typeof warnings.data !== 'object' ||
    Array.isArray(warnings.data)
  ) {
    warningContent = <p className="error-text">天氣警告資料暫時無法取得</p>;
  } else {
    const activeWarnings = Object.values(warnings.data).filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        item.name &&
        item.actionCode !== 'CANCEL'
    );

    warningContent =
      activeWarnings.length > 0 ? (
        <ul className="warning-list">
          {activeWarnings.map((item, index) => (
            <li key={`${item.code || item.name}-${index}`}>
              <strong>
                {item.type ? `${item.type} ` : ''}
                {item.name}
              </strong>
            </li>
          ))}
        </ul>
      ) : (
        <p>目前沒有生效的天氣警告</p>
      );
  }

  let tipContent;

  if (tips.loading) {
    tipContent = <p>正在取得特別天氣提示…</p>;
  } else if (tips.error || !Array.isArray(tips.data)) {
    tipContent = <p className="error-text">特別天氣提示暫時無法取得</p>;
  } else if (tips.data.length > 0) {
    tipContent = tips.data.map((tip, index) => (
      <div className="tip" key={`${tip.updateTime || 'tip'}-${index}`}>
        <strong>特別天氣提示</strong>
        <p>{tip.desc || '請留意天文台最新資訊。'}</p>
        {tip.updateTime && (
          <small>發布／更新：{formatTime(tip.updateTime)}</small>
        )}
      </div>
    ));
  } else {
    tipContent = <p className="muted">目前沒有特別天氣提示</p>;
  }

  return (
    <section className="card alert-card" aria-label="天氣警告及提示">
      <h2>⚠️ 天氣警告與提示</h2>
      {warningContent}
      {warnings.fetchedAt && (
        <small className="muted">
          警告查詢時間：{formatTime(warnings.fetchedAt)}
        </small>
      )}
      <div className="tip-area">{tipContent}</div>
    </section>
  );
}

function TemperatureChart({ forecast, today }) {
  const times = forecast?.hourly?.time;
  const temperatures = forecast?.hourly?.temperature_2m;

  if (!Array.isArray(times) || !Array.isArray(temperatures)) {
    return <p className="muted">暫無預測曲線資料</p>;
  }

  const points = times
    .map((time, index) => ({
      time,
      hour: Number(time.slice(11, 13)),
      value: temperatures[index],
    }))
    .filter(
      (point) =>
        point.time.startsWith(today) &&
        typeof point.value === 'number' &&
        Number.isFinite(point.value)
    );

  if (points.length < 2) {
    return <p className="muted">暫無足夠的預測曲線資料</p>;
  }

  const values = points.map((point) => point.value);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const range = Math.max(maxValue - minValue, 2);

  // SVG 使用固定 viewBox，再按手機螢幕縮放。
  const left = 30;
  const right = 310;
  const top = 25;
  const bottom = 125;

  const x = (hour) => left + (hour / 23) * (right - left);
  const y = (value) => bottom - ((value - minValue) / range) * (bottom - top);

  const polyline = points
    .map((point) => `${x(point.hour)},${y(point.value)}`)
    .join(' ');

  const highest = points.reduce((best, point) =>
    point.value > best.value ? point : best
  );

  const fivePm = points.find((point) => point.hour === 17);

  return (
    <div className="chart">
      <div className="chart-title">今日逐小時預測 · {today}</div>

      <svg viewBox="0 0 340 160" role="img" aria-label="今日逐小時預測氣溫曲線">
        <line x1={left} y1={bottom} x2={right} y2={bottom} className="axis" />

        <polyline
          points={polyline}
          fill="none"
          stroke="#3977d5"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <circle
          cx={x(highest.hour)}
          cy={y(highest.value)}
          r="5"
          fill="#ed8b31"
        />

        {fivePm && (
          <circle
            cx={x(fivePm.hour)}
            cy={y(fivePm.value)}
            r="5"
            fill="#8a58c9"
          />
        )}

        <text x={left} y="149">
          00
        </text>
        <text x={x(6)} y="149" textAnchor="middle">
          06
        </text>
        <text x={x(12)} y="149" textAnchor="middle">
          12
        </text>
        <text x={x(18)} y="149" textAnchor="middle">
          18
        </text>
        <text x={right} y="149" textAnchor="end">
          23
        </text>
      </svg>

      <div className="chart-legend">
        <span>
          <i className="dot orange" /> 逐小時最高{' '}
          {formatTemperature(highest.value)}（
          {String(highest.hour).padStart(2, '0')}:00）
        </span>
        {fivePm && (
          <span>
            <i className="dot purple" /> 今日 17:00{' '}
            {formatTemperature(fivePm.value)}
          </span>
        )}
      </div>
    </div>
  );
}

// 40 km/h 是本網站用來切換視覺背景的門檻，
// 不是天文台的大風警告標準。
const WIND_BACKGROUND_THRESHOLD = 40;

function getWeatherAppearance(currentWeather) {
  const code = currentWeather?.weather_code;
  const windSpeed = currentWeather?.wind_speed_10m;
  const isNight = currentWeather?.is_day === 0;

  if (typeof code !== 'number' || !Number.isFinite(code)) {
    return {
      type: 'unknown',
      label: '天氣狀況暫時未能取得',
      icon: '◌',
      isNight: false,
      windy: false,
    };
  }

  const windy =
    typeof windSpeed === 'number' &&
    Number.isFinite(windSpeed) &&
    windSpeed >= WIND_BACKGROUND_THRESHOLD;

  let type;
  let label;
  let icon;

  if (code === 0 || code === 1) {
    type = 'sunny';
    label = isNight ? '大致天晴' : '大致天晴';
    icon = isNight ? '🌙' : '☀️';
  } else if (code === 2) {
    type = 'cloudy';
    label = '部分時間多雲';
    icon = isNight ? '☁️' : '🌤️';
  } else if (code === 3) {
    type = 'cloudy';
    label = '多雲';
    icon = '☁️';
  } else if (code === 45 || code === 48) {
    type = 'cloudy';
    label = '有霧';
    icon = '🌫️';
  } else if (
    [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)
  ) {
    type = 'rainy';
    label = '有雨';
    icon = '🌧️';
  } else if ([71, 73, 75, 77, 85, 86].includes(code)) {
    type = 'rainy';
    label = '有雪或雨夾雪';
    icon = '🌨️';
  } else if ([95, 96, 99].includes(code)) {
    type = 'rainy';
    label = '雷暴天氣';
    icon = '⛈️';
  } else {
    type = 'unknown';
    label = '天氣狀況未能分類';
    icon = '◌';
  }

  // 有雨時保留雨天背景，並另外顯示風速較高。
  // 其他天氣在風速較高時使用大風背景。
  if (windy && type !== 'rainy' && type !== 'unknown') {
    type = 'windy';
  }

  return {
    type,
    label,
    icon,
    isNight,
    windy,
    windSpeed,
  };
}

// Open-Meteo 已按香港時區回傳本地時間字串，
// 直接格式化，避免瀏覽器把它當成裝置所在地時間。
function formatForecastLocalTime(value) {
  if (typeof value !== 'string') return '時間未提供';

  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);

  if (!match) return '時間未提供';

  return `${match[2]}/${match[3]} ${match[4]}:${match[5]}`;
}

function LocationWeather({ location, current, now }) {
  const [expanded, setExpanded] = useState(false);
  const forecast = usePolling(forecastUrl(location), 15 * 60 * 1000);

  const today = hkDate(now);
  const tomorrow = hkDate(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  const showTomorrow = hkHour(now) >= 17;
  const targetDate = showTomorrow ? tomorrow : today;

  const stationReading = current.data?.temperature?.data?.find(
    (item) => item.place === location.station
  );

  const forecastData = forecast.data;
  const appearance = getWeatherAppearance(forecastData?.current);

  const dayIndex = forecastData?.daily?.time?.indexOf(today) ?? -1;
  const todayHigh =
    dayIndex >= 0 ? forecastData?.daily?.temperature_2m_max?.[dayIndex] : null;

    // <--- 新增：提取今日預測最高紫外線指數 --->
  const todayUvMax =
  dayIndex >= 0 ? forecastData?.daily?.uv_index_max?.[dayIndex] : null;

  const targetTime = `${targetDate}T17:00`;
  const fiveIndex = forecastData?.hourly?.time?.indexOf(targetTime) ?? -1;
  const fiveTemperature =
    fiveIndex >= 0 ? forecastData?.hourly?.temperature_2m?.[fiveIndex] : null;

  return (
    <article
      className={`location weather-location weather-${appearance.type}${
        appearance.isNight ? ' weather-night' : ''
      }${appearance.windy ? ' weather-windy' : ''}`}
    >
      <div className="location-heading">
        <strong>📍 {location.name}</strong>
        <button
          type="button"
          className="toggle"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-controls={`chart-${location.id}`}
        >
          {expanded ? '收起曲線 ▴' : '查看曲線 ▾'}
        </button>
      </div>

      <div className="weather-condition">
        <span className="weather-condition-icon" aria-hidden="true">
          {appearance.icon}
        </span>

        <div>
          <strong>
            {forecast.loading ? '正在取得天氣狀況…' : appearance.label}
          </strong>

          {appearance.windy && (
            <span className="weather-wind-label"> · 風速較高</span>
          )}

          <small>
            模型推算
            {forecastData?.current?.time
              ? ` · ${formatForecastLocalTime(forecastData.current.time)}`
              : ''}
            {typeof appearance.windSpeed === 'number' &&
            Number.isFinite(appearance.windSpeed)
              ? ` · 風速 ${Math.round(appearance.windSpeed)} km/h`
              : ''}
          </small>
        </div>
      </div>

      <div className="temperature-grid">
        <div>
          <span className="label">現時實測</span>
          <strong>{formatTemperature(stationReading?.value)}</strong>
        </div>
        <div>
          <span className="label">今日預測最高</span>
          <strong>{formatTemperature(todayHigh)}</strong>
        </div>
        <div>
          <span className="label">今日最高紫外線</span>
          <strong>{typeof todayUvMax === 'number' ? todayUvMax.toFixed(1) : '—'}</strong>
        </div>
        <div>
          <span className="label">
            {showTomorrow ? '明日 17:00 預測' : '今日 17:00 預測'}
          </span>
          <strong>{formatTemperature(fiveTemperature)}</strong>
        </div>
      </div>

      <p className="source-line">
        實測站：{location.station}
        {current.data?.temperature?.recordTime &&
          ` · ${formatTime(current.data.temperature.recordTime)}`}
      </p>

      {current.error && (
        <p className="error-text">天文台實測資料暫時無法取得</p>
      )}

      {!current.loading && !current.error && !stationReading && (
        <p className="muted">該測溫站暫無讀數，請確認站名。</p>
      )}

      {forecast.error && <p className="error-text">預測資料暫時無法取得</p>}

      {forecast.loading && <p className="muted">正在取得預測…</p>}

      <div id={`chart-${location.id}`}>
        {expanded && <TemperatureChart forecast={forecastData} today={today} />}
      </div>
    </article>
  );
}

function UVIndex({ current }) {
  const uv = current.data?.uvindex?.data?.[0];
  const value = uv?.value;

  return (
    <div className="uv-row">
      <div>
        <strong>☀️ 紫外線指數</strong>
        <div className="source-line">
          天文台
          {current.data?.uvindex?.recordTime
            ? ` · 讀數時間 ${formatTime(current.data.uvindex.recordTime)}`
            : ' · 讀數時間未提供'}
        </div>
      </div>

      <div className="uv-value">
        {typeof value === 'number' ? (
          <>
            <strong>{value}</strong>
            <span>{uvLevel(value)}</span>
          </>
        ) : (
          <span>{current.loading ? '讀取中' : '暫無數據'}</span>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const now = useClock();

  const current = usePolling(hkoUrl('rhrread'), 10 * 60 * 1000);
  const warnings = usePolling(hkoUrl('warnsum'), 60 * 1000);
  const tips = usePolling(hkoUrl('swt'), 60 * 1000);

  return (
    <main className="page">
      <Clock now={now} />

      <Warnings warnings={warnings} tips={tips} />

      <section className="card" aria-label="兩個地點的天氣">
        <h2>🌤️ 兩地天氣</h2>

        {LOCATIONS.map((location) => (
          <LocationWeather
            key={location.id}
            location={location}
            current={current}
            now={now}
          />
        ))}

        <UVIndex current={current} />

        <p className="footnote">
          氣溫實測：香港天文台；預測：Open-Meteo。
          逐小時曲線最高點與全日預測最高值可能因時間解析度而不同。
        </p>
      </section>

      <CloudBusBoard now={now} />
      <FirebaseSetup />
      <BoardCheck />
      

      <footer>天氣資料只供參考；重要天氣資訊請以香港天文台發布為準。</footer>
    </main>
  );
}

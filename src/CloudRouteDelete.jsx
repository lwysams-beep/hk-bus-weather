import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';

import { auth, db } from './firebase';

// 只接受可安全比較的一般資料。
// 遇到未預期的特殊資料類型時，停止刪除。
function canonicalize(value) {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (
    value &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const result = {};

    for (const key of Object.keys(value).sort()) {
      result[key] = canonicalize(value[key]);
    }

    return result;
  }

  throw new Error('unsupported-route-data');
}

function routesSignature(routes) {
  if (!Array.isArray(routes)) {
    throw new Error('invalid-board');
  }

  const ids = new Set();

  const normalized = routes.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof item.id !== 'string' ||
      !item.id ||
      typeof item.group !== 'string' ||
      typeof item.route !== 'string' ||
      typeof item.bound !== 'string' ||
      typeof item.stopId !== 'string' ||
      !(
        item.company === 'CTB' ||
        (
          (item.company === undefined || item.company === 'KMB') &&
          typeof item.serviceType === 'string'
        )
      ) ||
      ids.has(item.id)
    ) {
      throw new Error('invalid-board');
    }

    ids.add(item.id);

    // 配合 CloudBusBoard：
    // 舊九巴路線若沒有 company，顯示時會轉成 KMB。
    return {
      ...item,
      company: item.company === 'CTB' ? 'CTB' : 'KMB',
    };
  });

  return JSON.stringify(canonicalize(normalized));
}

function companyLabel(company) {
  return company === 'CTB' ? '城巴' : '九巴／龍運';
}

export default function CloudRouteDelete({ board, fromCache }) {
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const busyRef = useRef(false);

  useEffect(() => {
    if (!auth) {
      setAuthError('Firebase 登入功能尚未初始化。');
      return undefined;
    }

    return onAuthStateChanged(
      auth,
      (currentUser) => {
        setUser(currentUser);
        setAuthError('');
        setSelectedId('');
        setPending(null);
        setMessage('');
      },
      () => {
        setUser(null);
        setPending(null);
        setAuthError('無法確認登入狀態，請重新整理頁面。');
      }
    );
  }, []);

  function prepareDelete() {
    if (
      busyRef.current ||
      fromCache ||
      !auth?.currentUser ||
      !selectedId
    ) {
      return;
    }

    const route = board.routes.find((item) => item.id === selectedId);

    if (!route) {
      setMessage('找不到所選路線，請查看最新清單後重試。');
      return;
    }

    try {
      const signature = routesSignature(board.routes);

      setPending({
        route: { ...route },
        signature,
        uid: auth.currentUser.uid,
      });

      setMessage('');
    } catch (error) {
      console.error('未能準備刪除：', error);
      setPending(null);
      setMessage('路線資料格式未能安全核對，已停止刪除。');
    }
  }

  async function confirmDelete() {
    if (
      busyRef.current ||
      !db ||
      !pending ||
      fromCache ||
      !auth?.currentUser ||
      auth.currentUser.uid !== pending.uid
    ) {
      return;
    }

    const confirmed = pending;

    busyRef.current = true;
    setBusy(true);
    setMessage('正在核對雲端資料，請稍候…');

    try {
      const boardRef = doc(db, 'boards', 'main');

      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(boardRef);

        if (!snapshot.exists()) {
          throw new Error('board-missing');
        }

        const data = snapshot.data();

        if (data.schemaVersion !== 1 || !Array.isArray(data.routes)) {
          throw new Error('invalid-board');
        }

        // 比較整個路線清單，包括路線資料及順序。
        // 顏色變更不會阻止刪除，亦不會被覆蓋。
        if (routesSignature(data.routes) !== confirmed.signature) {
          throw new Error('routes-conflict');
        }

        const matchingRoutes = data.routes.filter(
          (item) => item.id === confirmed.route.id
        );

        if (matchingRoutes.length !== 1) {
          throw new Error('route-missing');
        }

        const remainingRoutes = data.routes.filter(
          (item) => item.id !== confirmed.route.id
        );

        // 不刪除 boards/main 文件，也不修改 groupColors。
        transaction.update(boardRef, {
          routes: remainingRoutes,
          updatedAt: serverTimestamp(),
        });
      });

      setPending(null);
      setSelectedId('');
      setMessage('已從雲端刪除所選路線。請核對顯示板及另一部裝置。');
    } catch (error) {
      console.error('雲端路線刪除未完成：', error);
      setPending(null);
      setSelectedId('');

      if (error?.message === 'routes-conflict') {
        setMessage(
          '路線清單或順序已改變，沒有刪除。請核對最新資料後重新選擇。'
        );
      } else if (
        error?.message === 'board-missing' ||
        error?.message === 'invalid-board' ||
        error?.message === 'unsupported-route-data' ||
        error?.message === 'route-missing'
      ) {
        setMessage(
          '雲端路線資料不存在或未能安全核對，已停止刪除。'
        );
      } else if (error?.code === 'permission-denied') {
        setMessage(
          'Firestore 拒絕寫入。請確認登入的是指定管理員帳戶。'
        );
      } else {
        setMessage(
          '未能確認刪除結果。請先核對雲端顯示板的最新路線，再決定是否重試。'
        );
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  if (authError) {
    return (
      <p className="bus-error" role="alert">
        {authError}
      </p>
    );
  }

  // 未登入時不顯示；實際寫入權限由 Firestore Rules 判斷。
  if (!user) return null;

  return (
    <section className="card cloud-route-delete">
      <h2>🗑️ 雲端刪除路線</h2>

      <p>
        選擇路線後會先顯示確認資料，確認後才會刪除。
        路線新增功能目前尚未啟用。
      </p>

      {fromCache && (
        <p className="bus-error" role="status">
          目前只讀到快取，請等候伺服器確認後再操作。
        </p>
      )}

      {board.routes.length === 0 ? (
        <p>目前沒有路線可刪除。</p>
      ) : (
        <>
          <label htmlFor="cloud-delete-route">選擇路線</label>

          <select
            id="cloud-delete-route"
            value={selectedId}
            disabled={busy || fromCache || Boolean(pending)}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setMessage('');
            }}
          >
            <option value="">請選擇路線</option>

            {board.routes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.group} · {companyLabel(item.company)} {item.route}
                {' · 往 '}
                {item.destination || '目的地未提供'}
                {' · '}
                {item.stopName || item.stopId}
              </option>
            ))}
          </select>

          {!pending && (
            <button
              type="button"
              className="cloud-delete-review"
              onClick={prepareDelete}
              disabled={busy || fromCache || !selectedId}
            >
              查看刪除資料
            </button>
          )}
        </>
      )}

      {pending && (
        <div className="cloud-delete-confirm">
          <h3>請確認要刪除的路線</h3>

          <dl>
            <dt>分組</dt>
            <dd>{pending.route.group}</dd>

            <dt>公司及路線</dt>
            <dd>
              {companyLabel(pending.route.company)}
              {' '}
              {pending.route.route}
            </dd>

            <dt>方向及目的地</dt>
            <dd>
              {pending.route.bound}
              {' · 往 '}
              {pending.route.destination || '目的地未提供'}
            </dd>

            <dt>車站</dt>
            <dd>
              {pending.route.stopName || '車站名稱未提供'}
              {' · '}
              {pending.route.stopId}
            </dd>

            {pending.route.serviceType && (
              <>
                <dt>服務類型</dt>
                <dd>{pending.route.serviceType}</dd>
              </>
            )}
          </dl>

          <p>
            確認後會從所有讀取此雲端顯示板的裝置移除這條路線。
            目前未有網站內的還原功能。
          </p>

          <div className="cloud-delete-actions">
            <button
              type="button"
              onClick={() => {
                setPending(null);
                setMessage('已取消，沒有刪除路線。');
              }}
              disabled={busy}
            >
              取消
            </button>

            <button
              type="button"
              className="cloud-delete-danger"
              onClick={confirmDelete}
              disabled={busy || fromCache}
            >
              {busy ? '處理中…' : '確認刪除'}
            </button>
          </div>
        </div>
      )}

      {message && <p role="status">{message}</p>}
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';

import { auth, db } from './firebase';

// 只比較排序相關資料。
// 路線其他欄位會以 transaction 讀到的最新資料為準。
function orderSignature(routes) {
  return JSON.stringify(
    routes.map((item) => [item.id, item.group])
  );
}

export default function CloudRouteOrder({ board, fromCache }) {
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState('');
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
        setMessage('');
      },
      () => {
        setUser(null);
        setAuthError('無法確認登入狀態，請重新整理頁面。');
      }
    );
  }, []);

  const groups = new Map();

  for (const item of board.routes) {
    if (!groups.has(item.group)) {
      groups.set(item.group, []);
    }

    groups.get(item.group).push(item);
  }

  async function moveRoute(routeId, direction) {
    if (
      busyRef.current ||
      !db ||
      !auth?.currentUser ||
      fromCache
    ) {
      return;
    }

    // 記錄按下按鈕時畫面上的路線和順序。
    const expectedOrder = orderSignature(board.routes);

    busyRef.current = true;
    setBusy(true);
    setMessage('正在儲存路線順序，請稍候…');

    try {
      const boardRef = doc(db, 'boards', 'main');

      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(boardRef);

        if (!snapshot.exists()) {
          throw new Error('board-missing');
        }

        const data = snapshot.data();

        if (
          data.schemaVersion !== 1 ||
          !Array.isArray(data.routes) ||
          data.routes.some(
            (item) =>
              !item ||
              typeof item.id !== 'string' ||
              typeof item.group !== 'string'
          )
        ) {
          throw new Error('invalid-board');
        }

        const ids = data.routes.map((item) => item.id);

        if (new Set(ids).size !== ids.length) {
          throw new Error('invalid-board');
        }

        // 若其他裝置已更改路線清單或順序，不使用舊畫面覆蓋。
        if (orderSignature(data.routes) !== expectedOrder) {
          throw new Error('order-conflict');
        }

        const routes = [...data.routes];
        const currentIndex = routes.findIndex(
          (item) => item.id === routeId
        );

        if (currentIndex < 0) {
          throw new Error('route-missing');
        }

        const currentGroup = routes[currentIndex].group;

        // 路線只在同一分組內上下移動。
        const groupIndices = routes
          .map((item, index) => ({ item, index }))
          .filter(({ item }) => item.group === currentGroup)
          .map(({ index }) => index);

        const position = groupIndices.indexOf(currentIndex);
        const targetIndex = groupIndices[position + direction];

        if (targetIndex === undefined) {
          throw new Error('move-unavailable');
        }

        [routes[currentIndex], routes[targetIndex]] = [
          routes[targetIndex],
          routes[currentIndex],
        ];

        // 只更新路線陣列及更新時間；
        // 不覆蓋 groupColors 或其他文件欄位。
        transaction.update(boardRef, {
          routes,
          updatedAt: serverTimestamp(),
        });
      });

      setMessage(
        '路線順序已儲存。請確認顯示板及另一部裝置的順序。'
      );
    } catch (error) {
      console.error('雲端路線排序未完成：', error);

      if (error?.message === 'order-conflict') {
        setMessage(
          '路線清單或順序已被其他裝置更改，沒有覆蓋。請查看最新畫面後再試。'
        );
      } else if (
        error?.message === 'board-missing' ||
        error?.message === 'invalid-board'
      ) {
        setMessage(
          '雲端顯示板不存在或路線資料格式不正確，已停止儲存。'
        );
      } else if (
        error?.message === 'route-missing' ||
        error?.message === 'move-unavailable'
      ) {
        setMessage(
          '無法移動這條路線。請確認最新順序後再試。'
        );
      } else if (error?.code === 'permission-denied') {
        setMessage(
          'Firestore 拒絕寫入。請確認登入的是指定管理員帳戶。'
        );
      } else {
        setMessage(
          '未能確認儲存結果。請檢查網絡及顯示板上的最新順序，再決定是否重試。'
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

  if (!user) return null;

  return (
    <section className="card cloud-route-order">
      <h2>↕️ 雲端路線排序</h2>

      <p>
        可調整同一分組內的路線順序。
        實際寫入權限由 Firestore 規則決定。
      </p>

      {fromCache && (
        <p className="bus-error" role="status">
          目前只讀到快取，請等候伺服器確認後再修改。
        </p>
      )}

      {board.routes.length === 0 ? (
        <p>目前沒有路線可排序。</p>
      ) : (
        [...groups.entries()].map(([groupName, items]) => (
          <div className="cloud-order-group" key={groupName}>
            <h3>📍 {groupName}</h3>

            {items.map((item, index) => (
              <div className="cloud-order-row" key={item.id}>
                <div className="cloud-order-name">
                  <strong>
                    {item.company === 'CTB' ? '城巴' : '九巴／龍運'}
                    {' '}{item.route}
                    {item.destination ? ` 往 ${item.destination}` : ''}
                  </strong>

                  <span>{item.stopName || item.stopId}</span>
                </div>

                <div className="cloud-order-actions">
                  <button
                    type="button"
                    onClick={() => moveRoute(item.id, -1)}
                    disabled={busy || fromCache || index === 0}
                    aria-label={`將 ${item.route} 向上移`}
                  >
                    ↑
                  </button>

                  <button
                    type="button"
                    onClick={() => moveRoute(item.id, 1)}
                    disabled={
                      busy ||
                      fromCache ||
                      index === items.length - 1
                    }
                    aria-label={`將 ${item.route} 向下移`}
                  >
                    ↓
                  </button>
                </div>
              </div>
            ))}
          </div>
        ))
      )}

      {message && <p role="status">{message}</p>}
    </section>
  );
}

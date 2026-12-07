import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';

import { auth, db } from './firebase';

const COLORS = [
  { id: 'blue', label: '海藍色' },
  { id: 'purple', label: '薰衣草紫' },
  { id: 'teal', label: '青綠色' },
  { id: 'orange', label: '暖橙色' },
  { id: 'rose', label: '玫瑰粉' },
  { id: 'slate', label: '石板藍' },
];

function readColorState(colors, groupName) {
  const exists = Object.prototype.hasOwnProperty.call(colors, groupName);

  return {
    exists,
    value: exists ? colors[groupName] : null,
  };
}

function sameColorState(a, b) {
  return a.exists === b.exists && a.value === b.value;
}

export default function CloudColorEditor({ board, fromCache }) {
  const [user, setUser] = useState(null);
  const [authError, setAuthError] = useState('');
  const [groupName, setGroupName] = useState('');
  const [color, setColor] = useState('');
  const [baseline, setBaseline] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const busyRef = useRef(false);

  const groups = [...new Set(board.routes.map((item) => item.group))];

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
        setGroupName('');
        setColor('');
        setBaseline(null);
        setMessage('');
      },
      () => {
        setUser(null);
        setAuthError('無法確認登入狀態，請重新整理頁面。');
      }
    );
  }, []);

  function selectGroup(nextGroup) {
    setGroupName(nextGroup);
    setColor('');
    setMessage('');

    if (!nextGroup) {
      setBaseline(null);
      return;
    }

    // 記錄選擇分組時的顏色，供上傳時比較。
    setBaseline(readColorState(board.groupColors, nextGroup));
  }

  async function saveColor() {
    if (
      busyRef.current ||
      !db ||
      !auth?.currentUser ||
      fromCache ||
      !groupName ||
      !color ||
      !baseline
    ) {
      return;
    }

    if (!COLORS.some((item) => item.id === color)) {
      setMessage('選擇的顏色不正確，請重新選擇。');
      return;
    }

    const selectedGroup = groupName;
    const selectedColor = color;
    const expectedColor = baseline;

    busyRef.current = true;
    setBusy(true);
    setMessage('正在儲存到雲端，請稍候…');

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
          !data.groupColors ||
          typeof data.groupColors !== 'object' ||
          Array.isArray(data.groupColors)
        ) {
          throw new Error('invalid-board');
        }

        const groupStillExists = data.routes.some(
          (item) => item?.group === selectedGroup
        );

        if (!groupStillExists) {
          throw new Error('group-missing');
        }

        const currentColor = readColorState(
          data.groupColors,
          selectedGroup
        );

        if (!sameColorState(currentColor, expectedColor)) {
          throw new Error('color-conflict');
        }

        // 保留其他分組顏色，只修改所選分組。
        const nextColors = {
          ...data.groupColors,
          [selectedGroup]: selectedColor,
        };

        transaction.update(boardRef, {
          groupColors: nextColors,
          updatedAt: serverTimestamp(),
        });
      });

      setGroupName('');
      setColor('');
      setBaseline(null);
      setMessage(
        '雲端顏色已儲存。請確認顯示板及另一部裝置的顏色。'
      );
    } catch (error) {
      console.error('雲端顏色儲存未完成：', error);

      if (error?.message === 'color-conflict') {
        setGroupName('');
        setColor('');
        setBaseline(null);
        setMessage(
          '這個分組的顏色已被其他裝置更改，沒有覆蓋。請重新選擇分組及顏色。'
        );
      } else if (error?.message === 'group-missing') {
        setGroupName('');
        setColor('');
        setBaseline(null);
        setMessage(
          '這個分組已不存在，沒有儲存。請確認最新路線設定。'
        );
      } else if (
        error?.message === 'board-missing' ||
        error?.message === 'invalid-board'
      ) {
        setMessage(
          '雲端顯示板不存在或資料格式不正確，已停止儲存。'
        );
      } else if (error?.code === 'permission-denied') {
        setMessage(
          'Firestore 拒絕寫入。請確認登入的是指定管理員帳戶。'
        );
      } else {
        setMessage(
          '未能確認儲存結果。請檢查網絡及顯示板上的最新顏色，再決定是否重試。'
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

  // 未登入時不顯示編輯介面，公開巴士顯示不受影響。
  if (!user) return null;

  return (
    <section className="card cloud-color-editor">
      <h2>🎨 雲端分組顏色</h2>

      <p>
        目前登入帳戶可嘗試修改顏色；實際權限由 Firestore 規則決定。
        路線編輯仍未啟用。
      </p>

      {fromCache && (
        <p className="bus-error" role="status">
          目前只讀到快取。請等候伺服器確認後再修改。
        </p>
      )}

      {groups.length === 0 ? (
        <p>目前沒有路線分組可供設定。</p>
      ) : (
        <>
          <label htmlFor="cloud-color-group">選擇分組</label>
          <select
            id="cloud-color-group"
            value={groupName}
            onChange={(event) => selectGroup(event.target.value)}
            disabled={busy || fromCache}
          >
            <option value="">請選擇分組</option>
            {groups.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>

          {groupName && (
            <>
              <p>
                目前自訂顏色：
                {baseline?.exists
                  ? COLORS.find((item) => item.id === baseline.value)?.label ||
                    '未識別的顏色'
                  : '沒有自訂顏色，使用預設色'}
              </p>

              <label htmlFor="cloud-color-choice">選擇新顏色</label>
              <select
                id="cloud-color-choice"
                value={color}
                onChange={(event) => setColor(event.target.value)}
                disabled={busy || fromCache}
              >
                <option value="">請選擇顏色</option>
                {COLORS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </>
          )}

          <button
            type="button"
            onClick={saveColor}
            disabled={busy || fromCache || !groupName || !color}
          >
            {busy ? '儲存中…' : '儲存雲端顏色'}
          </button>
        </>
      )}

      {message && <p role="status">{message}</p>}
    </section>
  );
}
